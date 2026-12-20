// `SlowBuffer(size)` checks its size as Node 24's does (a number from 0 to kMaxLength, else ERR_INVALID_ARG_TYPE or
// ERR_OUT_OF_RANGE) and answers a buffer of its own memory. The package's answered an empty buffer for anything that was not a
// number, which hid a wrong call. Each case is made on both and compared.

import { SlowBuffer as NodeSlowBuffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { Buffer, SlowBuffer } from '../buffer.js'

/** What a call answers or throws, as one line. */
function show (call: () => Uint8Array): string {
  try {
    return `ok ${call().length}`
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return `${name} ${code ?? ''} ${message}`
  }
}

/** Node prints DEP0030 for every first call; the warning is not what these cases compare. */
function nodeShows (size: unknown): string {
  const before = process.noDeprecation
  process.noDeprecation = true
  try {
    return show(() => (NodeSlowBuffer as unknown as (size: unknown) => Uint8Array)(size))
  } finally {
    process.noDeprecation = before ?? false
  }
}

const SIZES: unknown[] = ['x', '3', 3n, null, undefined, true, {}, [1], -1, -0, NaN, Infinity, -Infinity, 1.5, 0, 1, 10, 2 ** 53]

describe('SlowBuffer', () => {
  it.each(SIZES.map((size) => [String(typeof size === 'bigint' ? `${size}n` : size), size] as const))('answers %s as Node 24 does', (_label, size) => {
    expect(show(() => SlowBuffer(size))).toBe(nodeShows(size))
  })

  it('throws Node\'s error for a size that is not a number, where the package answered an empty buffer', () => {
    expect(() => SlowBuffer('not a size')).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' }) as Error)
    expect(() => SlowBuffer(-1)).toThrow(expect.objectContaining({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' }) as Error)
  })

  it('makes a buffer of its own memory, not a slice of the pool', () => {
    const made = SlowBuffer(10)
    expect(made).toBeInstanceOf(Buffer)
    expect(made.byteOffset).toBe(0)
    expect(made.buffer.byteLength).toBe(10)
  })
})
