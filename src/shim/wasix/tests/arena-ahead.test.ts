// The memory a family shares is grown ahead as a program's is (kernel/shared/arena.ts), and each of its programs reaches what is ahead: what
// one left there is in no mapping that is made later.

import { expect, it } from 'vitest'
import { ARENA, PAGE } from '../arena/layout.js'
import type { Resources } from '../kernel/limits.js'
import { Arena } from '../kernel/shared/arena.js'

const arena = (): Arena => new Arena(WebAssembly, () => ({ sharedMemoryBytes: 2 ** 31 }) as unknown as Resources)
/** A program of the family that writes past what is mapped, as far as the memory goes. */
const scribble = ({ memory }: Arena, from: number): void => { new Uint8Array(memory.buffer).fill(0xa5, from) }
const clean = (of: Arena, address: number, pages: number): boolean => of.bytes(address, pages * PAGE).every((byte) => byte === 0)

it('a new mapping past the last one is zeros, whoever wrote there before', () => {
  const made = arena()
  const first = made.take(1)
  expect(made.memory.buffer.byteLength).toBeGreaterThan(PAGE)
  scribble(made, PAGE)
  for (const pages of [1, 3, 30]) expect(clean(made, made.take(pages), pages)).toBe(true)
  expect(first).toBe(ARENA)
})

it('and so is what a mapping is made longer by, and what is taken again after it was given back', () => {
  const made = arena()
  const address = made.take(1)
  scribble(made, PAGE)
  expect(made.extend(address, 1, 20)).toBe(true)
  expect(clean(made, address + PAGE, 20)).toBe(true)
  scribble(made, 0)
  made.give(address, 21)
  scribble(made, 5 * PAGE)
  expect(clean(made, made.take(40), 40)).toBe(true)
})

it('grows the memory in steps all the same', () => {
  const made = arena()
  let grown = 0
  for (let n = 0, have = 0; n < 2000; n++) {
    made.take(1)
    if (made.memory.buffer.byteLength !== have) { have = made.memory.buffer.byteLength; grown++ }
  }
  expect(grown).toBeLessThan(40)
})
