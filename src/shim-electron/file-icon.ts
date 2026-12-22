// `app.getFileIcon`: a drawn sheet with the file's extension on it, at Electron's three sizes on Linux. A page cannot
// ask the desktop for its icon of a file, and no app reads more of one than that it is an image of that size.

import { NativeImage } from './native-image.js'

const SIZES: Readonly<Record<string, number>> = { small: 16, normal: 32, large: 48 }

/** A 3 by 5 letter per character, a row to three bits. */
const GLYPHS: Readonly<Record<string, number>> = {
  A: 0x2bed, B: 0x6bae, C: 0x3923, D: 0x6b6e, E: 0x79a7, F: 0x79a4, G: 0x396b, H: 0x5bed, I: 0x7497, J: 0x126a, K: 0x5bad, L: 0x4927, M: 0x5fed,
  N: 0x6b6d, O: 0x2b6a, P: 0x6ba4, Q: 0x2b7b, R: 0x6bad, S: 0x388e, T: 0x7492, U: 0x5b6f, V: 0x5b6a, W: 0x5bfd, X: 0x5aad, Y: 0x5a92, Z: 0x72a7,
  0: 0x7b6f, 1: 0x2c97, 2: 0x62a7, 3: 0x628e, 4: 0x5bc9, 5: 0x798e, 6: 0x39aa, 7: 0x7292, 8: 0x2aaa, 9: 0x2ace
}

type Colour = readonly [number, number, number]
const PAPER: Colour = [255, 255, 255]
const EDGE: Colour = [120, 120, 120]
const FOLD: Colour = [200, 200, 200]
const BAND: Colour = [56, 108, 196]

/** The sheet as red, green, blue and alpha bytes, `size` square. */
function sheet (size: number, label: string): Uint8Array {
  const data = new Uint8Array(size * size * 4)
  const unit = size / 16
  const fill = (x: number, y: number, width: number, height: number, [red, green, blue]: Colour): void => {
    for (let row = Math.round(y); row < Math.round(y + height); row++) {
      for (let column = Math.round(x); column < Math.round(x + width); column++) data.set([red, green, blue, 255], (row * size + column) * 4)
    }
  }
  fill(2 * unit, 0, 12 * unit, 16 * unit, EDGE)
  fill(3 * unit, unit, 10 * unit, 14 * unit, PAPER)
  fill(9 * unit, unit, 4 * unit, 4 * unit, FOLD)
  if (label === '') return data
  const dot = Math.floor(size / 16)
  const width = label.length * 4 * dot - dot
  fill(unit, 8 * unit, 14 * unit, 7 * unit, BAND)
  const left = Math.round((size - width) / 2)
  const top = Math.round(11.5 * unit - 2.5 * dot)
  for (let letter = 0; letter < label.length; letter++) {
    const bits = GLYPHS[label[letter] as string] ?? 0
    for (let at = 0; at < 15; at++) {
      if ((bits >> (14 - at)) & 1) fill(left + (letter * 4 + at % 3) * dot, top + Math.floor(at / 3) * dot, dot, dot, PAPER)
    }
  }
  return data
}

export function createGetFileIcon (images: { createFromBitmap: (buffer: Uint8Array, options: { width: number, height: number }) => NativeImage }) {
  return async function getFileIcon (path: string, options?: { size?: string }): Promise<NativeImage> {
    if (typeof path !== 'string') throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(path))
    const size = SIZES[options?.size ?? 'normal'] ?? (SIZES.normal as number)
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    const label = dot <= 0 ? '' : name.slice(dot + 1, dot + 4).toUpperCase().replace(/[^A-Z0-9]/g, '')
    const rgba = sheet(size, label)
    // Every pixel is opaque or clear, so the premultiplied bytes are the straight ones, blue first.
    for (let at = 0; at < rgba.length; at += 4) [rgba[at], rgba[at + 2]] = [rgba[at + 2] as number, rgba[at] as number]
    return images.createFromBitmap(rgba, { width: size, height: size })
  }
}
