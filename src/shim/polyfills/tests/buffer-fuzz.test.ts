// The shim's Buffer against Node's on generated input: text of every awkward kind through each of the seven encodings
// (write, read, byte length, make), and random buffers through search, compare, fill, copy and the number accessors.
// The generator is seeded, so a failure names the same case every run.

import { describe, expect, it } from 'vitest'
import { Buffer as ShimBuffer } from '../buffer.js'

type Class = typeof Buffer

function random (seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const ENCODINGS = ['utf8', 'ucs2', 'latin1', 'ascii', 'hex', 'base64', 'base64url'] as const
const TEXT = 'ABCZabcz0189+/-_=== \n\t\ré€ŁĀ\u0000fFgG😀𐀀'.split(/(?:)/u)
const HEX = '0123456789abcdefABCDEFgG xyzŁİ'.split('')

describe('the shim Buffer against Node\'s on generated input', () => {
  it('writes, reads, sizes and makes text in every encoding as Node does', () => {
    const next = random(12345)
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
    const wrong: string[] = []
    for (let round = 0; round < 6000; round++) {
      const encoding = pick(ENCODINGS)
      const pool = encoding === 'hex' && next() < 0.7 ? HEX : TEXT
      let text = ''
      for (let k = Math.floor(next() * (next() < 0.1 ? 40 : 9)); k > 0; k--) text += pick(pool)
      const capacity = Math.floor(next() * 12)
      const offset = Math.floor(next() * 4)
      const size = capacity + offset + Math.floor(next() * 3)
      const node = Buffer.alloc(size, 0x7a)
      const shim = ShimBuffer.alloc(size, 0x7a)
      const nodeWritten = node.write(text, offset, capacity, encoding)
      const shimWritten = shim.write(text, offset, capacity, encoding)
      if (nodeWritten !== shimWritten || !node.equals(shim)) wrong.push(`write ${encoding} ${JSON.stringify(text)} ${offset},${capacity},${size}: ${nodeWritten} ${node.toString('hex')} / ${shimWritten} ${shim.toString('hex')}`)
      if (Buffer.byteLength(text, encoding) !== ShimBuffer.byteLength(text, encoding)) wrong.push(`byteLength ${encoding} ${JSON.stringify(text)}`)
      if (!Buffer.from(text, encoding).equals(ShimBuffer.from(text, encoding))) wrong.push(`from ${encoding} ${JSON.stringify(text)}`)
      const bytes = new Uint8Array(Math.floor(next() * 12))
      for (let k = 0; k < bytes.length; k++) bytes[k] = next() < 0.5 ? Math.floor(next() * 256) : pick([0x41, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0xed, 0xa0, 0x80, 0xff, 0xef, 0xbb, 0xbf, 0x00, 0x7f, 0x80])
      const from = Math.floor(next() * (bytes.length + 1))
      const to = from + Math.floor(next() * (bytes.length - from + 1))
      if (Buffer.from(bytes).toString(encoding, from, to) !== ShimBuffer.from(bytes).toString(encoding, from, to)) wrong.push(`toString ${encoding} ${Buffer.from(bytes).toString('hex')} ${from},${to}`)
    }
    expect(wrong.slice(0, 20)).toEqual([])
  }, 30_000)

  it('searches, compares, fills, copies and concatenates as Node does', () => {
    const next = random(777)
    const int = (below: number): number => Math.floor(next() * below)
    const wrong: string[] = []
    const same = (label: string, call: (B: Class) => unknown): void => {
      const outcome = (B: Class): string => {
        try {
          const value = call(B)
          return value instanceof Uint8Array ? `bytes ${Buffer.from(value).toString('hex')}` : JSON.stringify(value) ?? 'undefined'
        } catch (error) {
          return `throw ${(error as { code?: string }).code} ${(error as Error).message}`
        }
      }
      const want = outcome(Buffer)
      const got = outcome(ShimBuffer as unknown as Class)
      if (want !== got) wrong.push(`${label}: ${want} / ${got}`)
    }
    for (let round = 0; round < 4000; round++) {
      const hay = Array.from({ length: int(14) }, () => int(4) + 97)
      const needle = Array.from({ length: int(4) }, () => int(4) + 97)
      const offset = [undefined, 0, 1, 2, 5, 13, 20, -1, -3, -20, 1.9, NaN][int(12)]
      const encoding = ['utf8', 'ucs2', 'latin1', 'hex', 'base64'][int(5)] as BufferEncoding
      const text = String.fromCharCode(...needle)
      same(`indexOf ${hay.join()} ${text} ${String(offset)} ${encoding}`, (B) => [B.from(hay).indexOf(B.from(needle), offset), B.from(hay).lastIndexOf(B.from(needle), offset), B.from(hay).indexOf(text, offset, encoding), B.from(hay).lastIndexOf(text, offset, encoding)])
      same(`indexOf ucs2 buffer ${hay.join()} ${text} ${String(offset)}`, (B) => [B.from(hay).indexOf(B.from(needle), offset, 'ucs2'), B.from(hay).lastIndexOf(B.from(needle), offset, 'ucs2'), B.from(hay).includes(needle[0] ?? 97, offset)])
      const range = [int(3), int(5), int(3), int(14)] as const
      same(`compare ${hay.join()} ${needle.join()} ${range.join()}`, (B) => [B.compare(B.from(hay), B.from(needle)), B.from(hay).compare(B.from(needle), ...range), B.from(hay).equals(B.from(hay))])
      const fillValue = [needle.length > 0 ? B2(needle) : 'a', text, 7, 'é', '6162', 'zz'][int(6)]
      same(`fill ${hay.join()} ${String(fillValue)} ${String(offset)}`, (B) => B.alloc(hay.length).fill(fillValue as never, offset as number, undefined, encoding))
      const places = [int(9), int(15), int(15)] as const
      same(`copy ${hay.join()} ${places.join()}`, (B) => { const target = B.alloc(8, 1); return [B.from(hay).copy(target, ...places), target.toString('hex')] })
      const total = [undefined, 0, 3, 30][int(4)]
      same(`concat ${hay.join()} ${String(total)}`, (B) => B.concat([B.from(hay), B.from(needle)], total))
      same(`numbers ${hay.join()} ${String(offset)}`, (B) => {
        const b = B.from([...hay, 255, 254, 253, 252, 251, 250, 249, 248])
        return [b.readUInt16BE(offset as number), b.readInt32LE(offset as number), b.readDoubleBE(offset as number), b.readBigInt64LE(offset as number), b.readUIntBE(offset as number, 5), b.readIntLE(offset as number, 6)]
      })
    }
    expect(wrong.slice(0, 20)).toEqual([])
  }, 30_000)
})

/** A fill value that is a buffer of the given bytes, in the shape the two classes both take: a plain `Uint8Array`. */
function B2 (bytes: number[]): Uint8Array {
  return new Uint8Array(bytes)
}
