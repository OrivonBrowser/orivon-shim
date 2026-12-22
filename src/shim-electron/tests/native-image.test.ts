// `nativeImage` and `app.getFileIcon` against what a running Electron answered: the recorded case itself is run over
// this package's, and every answer but the named ones is Electron's.

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import { encode } from 'fast-png'
import facts from '../../../scripts/data/electron-facts.json'
import { createGetFileIcon } from '../file-icon.js'
import { createNativeImage } from '../native-image.js'

const require = createRequire(import.meta.url)
const nativeImage = createNativeImage({ readFile: (path) => { try { return readFileSync(path) } catch { return undefined } } })
const app = { getFileIcon: createGetFileIcon(nativeImage) }
const recorded = facts.facts['native-image'] as Record<string, any>

describe('nativeImage beside Electron', () => {
  it('answers the recorded case as Electron does', async () => {
    const answers = await require('./facts/native-image.cjs')({ app, nativeImage })
    // Members Linux's Electron has and no app can use in a page: they are not there.
    expect(answers).toEqual({ ...recorded, handle: 'answers undefined', menuSymbol: 'undefined' })
  })

  it('reads an interlaced PNG, and a PNG of each colour type and depth, as its pixels', () => {
    const data = new Uint8Array([10, 20, 30, 40, 50, 60])
    const interlaced = nativeImage.createFromBuffer(encode({ width: 2, height: 1, data, channels: 3, depth: 8 }, { interlace: 'Adam7' }))
    expect([...interlaced.toBitmap()]).toEqual([30, 20, 10, 255, 60, 50, 40, 255])
    const greyAlpha = nativeImage.createFromBuffer(encode({ width: 1, height: 1, data: new Uint16Array([0xffff, 0x8000]), channels: 2, depth: 16 }))
    expect([...greyAlpha.toBitmap()]).toEqual([128, 128, 128, 128])
  })

  it('writes a JPEG that reads back near what it was, over black where it was clear', () => {
    const pixels = Buffer.alloc(8 * 8 * 4)
    for (let at = 0; at < pixels.length; at += 4) pixels.set([200, 100, 50, 255], at)
    const image = nativeImage.createFromBitmap(pixels, { width: 8, height: 8 })
    const decoded = jpeg.decode(image.toJPEG(100), { useTArray: true })
    expect(decoded.data[0]).toBeCloseTo(50, -1)
    expect(decoded.data[2]).toBeCloseTo(200, -1)
    expect(nativeImage.createFromBuffer(image.toJPEG(90)).getSize()).toEqual({ width: 8, height: 8 })
    expect(() => (image.toJPEG as () => Buffer)()).toThrow('Insufficient number of arguments.')
  })

  it('writes a JPEG in a page that has no Buffer of its own, and leaves none behind', () => {
    const image = nativeImage.createFromBitmap(new Uint8Array(4), { width: 1, height: 1 })
    const own = globalThis.Buffer
    const realm = globalThis as { Buffer?: unknown }
    delete realm.Buffer
    let start: number[] = []
    let after: unknown
    try {
      start = [...image.toJPEG(90).subarray(0, 2)]
      after = realm.Buffer
    } finally {
      realm.Buffer = own
    }
    expect([start, after]).toEqual([[0xff, 0xd8], undefined])
  })

  it('resizes by averaging what it shrinks, and keeps a flat colour flat', () => {
    const image = nativeImage.createFromBitmap(Buffer.from([0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255, 100, 100, 100, 255]), { width: 2, height: 2 })
    const [first] = image.resize({ width: 1 }).toBitmap()
    expect(first).toBe(50)
    const flat = nativeImage.createFromBitmap(Buffer.alloc(36, 200), { width: 3, height: 3 }).resize({ width: 7, height: 5 })
    expect(new Set(flat.toBitmap())).toEqual(new Set([200]))
  })

  it('draws an icon that carries the extension', async () => {
    const [text, plain] = await Promise.all([app.getFileIcon('/a/b.txt'), app.getFileIcon('/a/b')])
    expect(text.toBitmap().equals(plain.toBitmap())).toBe(false)
    expect(app.getFileIcon.name).toBe('getFileIcon')
    await expect((app.getFileIcon as (path: unknown) => Promise<unknown>)(1)).rejects.toThrow(TypeError)
  })
})
