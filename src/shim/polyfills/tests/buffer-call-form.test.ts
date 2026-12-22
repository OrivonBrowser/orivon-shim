// `Buffer(...)` and `new Buffer(...)`, and a string too long to make, held to Node 24.11.1's own: each case is made on
// both and the answers compared.

import { Buffer as NodeBuffer, constants as nodeConstants } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { Buffer, kStringMaxLength } from '../buffer.js'

type Caller = (value?: unknown, encodingOrOffset?: unknown, length?: unknown) => Uint8Array

const shim = Buffer as unknown as Caller
const node = NodeBuffer as unknown as Caller

/** What a call gives: the bytes and whether they were cut from the pool, or the error it throws. */
function answer (call: () => Uint8Array): unknown {
  try {
    const made = call()
    return { bytes: [...made.subarray(0, 16)], length: made.length, pooled: made.buffer.byteLength === 8192 }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { name, code, message }
  }
}

const CASES: Record<string, unknown[]> = {
  string: ['abc'],
  stringWithEncoding: ['ff00', 'hex'],
  unknownEncoding: ['abc', 'bogus'],
  array: [[1, 2, 3]],
  arrayLike: [{ length: 2, 0: 7, 1: 8 }],
  size: [4],
  zero: [0],
  fraction: [1.5],
  negative: [-1],
  nan: [Number.NaN],
  pastMaxLength: [2 ** 53],
  sizeWithStringEncoding: [3, 'utf8'],
  sizeWithNumber: [3, 5],
  nothing: [],
  null: [null],
  object: [{}],
  boolean: [true],
  arrayBuffer: [new ArrayBuffer(8), 2, 3],
  outOfBounds: [new ArrayBuffer(8), 20],
  view: [new Uint16Array([1, 2, 3])]
}

describe('the call form of Buffer', () => {
  it.each(Object.entries(CASES))('answers %s as Node does', (_name, args) => {
    expect(answer(() => shim(...args))).toEqual(answer(() => node(...args)))
  })

  it('answers the same with new', () => {
    const Made = Buffer as unknown as new (value: unknown) => Uint8Array
    expect(answer(() => new Made('ab'))).toEqual(answer(() => new (NodeBuffer as unknown as new (value: unknown) => Uint8Array)('ab')))
    expect(new Made([1, 2])).toBeInstanceOf(Buffer)
  })

  it('keeps Node\'s name, length and links between the class and its prototype', () => {
    const shape = (B: unknown): unknown[] => {
      const made = B as { name: string, length: number, prototype: { constructor: unknown } }
      return [made.name, made.length, made.prototype.constructor === made, Object.getPrototypeOf(made) === Uint8Array, Object.getPrototypeOf(made.prototype) === Uint8Array.prototype]
    }
    expect(shape(Buffer)).toEqual(shape(NodeBuffer))
    expect(Buffer.from([1, 2, 3]).map((byte) => byte)).toBeInstanceOf(Buffer)
  })

  it('cuts what it makes from the class\'s own pool, whose size a program can set', () => {
    const pool = Buffer as unknown as { poolSize: number }
    const before = pool.poolSize
    pool.poolSize = 128 * 1024
    try {
      Buffer.from(new Array(60000).fill(1))
      expect(shim('pooled').buffer.byteLength).toBe(128 * 1024)
    } finally {
      pool.poolSize = before
    }
  })

  it('warns DEP0005 once, with Node\'s message', async () => {
    vi.resetModules()
    const emitted: unknown[][] = []
    const spy = vi.spyOn(process, 'emitWarning').mockImplementation((...args: unknown[]) => { emitted.push(args) })
    try {
      const { nodeBufferClass } = await import('../buffer-call.js')
      const made = nodeBufferClass(class Made { static from (): string { return 'made' } } as never) as unknown as (value: string) => unknown
      made('a')
      made('b')
    } finally {
      spy.mockRestore()
    }
    expect(emitted).toEqual([['Buffer() is deprecated due to security and usability issues. Please use the Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.', 'DeprecationWarning', 'DEP0005']])
  })
})

describe('a string longer than the longest one', () => {
  it('is Node\'s ERR_STRING_TOO_LONG under each encoding', () => {
    expect(kStringMaxLength).toBe(nodeConstants.MAX_STRING_LENGTH)
    const bytes = Buffer.allocUnsafe(kStringMaxLength + 1)
    const nodeBytes = NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
    const half = Math.ceil(kStringMaxLength / 2) + 1
    const threeQuarters = Math.ceil(kStringMaxLength * 3 / 4) + 3
    const read = (from: { length: number, toString: (encoding: string) => string, subarray: (start: number, end: number) => unknown }): unknown[] => [
      ['latin1', from.length], ['ascii', from.length], ['utf8', from.length], ['hex', half], ['base64', threeQuarters], ['base64url', threeQuarters]
    ].map(([encoding, size]) => answer(() => { (from.subarray(0, size as number) as typeof from).toString(encoding as string); return new Uint8Array(0) }))
    const nodeAnswers = read(nodeBytes as never)
    expect(read(bytes as never)).toEqual(nodeAnswers)
    expect(nodeAnswers[0]).toMatchObject({ code: 'ERR_STRING_TOO_LONG' })
  }, 120_000)

  // Chromium's TextDecoder answers '' past the longest string where Node's throws, so UTF-8 is refused on its byte
  // count, as Node's Buffer refuses it: also where the characters would fit.
  it('refuses UTF-8 by its byte count, under a TextDecoder that answers an empty string', () => {
    const bytes = Buffer.alloc(kStringMaxLength + 2, 'é')
    const nodeBytes = NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
    const read = (from: { toString: () => string }): unknown => answer(() => { from.toString(); return new Uint8Array(0) })
    const expected = read(nodeBytes)
    const decode = vi.spyOn(TextDecoder.prototype, 'decode').mockReturnValue('')
    try {
      expect(read(bytes)).toEqual(expected)
    } finally {
      decode.mockRestore()
    }
    expect(expected).toMatchObject({ code: 'ERR_STRING_TOO_LONG' })
  }, 120_000)
})
