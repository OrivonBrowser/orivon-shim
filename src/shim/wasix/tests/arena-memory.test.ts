// The rewritten memory instructions (arena/) against one flat memory: random programs of loads and stores of every
// width, SIMD with its lanes, atomics with wait and notify, and copies and fills within and across the two memories.

import { describe, expect, it } from 'vitest'
import { ARENA, ARENA_PAGES, PAGE } from '../arena/layout.js'
import { addArena } from '../arena/rewrite.js'
import { followMemoryGrowth } from '../memory-bounds.js'
import { type Flat, memoryProgram, OWN_BYTES, PARAMS, random, WINDOW } from './support/memory-programs.js'

const PROGRAMS = 450

describe('a rewritten module over its two memories', () => {
  it('leaves them as one flat memory would be', () => {
    const memory = new WebAssembly.Memory({ initial: OWN_BYTES / PAGE, maximum: ARENA / PAGE, shared: true })
    const arena = new WebAssembly.Memory({ initial: ARENA_PAGES, maximum: ARENA_PAGES, shared: true })
    const real: Flat = {
      own: new Uint8Array(memory.buffer),
      low: new Uint8Array(arena.buffer, 0, WINDOW),
      high: new Uint8Array(arena.buffer, arena.buffer.byteLength - WINDOW, WINDOW)
    }
    const next = random(1)
    const start: Flat = {
      own: Uint8Array.from({ length: OWN_BYTES }, () => next(256)),
      low: Uint8Array.from({ length: WINDOW }, () => next(256)),
      high: Uint8Array.from({ length: WINDOW }, () => next(256))
    }
    let trapped = 0
    for (let seed = 1; seed <= PROGRAMS; seed++) {
      const model: Flat = { own: start.own.slice(), low: start.low.slice(), high: start.high.slice() }
      const program = memoryProgram(seed, model)
      real.own.set(start.own); real.low.set(start.low); real.high.set(start.high)
      const rewritten = followMemoryGrowth(addArena(program.bytes, seed % 2 === 0 ? 'inline' : 'helper'))
      const module = new WebAssembly.Module(rewritten as Uint8Array<ArrayBuffer>)
      const run = new WebAssembly.Instance(module, { env: { memory, __orivon_arena: arena } }).exports['run'] as (...values: number[]) => void
      const args = Array.from({ length: PARAMS }, (_, at) => program.args[at] ?? 0)
      const said = `seed ${seed}:\n${program.steps.join('\n')}`
      if (program.traps) {
        trapped++
        expect(() => { run(...args) }, said).toThrow(WebAssembly.RuntimeError)
      } else run(...args)
      for (const part of ['own', 'low', 'high'] as const) {
        const at = real[part].findIndex((byte, index) => byte !== model[part][index])
        expect(at, `${part} differs, ${said}`).toBe(-1)
      }
    }
    expect(trapped).toBeGreaterThan(PROGRAMS / 4)
  }, 30_000)
})
