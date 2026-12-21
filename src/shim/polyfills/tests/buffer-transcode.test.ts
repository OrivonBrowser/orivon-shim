// buffer.transcode, checked against Node's own over the four encodings it converts between: the same bytes for
// every input that converts, the same refusal for every input that does not, the same `?` and the same silence
// for a character the target cannot hold.

import { Buffer as NodeBuffer, transcode as nodeTranscode } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import bufferModule, { Buffer as PageBuffer, transcode } from '../buffer.js'

const ENCODINGS = ['utf8', 'ucs2', 'latin1', 'ascii'] as const

/** What a call answers: the bytes in hex, or the error's name, code, errno and message. */
function outcome (call: () => Uint8Array): string {
  try {
    return `ok:${NodeBuffer.from(call()).toString('hex')}`
  } catch (caught) {
    const error = caught as Error & { code?: unknown, errno?: unknown }
    return `error:${error.name}:${String(error.code)}:${String(error.errno)}:${error.message}`
  }
}

const both = (source: unknown, from: unknown, to: unknown): [string, string] => [
  outcome(() => nodeTranscode(source as Uint8Array, from as 'utf8', to as 'utf8')),
  outcome(() => transcode(source as Uint8Array, from, to))
]

/** The byte runs a converter has to take a position on: good and bad UTF-8, UTF-16 with lone surrogates, ignorables. */
const CHUNKS: number[][] = [
  [0x61], [0xc3, 0xa9], [0xe2, 0x82, 0xac], [0xf0, 0x9f, 0x98, 0x80], [0xc0], [0xc1, 0x81], [0xe0, 0x80, 0x80],
  [0xe0, 0xa0], [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xf5],
  [0xf8, 0x88, 0x80, 0x80, 0x80], [0xff], [0x80], [0xbf], [0xef, 0xbb, 0xbf], [0xef, 0xbf, 0xbe], [0xef, 0xbf, 0xbf],
  [0xe2, 0x80, 0x8b], [0xc2, 0xad], [0xe2], [0xf0, 0x9f], [0xf0, 0x9f, 0x98], [0xf4, 0x8f, 0xbf, 0xbf], [0x00],
  [0xff, 0xfe], [0xfe, 0xff], [0x00, 0xd8], [0x00, 0xdc], [0x3d, 0xd8, 0x00, 0xde], [0xff, 0xdb, 0xff, 0xdf],
  [0xff, 0xff], [0xad, 0x00], [0x0b, 0x20], [0xfd, 0xff], [0x41, 0x00], [0xe9, 0x00], [0xac, 0x20]
]

/** A fixed pseudo-random sequence, so a failure names the same input on every run. */
function sequence (seed: number): () => number {
  let state = seed
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
}

describe('buffer.transcode agrees with Node', () => {
  it('on 6000 random byte strings, every pair of the four encodings', () => {
    const next = sequence(20241219)
    const mismatches: string[] = []
    for (let run = 0; run < 6000; run++) {
      const bytes: number[] = []
      const count = Math.floor(next() * 6)
      for (let index = 0; index < count; index++) {
        if (next() < 0.8) bytes.push(...CHUNKS[Math.floor(next() * CHUNKS.length)]!)
        else bytes.push(Math.floor(next() * 256))
      }
      const source = NodeBuffer.from(bytes)
      for (const from of ENCODINGS) {
        for (const to of ENCODINGS) {
          const [node, shim] = both(source, from, to)
          if (node !== shim) mismatches.push(`${from}>${to} ${source.toString('hex')}\n node ${node}\n shim ${shim}`)
        }
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([])
  })

  it('on every single byte and every unit pair, in every direction', () => {
    const mismatches: string[] = []
    for (const from of ENCODINGS) {
      for (const to of ENCODINGS) {
        for (let byte = 0; byte < 256; byte++) {
          const [node, shim] = both(NodeBuffer.from([byte]), from, to)
          if (node !== shim) mismatches.push(`${from}>${to} ${byte}`)
        }
        for (const high of [0x00, 0x20, 0x41, 0xad, 0xd8, 0xdb, 0xdc, 0xdf, 0xe9, 0xfe, 0xff]) {
          for (const low of [0x00, 0x01, 0x3d, 0x7f, 0x80, 0xd8, 0xdc, 0xfe, 0xff]) {
            const [node, shim] = both(NodeBuffer.from([low, high]), from, to)
            if (node !== shim) mismatches.push(`${from}>${to} ${low} ${high}`)
          }
        }
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([])
  })

  it('on a character the single-byte target lacks: `?`, or nothing for a default-ignorable one', () => {
    const text = 'a\u00e9\u20ac\u{1f600}\u00ad\u200b\ufeff\ufe0f\u{e0100}z'
    for (const to of ['latin1', 'ascii'] as const) {
      const [node, shim] = both(NodeBuffer.from(text), 'utf8', to)
      expect(shim).toBe(node)
    }
    expect(NodeBuffer.from(transcode(NodeBuffer.from('€'), 'utf8', 'ascii')).toString('latin1')).toBe('?')
    expect(NodeBuffer.from(transcode(NodeBuffer.from('a\u200bb'), 'utf8', 'latin1')).toString('latin1')).toBe('ab')
  })

  it('on the encoding names Node spells: case, aliases, a NUL cut-off, and the names it has no converter for', () => {
    const source = NodeBuffer.from('héllo €')
    const names: unknown[] = [
      'utf8', 'UTF8', 'utf-8', 'UTF-8', 'Utf-8', 'ucs2', 'UCS2', 'ucs-2', 'UCS-2', 'utf16le', 'UTF16LE', 'utf-16le', 'UTF-16LE',
      'latin1', 'LATIN1', 'binary', 'BINARY', 'ascii', 'ASCII', 'hex', 'HEX', 'base64', 'base64url', 'utf-32', 'ucs2\0junk',
      'utf8\0', '', ' utf8', 'utf8 ', 'iso-8859-1', undefined, null, 8, {}, Symbol.iterator
    ]
    const mismatches: string[] = []
    for (const from of names) {
      for (const to of names) {
        const [node, shim] = both(source, from, to)
        if (node !== shim) mismatches.push(`${String(from)}>${String(to)}\n node ${node}\n shim ${shim}`)
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([])
  })
})

describe('buffer.transcode as a function', () => {
  it('names the two refusals the way Node does', () => {
    const [node, shim] = both(NodeBuffer.from('a'), 'utf8', 'hex')
    expect(node).toBe('error:Error:U_ILLEGAL_ARGUMENT_ERROR:1:Unable to transcode Buffer [U_ILLEGAL_ARGUMENT_ERROR]')
    expect(shim).toBe(node)
    const [nodeBad, shimBad] = both(NodeBuffer.from([0xff]), 'utf8', 'ucs2')
    expect(nodeBad).toBe('error:Error:U_INVALID_CHAR_FOUND:10:Unable to transcode Buffer [U_INVALID_CHAR_FOUND]')
    expect(shimBad).toBe(nodeBad)
  })

  it('answers an empty source with an empty buffer before it reads the encodings, as Node does', () => {
    for (const source of [new Uint8Array(0), NodeBuffer.alloc(0)]) {
      expect(both(source, 'nope', 'worse')).toEqual(['ok:', 'ok:'])
    }
    expect(transcode(new Uint8Array(0), 'utf8', 'ucs2')).toHaveLength(0)
  })

  it('refuses a source that is not a Buffer or Uint8Array, with the message Node gives', () => {
    const forged = { [Symbol.toStringTag]: 'Uint8Array', length: 1 }
    const sources: unknown[] = [null, undefined, 'text', 5, {}, [1, 2], new Uint16Array(2), new DataView(new ArrayBuffer(2)), new ArrayBuffer(2), forged]
    for (const source of sources) {
      const [node, shim] = both(source, 'utf8', 'ucs2')
      expect(shim).toBe(node)
      expect(shim).toContain('ERR_INVALID_ARG_TYPE')
    }
  })

  it('takes a plain Uint8Array, a view at an offset, and a view over shared memory', () => {
    const backing = new Uint8Array([0x78, 0x78, 0xc3, 0xa9, 0x78])
    const offset = backing.subarray(2, 4)
    expect(both(offset, 'utf8', 'ucs2')[1]).toBe(both(offset, 'utf8', 'ucs2')[0])
    expect(both(offset, 'utf8', 'ucs2')[1]).toBe('ok:e900')
    const shared = new Uint8Array(new SharedArrayBuffer(2))
    shared.set([0xc3, 0xa9])
    expect(both(shared, 'utf8', 'ucs2')[1]).toBe(both(shared, 'utf8', 'ucs2')[0])
    expect(both(shared, 'utf8', 'latin1')[1]).toBe(both(shared, 'utf8', 'latin1')[0])
  })

  it('answers a Buffer of its own that owns the bytes it wrote, never a view over the source', () => {
    const source = NodeBuffer.from('abc')
    const result = transcode(source, 'latin1', 'latin1')
    expect(result).toBeInstanceOf(PageBuffer)
    expect(result).not.toBe(source)
    result[0] = 0x7a
    expect(source.toString()).toBe('abc')
    expect(result.length).toBe(3)
    expect(result.byteOffset + result.length).toBeLessThanOrEqual(result.buffer.byteLength)
  })

  it('is the default export\'s transcode, a function of Node\'s arity', () => {
    expect(bufferModule.transcode).toBe(transcode)
    expect(transcode.length).toBe(nodeTranscode.length)
  })
})
