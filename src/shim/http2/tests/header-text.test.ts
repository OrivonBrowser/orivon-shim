// A header field a peer refers to again is one string, not another copy of it.

import { describe, expect, it, vi } from 'vitest'
import { HeaderText } from '../header-text.js'

const decode = (heap: Uint8Array) => vi.fn((pointer: number, length: number) => String.fromCharCode(...heap.subarray(pointer, pointer + length)))

describe('HeaderText', () => {
  it('reads a field once however often it is referred to', () => {
    const heap = new Uint8Array(512).fill(0x61)
    const read = decode(heap)
    const text = new HeaderText()
    for (let i = 0; i < 100; i++) expect(text.read(heap, 8, 200, read)).toBe('a'.repeat(200))
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads again an address that now holds other bytes, or another length', () => {
    const heap = new Uint8Array(512).fill(0x61)
    const read = decode(heap)
    const text = new HeaderText()
    text.read(heap, 8, 200, read)
    heap[100] = 0x62
    expect(text.read(heap, 8, 200, read)).toBe(`${'a'.repeat(92)}b${'a'.repeat(107)}`)
    expect(text.read(heap, 8, 100, read)).toHaveLength(100)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('keeps a bounded amount of text, and still reads right past it', () => {
    const heap = new Uint8Array(1 << 16).fill(0x61)
    const read = decode(heap)
    const text = new HeaderText()
    for (let at = 0; at < 100; at++) expect(text.read(heap, at, 32768, read)).toHaveLength(32768)
    text.read(heap, 0, 32768, read)
    expect(read.mock.calls.length).toBeGreaterThan(100)
  })

  it('reads a field of a usual length once too', () => {
    const heap = new Uint8Array(64).fill(0x61)
    const read = decode(heap)
    const text = new HeaderText()
    for (let i = 0; i < 100; i++) text.read(heap, 0, 40, read)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('does not look up short text', () => {
    const heap = new Uint8Array(16).fill(0x61)
    const read = decode(heap)
    const text = new HeaderText()
    text.read(heap, 0, 4, read)
    text.read(heap, 0, 4, read)
    expect(read).toHaveBeenCalledTimes(2)
  })
})
