// What a PNG may ask of the decoder (`image-codecs.ts`), checked before it is read: `fast-png` inflates whatever a file
// holds, however few pixels its header declares, so the image data is inflated here first, to no more than those pixels
// take. Only the chunks a picture is made of are passed on: a colour profile or a text chunk is compressed data too.

import { Inflate } from 'pako'

const SIGNATURE_BYTES = 8
const KEPT = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'])
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
/** Adam7's seven passes: where each starts and how far apart its pixels are, across and down. */
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const

/** The bytes the lines of the image take once inflated: each line is one byte of filter and its pixels. */
function rawLength (width: number, height: number, bitsPerPixel: number, interlaced: boolean): number {
  const lines = (w: number, h: number): number => w === 0 || h === 0 ? 0 : h * (1 + Math.ceil(w * bitsPerPixel / 8))
  if (!interlaced) return lines(width, height)
  return PASSES.reduce((sum, [x, y, across, down]) => sum + lines(Math.ceil((width - x) / across), Math.ceil((height - y) / down)), 0)
}

/** Whether the zlib stream of `parts` inflates to no more than `limit` bytes. */
function inflatesWithin (parts: readonly Uint8Array[], limit: number): boolean {
  const inflator = new Inflate()
  let length = 0
  inflator.onData = (chunk) => {
    length += chunk.length
    if (length > limit) throw new RangeError('a PNG holds more image data than its size takes')
  }
  for (const part of parts) inflator.push(part)
  return true
}

/**
 * `png` with the chunks of its picture alone, or `null` for one of more than `maxPixels`, one whose first chunk is not
 * its only header, or one whose image data passes what its header declares. Throws for one that does not inflate.
 */
export function boundedPng (png: Uint8Array, maxPixels: number): Uint8Array | null {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const kept = [png.subarray(0, SIGNATURE_BYTES)]
  const data: Uint8Array[] = []
  let header: number | undefined
  for (let at = SIGNATURE_BYTES; at < png.length;) {
    const length = view.getUint32(at)
    const end = at + 12 + length
    if (end > png.length) return null
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if ((type === 'IHDR') !== (header === undefined)) return null
    if (type === 'IHDR') header = at + 8
    if (type === 'IDAT') data.push(png.subarray(at + 8, end - 4))
    if (KEPT.has(type)) kept.push(png.subarray(at, end))
    if (type === 'IEND') break
    at = end
  }
  if (header === undefined) return null
  const width = view.getUint32(header)
  const height = view.getUint32(header + 4)
  const bitsPerPixel = (png[header + 8] as number) * (CHANNELS[png[header + 9] as number] ?? 0)
  if (width * height > maxPixels || bitsPerPixel === 0) return null
  if (!inflatesWithin(data, rawLength(width, height, bitsPerPixel, png[header + 12] !== 0))) return null
  const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of kept) { out.set(part, at); at += part.length }
  return out
}
