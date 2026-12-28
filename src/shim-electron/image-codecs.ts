// The two image formats Electron's `nativeImage` reads and writes, synchronously, as `NativeImage` needs them: PNG
// (`fast-png`) and JPEG (`jpeg-js`). A decoded image is its pixels as Skia keeps them on Linux, BGRA with the colours
// premultiplied by the alpha, so `toBitmap` answers them as Electron does. Anything else Chromium's image decoder
// reads (WebP, SVG, GIF) reads as no image, as it does to Electron. A JPEG's EXIF turn is ignored, as Electron ignores it.
//
// An interlaced PNG with fewer than 8 bits a channel is not read: `fast-png` lays such pixels out wrongly.

import { Buffer } from 'buffer'
import { decode as decodePng, encode as encodePng } from 'fast-png'
import jpeg from 'jpeg-js'
import { boundedPng } from './png-bounds.js'

export interface Pixels {
  readonly width: number
  readonly height: number
  /** `width * height * 4` bytes, BGRA, premultiplied. */
  readonly data: Uint8Array
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** What one image may hold: past it a small file could ask for more memory than the tab has. */
const MAX_PIXELS = 64 * 1024 * 1024

export const isPng = (bytes: Uint8Array): boolean => PNG_SIGNATURE.every((value, at) => bytes[at] === value)
export const isJpeg = (bytes: Uint8Array): boolean => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

/** A colour premultiplied by `alpha`, rounded as Skia rounds it. */
const premultiplied = (colour: number, alpha: number): number => Math.floor((colour * alpha + 127) / 255)

function put (data: Uint8Array, at: number, red: number, green: number, blue: number, alpha: number): void {
  data[at] = premultiplied(blue, alpha)
  data[at + 1] = premultiplied(green, alpha)
  data[at + 2] = premultiplied(red, alpha)
  data[at + 3] = alpha
}

/** Red, green, blue and alpha bytes as premultiplied BGRA. */
export function fromRgba (width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Pixels {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) put(data, at, rgba[at] as number, rgba[at + 1] as number, rgba[at + 2] as number, rgba[at + 3] as number)
  return { width, height, data }
}

/** The pixels back to straight alpha, red first: what a PNG stores. */
function toRgba ({ data }: Pixels): Uint8Array {
  const out = new Uint8Array(data.length)
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3] as number
    for (let channel = 0; channel < 3; channel++) {
      const value = data[at + 2 - channel] as number
      out[at + channel] = alpha === 0 ? 0 : Math.min(255, Math.round(value * 255 / alpha))
    }
    out[at + 3] = alpha
  }
  return out
}

function pngPixels (bytes: Uint8Array): Pixels | null {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = header.getUint32(16)
  const height = header.getUint32(20)
  const depth = bytes[24] as number
  if (bytes[28] !== 0 && depth < 8) return null
  const bounded = boundedPng(bytes, MAX_PIXELS)
  if (bounded === null) return null
  const png = decodePng(bounded)
  const { channels, palette, transparency } = png
  const samples = png.data
  const data = new Uint8Array(width * height * 4)
  // Fewer than 8 bits are packed, each line starting on a byte; 16 bits are cut to their high byte, as Chromium cuts them.
  const perLine = depth < 8 ? Math.ceil(width * channels * depth / 8) : width * channels
  const sample = (x: number, y: number, channel: number): number => {
    if (depth >= 8) return samples[y * perLine + x * channels + channel] as number
    const byte = samples[y * perLine + Math.floor(x * depth / 8)] as number
    return (byte >> (8 - depth - (x * depth) % 8)) & ((1 << depth) - 1)
  }
  const byte = (value: number): number => depth === 16 ? value >> 8 : depth === 8 ? value : Math.round(value * 255 / ((1 << depth) - 1))
  const raw = [0, 0, 0, 0]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < channels; channel++) raw[channel] = sample(x, y, channel)
      const at = (y * width + x) * 4
      if (palette !== undefined && palette.length > 0 && channels === 1 && bytes[25] === 3) {
        const [red = 0, green = 0, blue = 0, alpha = 255] = palette[raw[0] as number] ?? []
        put(data, at, red, green, blue, alpha)
        continue
      }
      const colour = channels >= 3 ? 3 : 1
      // Compared without an array of its own: this runs for each pixel.
      const clear = transparency !== undefined && raw[0] === transparency[0] && (colour === 1 || (raw[1] === transparency[1] && raw[2] === transparency[2]))
      const red = byte(raw[0] as number)
      const green = colour === 3 ? byte(raw[1] as number) : red
      const blue = colour === 3 ? byte(raw[2] as number) : red
      const alpha = clear ? 0 : channels === 2 || channels === 4 ? byte(raw[channels - 1] as number) : 255
      put(data, at, red, green, blue, alpha)
    }
  }
  return { width, height, data }
}

/** The image `bytes` hold, or `null` where they hold none this reads. */
export function decodeImage (bytes: Uint8Array): Pixels | null {
  try {
    if (isPng(bytes)) return pngPixels(bytes)
    if (isJpeg(bytes)) {
      const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 1024 })
      return fromRgba(decoded.width, decoded.height, decoded.data)
    }
  } catch {
    // A file cut short or made wrong reads as no image, as Electron's does.
  }
  return null
}

export function pngOf (pixels: Pixels): Uint8Array {
  return encodePng({ width: pixels.width, height: pixels.height, data: toRgba(pixels), channels: 4, depth: 8 })
}

/** JPEG has no alpha: the premultiplied colours are written as they are, which is the image over black. */
export function jpegOf (pixels: Pixels, quality: number): Uint8Array {
  const rgba = Buffer.alloc(pixels.data.length)
  for (let at = 0; at < rgba.length; at += 4) {
    rgba[at] = pixels.data[at + 2] as number
    rgba[at + 1] = pixels.data[at + 1] as number
    rgba[at + 2] = pixels.data[at] as number
    rgba[at + 3] = 255
  }
  // `jpeg-js` reads 0 as "not given", and writes 50 then.
  return withBuffer(() => jpeg.encode({ width: pixels.width, height: pixels.height, data: rgba }, Math.min(100, Math.max(1, Math.round(quality)))).data)
}

/** `jpeg-js` writes into the global `Buffer`, which a page with no main has none of: it is there for the length of the call. */
function withBuffer<T> (run: () => T): T {
  const realm = globalThis as { Buffer?: unknown }
  if (realm.Buffer !== undefined) return run()
  realm.Buffer = Buffer
  try {
    return run()
  } finally {
    delete realm.Buffer
  }
}

export function base64 (bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}
