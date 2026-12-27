// Memory filled with zeros that holds zeros already is left untouched (memory-bounds.ts): what a C library hands out a
// second time it clears whole, and a reservation of half a gigabyte would else take that much of the computer.

import { describe, expect, it } from 'vitest'
import { followMemoryGrowth } from '../memory-bounds.js'
import { joined, leb } from '../wasm-code.js'

const PAGE = 65_536
const PAGES = 8192

/** A module whose `fill(at, value, length)` is one `memory.fill` of the imported memory. */
function filler (): Uint8Array {
  const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
  const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]
  const code = [0, 0x20, 0, 0x20, 1, 0x20, 2, 0xfc, 11, 0, 0x0b]
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(1, [1, 0x60, 3, 0x7f, 0x7f, 0x7f, 0]),
    section(2, [1, ...text('env'), ...text('memory'), 2, 3, ...leb(1), ...leb(65_536)]),
    section(3, [1, 0]),
    section(7, [1, ...text('fill'), 0, 0]),
    section(10, [1, ...leb(code.length), ...code])
  ])
}

function made (): { memory: WebAssembly.Memory, bytes: Uint8Array, fill: (at: number, value: number, length: number) => void } {
  const memory = new WebAssembly.Memory({ initial: PAGES, maximum: 65_536, shared: true })
  const module = new WebAssembly.Module(followMemoryGrowth(filler()) as Uint8Array<ArrayBuffer>)
  const { fill } = new WebAssembly.Instance(module, { env: { memory } }).exports as { fill: (at: number, value: number, length: number) => void }
  return { memory, bytes: new Uint8Array(memory.buffer), fill }
}

describe('a memory filled', () => {
  // Windows and macOS give a page of its own to memory that is only read, so there it is taken either way.
  it.skipIf(process.platform !== 'linux')('takes none of the computer for zeros over zeros', () => {
    const { fill } = made()
    const before = process.memoryUsage.rss()
    fill(3, 0, PAGES * PAGE - 5)
    expect((process.memoryUsage.rss() - before) >> 20).toBeLessThan(64)
  })

  it('holds what it was filled with, wherever it starts and ends', () => {
    const { bytes, fill } = made()
    const span = 3 << 20
    for (const [at, length] of [[0, span], [1, span - 1], [4095, (1 << 20) + 1], [4096, 1 << 20], [70_001, (2 << 20) + 13], [9, 100], [PAGE, 0]] as const) {
      for (const value of [0, 256, 7]) {
        const expected = new Uint8Array(span + PAGE)
        // Dirty here and there: a page with its last byte alone, one in the middle, and what lies beside the range.
        for (const dirty of [0, at - 1, at, at + 4096, at + length - 1, at + length, 8191, 1_000_003, 2_097_151, span + 8]) if (dirty >= 0) expected[dirty] = 0xee
        bytes.set(expected)
        fill(at, value, length)
        expected.fill(value, at, at + length)
        expect(bytes.subarray(0, expected.length).findIndex((byte, index) => byte !== expected[index]), `${at}, ${length}, ${value}`).toBe(-1)
      }
    }
  })

  it('traps past the end and leaves everything as it was', () => {
    const { bytes, fill } = made()
    bytes.fill(1, bytes.length - 4)
    expect(() => { fill(bytes.length - (2 << 20), 0, (2 << 20) + 1) }).toThrow(WebAssembly.RuntimeError)
    expect(() => { fill(PAGE, 0, WRAPS) }).toThrow(WebAssembly.RuntimeError)
    expect([...bytes.subarray(bytes.length - 4)]).toEqual([1, 1, 1, 1])
  })

  it('reaches what another thread grew', () => {
    const { memory, fill } = made()
    memory.grow(16)
    const bytes = new Uint8Array(memory.buffer)
    const from = PAGES * PAGE
    bytes.fill(5, from, from + (1 << 20))
    fill(from, 0, 1 << 20)
    expect(bytes.subarray(from, from + (1 << 20)).every((byte) => byte === 0)).toBe(true)
  })
})

/** So long that the end wraps past 4 GiB. */
const WRAPS = -PAGE / 2
