// A module that says it is longer than it is (memory-bounds.ts, arena/rewrite.ts), as a program that makes code may write one
// by mistake: it is read before the engine refuses it, and what reads it stops where its bytes do, not where it says they do.

import { describe, expect, it } from 'vitest'
import { addArena } from '../arena/rewrite.js'
import { followMemoryGrowth } from '../memory-bounds.js'
import { joined, leb } from '../wasm-code.js'

const FAR = 2 ** 31
const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]

/** A module of one function, whose type section and code section are these. */
const module = (types: readonly number[], code: readonly number[]): Uint8Array => joined([
  [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0], section(1, types), section(2, [1, ...text('e'), ...text('m'), 2, 3, 1, ...leb(65_536)]), section(3, [1, 0]), section(10, code)
])
const EMPTY = [1, 0x60, 0, 0]
/** `i32.const 0, i32.const 0, i32.const 0, memory.fill`: what a rewriter looks for. */
const FILL = [0x41, 0, 0x41, 0, 0x41, 0, 0xfc, 11, 0]

const lies = {
  'a function': module(EMPTY, [2, FILL.length + 2, 0, ...FILL, 0x0b, ...leb(FAR), 0, 0x0b]),
  'a list of a function\'s types': module([1, 0x60, ...leb(FAR)], [1, FILL.length + 2, 0, ...FILL, 0x0b]),
  'the types of a select': module(EMPTY, [1, FILL.length + 8, 0, ...FILL, 0x1c, ...leb(FAR), 0x0b])
}

describe.each(Object.entries(lies))('a module that lies about the length of %s', (_, bytes) => {
  it('is read no further than it goes', () => {
    const started = performance.now()
    expect(WebAssembly.validate(followMemoryGrowth(bytes) as Uint8Array<ArrayBuffer>)).toBe(false)
    try { expect(WebAssembly.validate(addArena(bytes) as Uint8Array<ArrayBuffer>)).toBe(false) } catch (error) { expect((error as Error).name).not.toBe('AssertionError') }
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
