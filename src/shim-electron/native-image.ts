// Electron's `nativeImage`: an image is its pixels per scale factor (`image-codecs.ts` reads and writes them). Where
// the recorded facts of a running Electron say what an odd argument does (`tests/facts/native-image.cjs`), it is done
// so here. A resize is computed here and not by Skia, so it is close to Electron's and not the same to the pixel.

import { Buffer } from 'buffer'

import { base64, decodeImage, jpegOf, pngOf, type Pixels } from './image-codecs.js'
import { percentBytes, percentText } from './data-url.js'

export interface Size { width: number, height: number }
export interface Rectangle extends Size { x: number, y: number }
export interface ScaleOptions { readonly scaleFactor?: number }
export interface BufferOptions extends ScaleOptions { readonly width?: number, readonly height?: number }
export interface RepresentationOptions extends BufferOptions { readonly buffer?: Uint8Array, readonly dataURL?: string }
export interface ResizeOptions { readonly width?: number, readonly height?: number, readonly quality?: string }

export interface NativeImageDeps {
  /** A file of the app's, read as `createFromPath` reads it; `undefined` where there is none to read. */
  readonly readFile: (path: string) => Uint8Array | undefined
}

/** One rendering of the image: its pixels, at `scale` pixels per point. */
interface Representation extends Pixels { readonly scale: number }

/** The suffixes `createFromPath` reads beside the file it is given, and in the name of that file. */
const SCALES: ReadonlyArray<readonly [string, number]> = [
  ['@1x', 1], ['@2x', 2], ['@3x', 3], ['@4x', 4], ['@5x', 5], ['@1.25x', 1.25], ['@1.33x', 1.33], ['@1.4x', 1.4], ['@1.5x', 1.5], ['@1.8x', 1.8], ['@2.5x', 2.5]
]

const EMPTY_DATA_URL = 'data:image/png;base64,'

const positive = (value: unknown, fallback: number): number => typeof value === 'number' && value > 0 ? value : fallback

/** Area averaging when an axis shrinks and linear interpolation when it grows: the weights of each pixel along it. */
function weights (from: number, to: number): Array<{ first: number, values: number[] }> {
  const ratio = from / to
  const reach = Math.max(1, ratio)
  return Array.from({ length: to }, (_, at) => {
    const centre = (at + 0.5) * ratio - 0.5
    const first = Math.max(0, Math.ceil(centre - reach))
    const last = Math.min(from - 1, Math.floor(centre + reach))
    const values: number[] = []
    for (let source = first; source <= last; source++) values.push(1 - Math.abs(source - centre) / reach)
    const sum = values.reduce((total, value) => total + value, 0)
    return { first, values: values.map((value) => value / sum) }
  })
}

/** Premultiplied pixels mix as they are. */
function scaled (pixels: Pixels, width: number, height: number): Pixels {
  if (width === pixels.width && height === pixels.height) return pixels
  const across = weights(pixels.width, width)
  const down = weights(pixels.height, height)
  const middle = new Float64Array(width * pixels.height * 4)
  for (let y = 0; y < pixels.height; y++) {
    across.forEach(({ first, values }, x) => {
      for (let channel = 0; channel < 4; channel++) {
        let sum = 0
        for (let i = 0; i < values.length; i++) sum += (values[i] as number) * (pixels.data[(y * pixels.width + first + i) * 4 + channel] as number)
        middle[(y * width + x) * 4 + channel] = sum
      }
    })
  }
  const data = new Uint8Array(width * height * 4)
  down.forEach(({ first, values }, y) => {
    for (let x = 0; x < width * 4; x++) {
      let sum = 0
      for (let i = 0; i < values.length; i++) sum += (values[i] as number) * (middle[(first + i) * width * 4 + x] as number)
      data[y * width * 4 + x] = Math.round(sum)
    }
  })
  return { width, height, data }
}

function cropped (pixels: Pixels, x: number, y: number, width: number, height: number): Pixels {
  const data = new Uint8Array(width * height * 4)
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * pixels.width + x) * 4
    data.set(pixels.data.subarray(from, from + width * 4), row * width * 4)
  }
  return { width, height, data }
}

const bytesOf = (view: Uint8Array): Buffer => Buffer.from(view.buffer, view.byteOffset, view.byteLength)

/** `buffer` as Electron's converter takes it. */
function asBytes (buffer: unknown): Uint8Array {
  if (!(buffer instanceof Uint8Array)) throw new TypeError('buffer must be a node Buffer')
  return buffer
}

/** The pixels of a `createFromBuffer`: a PNG, a JPEG, or, with a width and a height, the pixels themselves. */
function fromBytes (bytes: Uint8Array, width: unknown, height: unknown): Pixels | null {
  const decoded = decodeImage(bytes)
  if (decoded !== null) return decoded
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isInteger(width) || !Number.isInteger(height)) return null
  if (width <= 0 || height <= 0 || bytes.length < width * height * 4) return null
  return { width, height, data: bytes.slice(0, width * height * 4) }
}

function fromDataUrl (url: unknown): Pixels | null {
  const match = /^data:([^,]*),(.*)$/s.exec(String(url))
  if (match === null) return null
  const [, type = '', body = ''] = match
  try {
    return decodeImage(/;\s*base64\s*$/i.test(type) ? Buffer.from(percentText(body), 'base64') : Buffer.from(percentBytes(body)))
  } catch {
    return null
  }
}

export class NativeImage {
  readonly #reps: Representation[]
  /** Electron keeps the flag on macOS only; on Linux it reads `false` whatever is set. */
  isMacTemplateImage = false

  constructor (reps: readonly Representation[] = []) {
    this.#reps = [...reps]
  }

  /** The representation at `scale`, or else the nearest. */
  #at (scale: unknown): Representation | undefined {
    const wanted = positive(scale, 1)
    let best: Representation | undefined
    for (const rep of this.#reps) {
      if (best === undefined || Math.abs(rep.scale - wanted) < Math.abs(best.scale - wanted)) best = rep
    }
    return best
  }

  isEmpty (): boolean { return this.#reps.length === 0 }

  /** The representation at `scale` that has pixels to write; a resize to nothing leaves one with none. */
  #drawn (scale: unknown): Representation | undefined {
    const rep = this.#at(scale)
    return rep === undefined || rep.width === 0 ? undefined : rep
  }

  getSize (scaleFactor?: number): Size {
    const rep = this.#at(scaleFactor)
    return rep === undefined ? { width: 0, height: 0 } : { width: Math.floor(rep.width / rep.scale), height: Math.floor(rep.height / rep.scale) }
  }

  getAspectRatio (scaleFactor?: number): number {
    const { width, height } = this.getSize(scaleFactor)
    return height === 0 ? 1 : width / height
  }

  getScaleFactors (): number[] { return this.#reps.map((rep) => rep.scale) }

  addRepresentation (options: RepresentationOptions): void {
    const { scaleFactor, width, height, buffer, dataURL } = options
    const pixels = buffer !== undefined ? fromBytes(asBytes(buffer), width, height) : dataURL !== undefined ? fromDataUrl(dataURL) : null
    if (pixels === null) return
    const rep = { ...pixels, scale: positive(scaleFactor, 1) }
    const same = this.#reps.findIndex((other) => other.scale === rep.scale)
    if (same === -1) this.#reps.push(rep)
    else this.#reps[same] = rep
  }

  toBitmap (options?: ScaleOptions): Buffer {
    const rep = this.#at(options?.scaleFactor)
    return Buffer.from(rep?.data ?? new Uint8Array(0))
  }

  getBitmap (options?: ScaleOptions): Buffer { return this.toBitmap(options) }

  toPNG (options?: ScaleOptions): Buffer {
    const rep = this.#drawn(options?.scaleFactor)
    return rep === undefined ? Buffer.alloc(0) : bytesOf(pngOf(rep))
  }

  toJPEG (quality: number): Buffer {
    if (typeof quality !== 'number') throw new TypeError('Insufficient number of arguments.')
    const rep = this.#drawn(1)
    return rep === undefined ? Buffer.alloc(0) : bytesOf(jpegOf(rep, quality))
  }

  toDataURL (options?: ScaleOptions): string {
    const rep = this.#drawn(options?.scaleFactor)
    return rep === undefined ? EMPTY_DATA_URL : `${EMPTY_DATA_URL}${base64(pngOf(rep))}`
  }

  /** A side that is not a whole number is taken as not given; one that is zero or less gives an image of no size, which Electron does not call empty. */
  resize (options: ResizeOptions): NativeImage {
    if (this.isEmpty()) return new NativeImage()
    const own = this.getSize()
    const aspect = this.getAspectRatio()
    let width = Number.isInteger(options.width) ? options.width as number : undefined
    let height = Number.isInteger(options.height) ? options.height as number : undefined
    if (width === undefined && height === undefined) ({ width, height } = own)
    width ??= Math.round((height as number) * aspect)
    height ??= Math.round(width / aspect)
    if (width <= 0 || height <= 0) return new NativeImage(this.#reps.map((rep) => ({ width: 0, height: 0, data: new Uint8Array(0), scale: rep.scale })))
    return new NativeImage(this.#reps.map((rep) => ({
      ...scaled(rep, Math.max(1, Math.round((width as number) * rep.scale)), Math.max(1, Math.round((height as number) * rep.scale))),
      scale: rep.scale
    })))
  }

  /** The part of the image inside `rect`, in points; a `rect` that meets none of it gives an empty image. */
  crop (rect: Rectangle): NativeImage {
    const { width, height } = this.getSize()
    const left = Math.max(0, Math.trunc(rect.x))
    const top = Math.max(0, Math.trunc(rect.y))
    const right = Math.min(width, Math.trunc(rect.x) + Math.trunc(rect.width))
    const bottom = Math.min(height, Math.trunc(rect.y) + Math.trunc(rect.height))
    if (right <= left || bottom <= top) return new NativeImage()
    return new NativeImage(this.#reps.map((rep) => {
      const x = Math.min(rep.width - 1, Math.round(left * rep.scale))
      const y = Math.min(rep.height - 1, Math.round(top * rep.scale))
      return {
        ...cropped(rep, x, y, Math.max(1, Math.min(rep.width - x, Math.round((right - left) * rep.scale))), Math.max(1, Math.min(rep.height - y, Math.round((bottom - top) * rep.scale)))),
        scale: rep.scale
      }
    }))
  }

  setTemplateImage (_option: boolean): void {}
  /** macOS only: Linux has the name, which throws. */
  getNativeHandle (): never { throw new Error('Not implemented') }
  isTemplateImage (): boolean { return false }
}

export interface NativeImageModule {
  createEmpty: () => NativeImage
  createFromPath: (path: string) => NativeImage
  createFromBuffer: (buffer: Uint8Array, options?: BufferOptions) => NativeImage
  createFromDataURL: (dataURL: string) => NativeImage
  createFromBitmap: (buffer: Uint8Array, options: BufferOptions) => NativeImage
  createFromNamedImage: (name: string, options?: unknown) => NativeImage
  /** Windows and macOS only: Linux has none. */
  createThumbnailFromPath: undefined
  /** macOS only: elsewhere an empty image. */
  createMenuSymbol: (name: string) => NativeImage
}

const imageOf = (pixels: Pixels | null, scale: unknown = 1): NativeImage => new NativeImage(pixels === null ? [] : [{ ...pixels, scale: positive(scale, 1) }])

/** The image of the file at `path` and of its `@2x` and other siblings, or of `path` alone where its name says a scale. */
function fromPath (deps: NativeImageDeps, path: string): NativeImage {
  const read = (file: string, scale: number): Representation[] => {
    const bytes = deps.readFile(file)
    const pixels = bytes === undefined ? null : decodeImage(bytes)
    return pixels === null ? [] : [{ ...pixels, scale }]
  }
  const [, stem = path, extension = ''] = /^(.*?)(\.[^./\\]*)?$/s.exec(path) ?? []
  const named = SCALES.find(([suffix]) => stem.endsWith(suffix))
  if (named !== undefined) return new NativeImage(read(path, named[1]))
  return new NativeImage([...read(path, 1), ...SCALES.flatMap(([suffix, scale]) => read(`${stem}${suffix}${extension}`, scale))])
}

export function createNativeImage (deps: NativeImageDeps): NativeImageModule {
  return {
    createEmpty: () => new NativeImage(),
    createFromPath: (path) => fromPath(deps, String(path)),
    createFromBuffer (buffer, options = {}) {
      return imageOf(fromBytes(asBytes(buffer), options.width, options.height), options.scaleFactor)
    },
    createFromDataURL: (dataURL) => imageOf(fromDataUrl(dataURL)),
    createFromBitmap (buffer, options) {
      const bytes = asBytes(buffer)
      const { width, height, scaleFactor } = options ?? {}
      if (typeof width !== 'number') throw new TypeError('width is required')
      if (typeof height !== 'number') throw new TypeError('height is required')
      if (bytes.length !== width * height * 4) throw new Error('invalid buffer size')
      return imageOf({ width, height, data: bytes.slice() }, scaleFactor)
    },
    // Linux has no named system images: Electron answers an empty one.
    createFromNamedImage: () => new NativeImage(),
    createThumbnailFromPath: undefined,
    createMenuSymbol: () => new NativeImage()
  }
}
