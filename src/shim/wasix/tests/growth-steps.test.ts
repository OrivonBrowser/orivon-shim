// A program's memory grows in few steps of the engine's, and the program sees none of them (memory-size.ts).

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { copyMemory } from '../kernel/calls/fork.js'
import type { Call, Program } from '../kernel/types.js'
import { followMemoryGrowth, followOwnGrowth, growAhead } from '../memory-bounds.js'
import { boundMemory, growMemory, pagesHeld, stepTo } from '../memory-size.js'
import { readModuleInfo } from '../module-info.js'
import { made, MOST, PAGES, program } from './support/growing-program.js'

const WHOLE = 65_536
const sizeOf = (memory: WebAssembly.Memory): number => memory.grow(0)

/** Grows by `each` until the program has `to` pages, and answers how often the engine's memory grew for it. */
function grows ({ memory, exports }: ReturnType<typeof made>, to: number, each = 1): number {
  let count = 0
  for (let have = sizeOf(memory), before = exports.grow(0); before < to; before += each) {
    expect(exports.grow(each)).toBe(before)
    const now = sizeOf(memory)
    if (now !== have) { have = now; count++ }
  }
  return count
}

describe('a memory grown by a page at a time', () => {
  it('grows the engine some forty times to half a gigabyte, and says each size as if it had each time', () => {
    const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
    expect(grows(at, 8192)).toBeLessThan(50)
    expect(at.exports.size()).toBe(8192)
    expect(pagesHeld(at.memory, at.sizePage)).toBe(8192)
    // No more ahead than a step.
    expect(sizeOf(at.memory) - 8192).toBeLessThan(512)
  })

  it('is taken as far as its own most, to the page', () => {
    const at = made(followOwnGrowth(program(MOST, 1)))
    grows(at, MOST)
    expect([at.exports.size(), sizeOf(at.memory), at.exports.grow(1), at.exports.grow(WHOLE), at.exports.grow(-1), at.exports.grow(0), at.exports.size()]).toEqual([MOST, MOST, -1, -1, -1, MOST, MOST])
  })

  it('stops where the host has it stop for now, the engine too', () => {
    const at = made(followOwnGrowth(program(MOST, 1)))
    boundMemory(at.memory, at.sizePage, 1001)
    grows(at, 1001)
    expect([at.exports.grow(1), at.exports.size(), sizeOf(at.memory)]).toEqual([-1, 1001, 1001])
    boundMemory(at.memory, at.sizePage, 1010)
    expect([at.exports.grow(10), at.exports.grow(9), sizeOf(at.memory)]).toEqual([-1, 1001, 1010])
  })

  it('gives what the host takes to nobody else', () => {
    const at = made(followOwnGrowth(program(MOST, 1)))
    const taken = [at.exports.grow(1), growMemory(at.memory, 2, at.sizePage), at.exports.grow(3), growMemory(at.memory, 40, at.sizePage), at.exports.grow(1)]
    expect(taken).toEqual([4, 5, 7, 10, 50])
    expect(() => growMemory(at.memory, MOST, at.sizePage)).toThrow(RangeError)
    expect(growMemory(at.memory, MOST - 51, at.sizePage)).toBe(51)
    expect(() => growMemory(at.memory, 1, at.sizePage)).toThrow(RangeError)
  })

  it('gives each of several threads pages of its own', async () => {
    const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
    const [threads, times] = [6, 2000]
    const all = await Promise.all(Array.from({ length: threads }, async (_, thread) => await new Promise<number[]>((resolve, reject) => {
      const worker = new Worker(`const { workerData: { memory, module, times, by }, parentPort } = require('node:worker_threads')
const { grow } = new WebAssembly.Instance(module, { env: { memory } }).exports
parentPort.postMessage(Array.from({ length: times }, () => grow(by)))`, { eval: true, workerData: { memory: at.memory, module: at.module, times, by: thread % 2 + 1 } })
      worker.once('message', resolve).once('error', reject)
    })))
    const taken = new Set<number>()
    all.forEach((starts, thread) => { for (const start of starts) for (let page = start; page <= start + thread % 2; page++) taken.add(page) })
    expect(taken.size).toBe(threads / 2 * 3 * times)
    expect(at.exports.size()).toBe(PAGES + 1 + taken.size)
  })
})

it('a fork is as large as its program, without what was grown ahead', () => {
  const at = made(followOwnGrowth(program(MOST, 1)))
  const info = readModuleInfo(followOwnGrowth(program(MOST, 1)))
  const call = { kernel: { options: { wasm: WebAssembly } } } as unknown as Call
  const fresh = copyMemory(call, { info } as unknown as Program, at.memory)
  expect([sizeOf(fresh), pagesHeld(fresh, at.sizePage)]).toEqual([PAGES + 1, PAGES + 1])
  at.exports.grow(200)
  at.exports.grow(1)
  new Uint8Array(at.memory.buffer)[203 * 65_536] = 7
  expect(sizeOf(at.memory)).toBeGreaterThan(205)
  const copy = copyMemory(call, { info } as unknown as Program, at.memory)
  expect([sizeOf(copy), pagesHeld(copy, at.sizePage), new Uint8Array(copy.buffer)[203 * 65_536]]).toEqual([205, 205, 7])
  expect((new WebAssembly.Instance(at.module, { env: { memory: copy } }).exports as unknown as typeof at.exports).grow(1)).toBe(205)
})

describe('a program rewritten ahead', () => {
  /** `program(MOST, 1)` as hosts before this one rewrote it: three ways to grow a memory, the last with a bound. */
  const OLD = {
    'one without a bound': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgqyAQYfAQF/AkBBgAgQAyIADQBBfw8LIABBBzYCACAAKAIACwYAIAAQBAsEABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwtFAQN/IABAACEBAkAgAEUNACABQX9GDQAgASAAaiECA0BBgIAM/hACACIDIAJPDQFBgIAMIAMgAv5IAgAgA0cNAAsLIAELEAEBf0EDPwAiACAAQQRGGwsADQtvcml2b24uc2l6ZQM=',
    'one that leaves a growth by nothing': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgq5AQafgICAAAEBfwJAQYAIEAMiAA0AQX8PCyAAQQc2AgAgACgCAAuGgICAAAAgABAEC4SAgIAAABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwtAAQN/IABAACEBAkAgAUF/Rg0AIAEgAGohAgNAQYCADP4QAgAiAyACTw0BQYCADCADIAL+SAIAIANHDQALCyABCxABAX9BAz8AIgAgAEEERhsLAA0Lb3Jpdm9uLnNpemUD',
    'one with a bound': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgraAQafgICAAAEBfwJAQYAIEAMiAA0AQX8PCyAAQQc2AgAgACgCAAuGgICAAAAgABAEC4SAgIAAABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwthAQN/AkAgAEUNAEGEgAwoAgAiA0UNAD8AIABqIANNDQBBfw8LIABAACEBAkAgAUF/Rg0AIAEgAGohAgNAQYCADP4QAgAiAyACTw0BQYCADCADIAL+SAIAIANHDQALCyABCxABAX9BAz8AIgAgAEEERhsLAA0Lb3Jpdm9uLnNpemUD'
  }

  it.each(Object.entries(OLD))('by %s grows in steps too, and is as large as it was', (_, text) => {
    const old = new Uint8Array(Buffer.from(text, 'base64'))
    const ready = growAhead(old)
    expect(ready).not.toBe(old)
    expect(growAhead(ready)).toBe(ready)
    const at = made(ready)
    expect([at.sizePage, at.exports.size()]).toEqual([PAGES, PAGES])
    expect(grows(at, 2000)).toBeLessThan(35)
    expect(grows(made(old), 2000)).toBeGreaterThan(1900)
  })

  it('is left as it is by this host, as is one with no word for its size', () => {
    const own = followOwnGrowth(program(MOST, 1))
    expect(growAhead(own)).toBe(own)
    expect(growAhead(program(MOST, 1))).toEqual(program(MOST, 1))
  })

  it('has a library that was rewritten ahead know of what its other threads grew', () => {
    const ahead = followMemoryGrowth(program(MOST, 1))
    const at = made(followOwnGrowth(program(MOST, 1)))
    const module = new WebAssembly.Module(followMemoryGrowth(ahead, at.sizePage) as Uint8Array<ArrayBuffer>)
    const library = new WebAssembly.Instance(module, { env: { memory: at.memory } }).exports as unknown as typeof at.exports
    expect([at.exports.grow(5), library.size(), library.grow(2), at.exports.size()]).toEqual([4, 9, 9, 11])
  })
})

it('a step is an eighth of the memory, from 1 MiB to 32 MiB, and no less than what is asked', () => {
  expect([stepTo(4, 5, WHOLE), stepTo(800, 801, WHOLE), stepTo(8192, 8193, WHOLE), stepTo(8192, 9000, WHOLE), stepTo(8192, 8193, 8200)]).toEqual([20, 916, 8704, 9000, 8200])
})
