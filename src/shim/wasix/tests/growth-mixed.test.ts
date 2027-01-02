// A memory is grown ahead only while all that grows it goes by the word of its size (memory-size.ts). What does not: a program published as an
// older host rewrote it and compiled as it came, and code this host cannot read. Nothing is lost then, and no page is given twice.

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { copyMemory } from '../kernel/calls/fork.js'
import { ARENA_IMPORT, ARENA_PAGES } from '../arena/layout.js'
import { compileRunnable, runnable } from '../kernel/programs/prepare.js'
import { isRunnable, marked } from '../kernel/programs/runnable.js'
import type { Call, Program } from '../kernel/types.js'
import { followIn, followMemoryGrowth, followOwnGrowth, growAhead } from '../memory-bounds.js'
import { boundMemory, growMemory, pagesHeld, stepsNoMore, TURN_WORD, wordAt } from '../memory-size.js'
import { readModuleInfo } from '../module-info.js'
import { type Exports, made, MOST, OLD, PAGES, program, rewrittenBefore, withGrow } from './support/growing-program.js'

const WHOLE = 65_536
type Made = ReturnType<typeof made>
const sizeOf = (memory: WebAssembly.Memory): number => memory.grow(0)
const WAYS = Object.keys(OLD) as Array<keyof typeof OLD>

/** Code loaded into a program's memory, as the linker and `code_install` compile it. */
function loaded ({ memory, sizePage }: Made, bytes: Uint8Array): Exports {
  const module = new WebAssembly.Module(followIn(memory, bytes, sizePage) as Uint8Array<ArrayBuffer>)
  return new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports
}

/** Takes pages in every way given, in turn, and answers all it got. */
function pagesOfAll (ways: ReadonlyArray<(pages: number) => number>, rounds: number): number[] {
  const got: number[] = []
  for (let round = 0; round < rounds; round++) {
    ways.forEach((way, index) => {
      const pages = (round + index) % 3 + 1
      const start = way(pages)
      expect(start).toBeGreaterThan(0)
      for (let page = start; page < start + pages; page++) got.push(page)
    })
  }
  return got
}

/** Threads of the program that grow its memory at once, and what each got. */
async function threadsGrow ({ memory }: Made, modules: readonly WebAssembly.Module[], times: number, each: () => void = () => {}): Promise<number[]> {
  const ready = new Int32Array(new SharedArrayBuffer(4))
  const all = modules.map(async (module) => await new Promise<number[]>((resolve, reject) => {
    const worker = new Worker(`const { workerData: { memory, module, times, ready }, parentPort } = require('node:worker_threads')
const { grow } = new WebAssembly.Instance(module, { env: { memory } }).exports
Atomics.add(ready, 0, 1)
while (Atomics.load(ready, 0) !== -1) continue
parentPort.postMessage(Array.from({ length: times }, () => grow(1)))`, { eval: true, workerData: { memory, module, times, ready } })
    worker.once('message', resolve).once('error', reject)
  }))
  while (Atomics.load(ready, 0) < modules.length) await new Promise((resolve) => setTimeout(resolve, 1))
  Atomics.store(ready, 0, -1)
  each()
  return (await Promise.all(all)).flat()
}

const allDifferent = (pages: readonly number[]): void => { expect(new Set(pages).size).toBe(pages.length) }

describe.each(WAYS)('a program compiled as an older host rewrote it, %s', (how) => {
  const old = (): Made => made(rewrittenBefore(how))

  it('keeps all that lies between its own growths and the host\'s', () => {
    const at = old()
    const got = pagesOfAll([at.exports.grow, (pages) => growMemory(at.memory, pages, at.sizePage)], 300)
    allDifferent(got)
    // Nothing is ahead and nothing is lost: what it has is what was asked for.
    expect([at.exports.size(), sizeOf(at.memory), pagesHeld(at.memory, at.sizePage)]).toEqual(Array.from({ length: 3 }, () => PAGES + 1 + got.length))
  })

  it('gets no page a library of this host\'s rewriting gets, nor twice what threads and the host ask for at once', async () => {
    const at = old()
    const library = new WebAssembly.Module(followIn(at.memory, program(MOST, 1), at.sizePage) as Uint8Array<ArrayBuffer>)
    const host: number[] = []
    const got = await threadsGrow(at, [at.module, at.module, library, library], 700, () => { for (let n = 0; n < 700; n++) host.push(growMemory(at.memory, 1, at.sizePage)) })
    allDifferent([...got, ...host])
    expect(at.exports.size()).toBe(PAGES + 1 + got.length + host.length)
  })
})

it('a program of this host loads a library an older one rewrote, and both go by steps', async () => {
  // A library was never given the word's page: its two instructions are still the engine's, as `followMemoryGrowth` leaves them.
  const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
  const bytes = followMemoryGrowth(program(WHOLE, 1))
  const library = loaded(at, bytes)
  const got = pagesOfAll([at.exports.grow, library.grow, (pages) => growMemory(at.memory, pages, at.sizePage)], 300)
  allDifferent(got)
  expect([library.size(), at.exports.size()]).toEqual([PAGES + 1 + got.length, PAGES + 1 + got.length])
  const module = new WebAssembly.Module(followIn(at.memory, bytes, at.sizePage) as Uint8Array<ArrayBuffer>)
  allDifferent([...got, ...await threadsGrow(at, [at.module, module, at.module, module], 1500)])
  expect(sizeOf(at.memory)).toBeGreaterThan(at.exports.size())
})

describe('code that no rewriter reads', () => {
  // `ref.i31` before it, which engines read.
  const library = withGrow(WHOLE, [0, 0x41, 0, 0xfb, 0x1c, 0x1a, 0x20, 0, 0x40, 0, 0x0b])

  it('keeps its own growth, and the memory it is loaded into is grown ahead no more', () => {
    const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
    at.exports.grow(300)
    const before = sizeOf(at.memory)
    const other = loaded(at, library)
    const got = pagesOfAll([at.exports.grow, other.grow, (pages) => growMemory(at.memory, pages, at.sizePage), other.grow], 300)
    allDifferent(got)
    expect(Math.min(...got)).toBeGreaterThanOrEqual(before)
    // What the page that holds the word, its first pages and the 300 are, one that was given up, and all it got since.
    expect([sizeOf(at.memory), pagesHeld(at.memory, at.sizePage), other.size(), at.exports.size()]).toEqual(Array.from({ length: 4 }, () => before + 1 + got.length))
  })

  it('gets no page a thread gets that was growing as it came', async () => {
    for (let round = 0; round < 10; round++) {
      const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
      const own: number[] = []
      const got = await threadsGrow(at, [at.module, at.module, at.module], 2000, () => {
        for (const until = performance.now() + 1; performance.now() < until;) continue
        const other = loaded(at, library)
        for (let n = 0; n < 500; n++) own.push(other.grow(1))
      })
      allDifferent([...got, ...own])
    }
  }, 240_000)

  it('in a memory that has all it may have takes nothing', () => {
    const at = made(followOwnGrowth(program(MOST, 1)))
    at.exports.grow(MOST - PAGES - 1)
    expect([loaded(at, library).grow(1), at.exports.grow(1), at.exports.size()]).toEqual([-1, -1, MOST])
  })
})

it('a fork of a program that is grown ahead no more is none either, and waits for no thread of the first', () => {
  const at = made(followOwnGrowth(program(MOST, 1)))
  const info = readModuleInfo(followOwnGrowth(program(MOST, 1)))
  const fork = (): WebAssembly.Memory => copyMemory({ kernel: { options: { wasm: WebAssembly } } } as unknown as Call, { info } as unknown as Program, at.memory)
  const growIn = (memory: WebAssembly.Memory): number => (new WebAssembly.Instance(at.module, { env: { memory } }).exports as unknown as Exports).grow(1)
  Atomics.store(new Int32Array(at.memory.buffer, wordAt(PAGES) + TURN_WORD, 1), 0, 1)
  const first = fork()
  const began = performance.now()
  growIn(first)
  expect(performance.now() - began).toBeLessThan(90)
  expect(sizeOf(first)).toBeGreaterThan(PAGES + 2)
  stepsNoMore(at.memory, at.sizePage)
  const second = fork()
  const before = sizeOf(second)
  expect([growIn(second), sizeOf(second)]).toEqual([before, before + 1])
})

it('a thread that ended as it grew the memory holds the others up once', () => {
  const at = made(followOwnGrowth(program(MOST, 1)))
  for (const grow of [at.exports.grow, (pages: number) => growMemory(at.memory, pages, at.sizePage)]) {
    Atomics.store(new Int32Array(at.memory.buffer, wordAt(PAGES) + TURN_WORD, 1), 0, 1)
    const before = pagesHeld(at.memory, at.sizePage)
    expect(grow(600)).toBe(before)
    const began = performance.now()
    expect(grow(600)).toBe(before + 600)
    expect(performance.now() - began).toBeLessThan(90)
  }
})

describe('the two functions an older host gave a program', () => {
  it('are made anew in bytes that are marked, which then say so', () => {
    for (const how of WAYS) {
      const old = marked(rewrittenBefore(how))
      expect(readModuleInfo(old)).toMatchObject({ sizePage: PAGES, goesBySize: false })
      const ready = runnable(old)
      expect(ready).toEqual(growAhead(old))
      expect(isRunnable(ready)).toBe(true)
      expect(readModuleInfo(ready)).toMatchObject({ sizePage: PAGES, goesBySize: true })
      expect(runnable(ready)).toBe(ready)
    }
  })

  it('stay, with the memory grown by what is asked, where one of them is in no form this host knows', () => {
    // Its `memory.size` compares the other way round.
    const bytes = rewrittenBefore('one with a bound')
    const text = Buffer.from(bytes)
    const at = text.indexOf(Buffer.from([0x20, 0, 0x41, PAGES + 1, 0x46, 0x1b, 0x0b]))
    expect(at).toBeGreaterThan(0)
    text.set([0x41, PAGES + 1, 0x20, 0, 0x46, 0x1b, 0x0b], at)
    const odd = new Uint8Array(text)
    expect(growAhead(odd)).toBe(odd)
    const own = made(odd)
    allDifferent(pagesOfAll([own.exports.grow, (pages) => growMemory(own.memory, pages, own.sizePage)], 200))
    expect(sizeOf(own.memory)).toBe(own.exports.size())
  })
})

it('a number written longer than it needs names the same memory', () => {
  const own = made(followOwnGrowth(withGrow(MOST, [0, 0x20, 0, 0x40, 0x80, 0x80, 0, 0x0b])))
  allDifferent(pagesOfAll([own.exports.grow, (pages) => growMemory(own.memory, pages, own.sizePage)], 200))
  expect(own.exports.size()).toBeLessThan(sizeOf(own.memory))
})

describe('the host', () => {
  it('takes no more than a memory can have, and has the word say no more than the engine has', () => {
    const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
    expect(growMemory(at.memory, WHOLE - PAGES - 1, at.sizePage)).toBe(PAGES + 1)
    for (const pages of [1, 16, WHOLE]) expect(() => growMemory(at.memory, pages, at.sizePage)).toThrow(RangeError)
    expect([pagesHeld(at.memory, at.sizePage), new Int32Array(at.memory.buffer, wordAt(PAGES), 1)[0], at.exports.size(), at.exports.grow(1)]).toEqual([WHOLE, WHOLE, WHOLE, -1])
  })

  it('steps no further than it allows the program, and past that only as far as it must', () => {
    const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
    boundMemory(at.memory, at.sizePage, 4200)
    growMemory(at.memory, 4000, at.sizePage)
    expect([growMemory(at.memory, 1, at.sizePage), sizeOf(at.memory)]).toEqual([PAGES + 4001, 4200])
    growMemory(at.memory, 200, at.sizePage)
    expect([pagesHeld(at.memory, at.sizePage), sizeOf(at.memory)]).toEqual([PAGES + 4202, PAGES + 4202])
  })

  it('and threads at once step no further than it allows', async () => {
    for (let round = 0; round < 10; round++) {
      const at = made(followOwnGrowth(program(WHOLE, 1)), WHOLE)
      boundMemory(at.memory, at.sizePage, 3000)
      const got = (await threadsGrow(at, [at.module, at.module, at.module, at.module], 1000)).filter((start) => start !== -1)
      allDifferent(got)
      expect([got.length, sizeOf(at.memory)]).toEqual([3000 - PAGES - 1, 3000])
    }
  }, 60_000)
})

describe('a published program rewritten once more, for the memory it is to share', () => {
  it.each([['this host\'s', (): Uint8Array => runnable(program(MOST, 1))], ['an older one\'s', (): Uint8Array => marked(rewrittenBefore('one with a bound'))]])('goes on in its memory as it was, %s', async (_, published) => {
    const first = made(published())
    const before = first.exports.grow(40)
    // What is behind the word's page is the program's data by now.
    new Uint8Array(first.memory.buffer, wordAt(PAGES + 1), 64).fill(0xff)
    const { module, info } = await compileRunnable(published(), WebAssembly, true)
    expect(info.sizePage).toBe(PAGES)
    const arena = new WebAssembly.Memory({ initial: 0, maximum: ARENA_PAGES, shared: true })
    const again = new WebAssembly.Instance(module, { env: { memory: first.memory, [ARENA_IMPORT.name]: arena } }).exports as unknown as Exports
    expect([again.size(), again.grow(3)]).toEqual([before + 40, before + 40])
    const began = performance.now()
    const got = pagesOfAll([again.grow, (pages) => growMemory(first.memory, pages, info.sizePage)], 200)
    allDifferent(got)
    expect(performance.now() - began).toBeLessThan(1000)
    expect(again.size()).toBe(before + 43 + got.length)
    expect(new Uint8Array(first.memory.buffer, wordAt(PAGES + 1), 64).every((byte) => byte === 0xff)).toBe(true)
  })
})
