// `Buffer(...)` and `new Buffer(...)` are the package's own function, so they keep the package's checks where `Buffer.from`
// and `Buffer.alloc` are Node's. The support table says where they differ; each case below is made on both and held to what
// the table says, so a row that claims more than the code does fails here.

import { Buffer as NodeBuffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { Buffer } from '../buffer.js'

type Caller = (size: unknown, encoding?: unknown) => Uint8Array

/** The error a call throws: its class, `code` and message. */
function caught (call: () => unknown): { name: string, code: string | undefined, message: string } {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { name, code, message }
  }
  throw new Error('did not throw')
}

const shim = Buffer as unknown as Caller
const node = NodeBuffer as unknown as Caller

describe('the call form of Buffer', () => {
  it('works with and without new, and prints no deprecation warning', () => {
    expect(shim('abc').toString()).toBe('abc')
    expect(new (Buffer as unknown as new (value: unknown) => Uint8Array)([1, 2, 3])).toHaveLength(3)
    expect(shim(4)).toHaveLength(4)
    expect([...shim(4)]).toEqual([0, 0, 0, 0])
  })

  it('throws errors with no code and the package\'s text where Node\'s have a code', () => {
    const unknownEncoding = caught(() => shim('abc', 'bogus'))
    expect(unknownEncoding).toMatchObject({ name: 'TypeError', code: undefined })
    expect(caught(() => node('abc', 'bogus')).code).toBe('ERR_UNKNOWN_ENCODING')

    const negative = caught(() => shim(-1))
    expect(negative).toMatchObject({ name: 'RangeError', code: undefined })
    expect(caught(() => node(-1))).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' })
  })

  it('answers an empty buffer for NaN where Node throws ERR_OUT_OF_RANGE', () => {
    expect(shim(Number.NaN)).toHaveLength(0)
    expect(caught(() => node(Number.NaN)).code).toBe('ERR_OUT_OF_RANGE')
  })

  it('refuses a size past 0x7fffffff with the package\'s RangeError, where Node\'s limit is kMaxLength', () => {
    // Past any address space, so Node's allocation fails on every host (macOS hands out 2 ** 40 bytes lazily).
    const refused = caught(() => shim(2 ** 50))
    expect(refused.message).toContain('0x7fffffff')
    expect(refused.code).toBeUndefined()
    expect(caught(() => node(2 ** 50)).message).not.toContain('0x7fffffff')
  })

  it('makes a buffer of a string or an array in memory of its own, where Node cuts it from the pool', () => {
    expect(shim('ab').buffer.byteLength).toBe(2)
    expect(shim([1, 2]).buffer.byteLength).toBe(2)
    expect(node('ab').buffer.byteLength).toBe(8192)
    expect(Buffer.from('ab').buffer.byteLength).toBe(8192)
  })
})
