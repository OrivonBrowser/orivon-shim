// A thread that is told of memory another one grew may use it at once (memory-bounds.ts). An engine on ARM checks each store
// against the size the thread remembers; V8's `--wasm-enforce-bounds-checks` makes it check loads and stores so on any
// processor, and this file runs with it.

import { setFlagsFromString } from 'node:v8'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { followMemoryGrowth, followOwnGrowth } from '../memory-bounds.js'
import { boundMemory, growMemory, wordAt } from '../memory-size.js'
import { readModuleInfo } from '../module-info.js'
import { joined, leb } from '../wasm-code.js'

const PAGE = 65_536
const PAGES = 3
const MOST = 4000
/** Enough that the thread is among them, and at none of the places where an engine catches up, when the memory grows. */
const LOOKS = 20_000
const TOLD = 1024

beforeAll(() => { setFlagsFromString('--wasm-enforce-bounds-checks') })
afterAll(() => { setFlagsFromString('--no-wasm-enforce-bounds-checks') })

/**
 * `use()` looks for an address at TOLD, LOOKS times and without a loop, then stores 7 there and loads it: what it answers, or -1
 * when it was told none. `grow` and `size` are the program's own `memory.grow` and `memory.size`.
 */
function program (most = MOST): Uint8Array {
  const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
  const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]
  const body = (code: readonly number[]): number[] => [...leb(code.length), ...code]
  const look = [0x41, ...leb(TOLD), 0xfe, 0x10, 2, 0, 0x22, 0, 0x0d, 0]
  const use = [1, 1, 0x7f, 0x02, 0x40, ...Array.from({ length: LOOKS }, () => look).flat(), 0x41, 0x7f, 0x0f, 0x0b, 0x20, 0, 0x41, 7, 0x36, 2, 0, 0x20, 0, 0x28, 2, 0, 0x0b]
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f]),
    section(2, [1, ...text('env'), ...text('memory'), 2, 3, ...leb(PAGES), ...leb(most)]),
    section(3, [3, 0, 1, 0]),
    section(7, [3, ...text('use'), 0, 0, ...text('grow'), 0, 1, ...text('size'), 0, 2]),
    section(10, [3, ...body(use), ...body([0, 0x20, 0, 0x40, 0, 0x0b]), ...body([0, 0x3f, 0, 0x0b])])
  ])
}

interface Exports { readonly use: () => number, readonly grow: (pages: number) => number, readonly size: () => number }

function made (bytes: Uint8Array): { memory: WebAssembly.Memory, module: WebAssembly.Module, exports: Exports, sizePage: number | undefined } {
  const { imports, sizePage } = readModuleInfo(bytes)
  const imported = imports.find((entry) => entry.kind === 'memory')
  if (imported?.kind !== 'memory') throw new Error('it imports no memory')
  const memory = new WebAssembly.Memory({ initial: imported.limits.minimum, maximum: MOST, shared: true })
  const module = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>)
  return { memory, module, sizePage, exports: new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports }
}

const THREAD = `const { workerData: { memory, module }, parentPort } = require('node:worker_threads')
const { use } = new WebAssembly.Instance(module, { env: { memory } }).exports
const told = new Int32Array(memory.buffer, ${TOLD}, 1)
parentPort.on('message', () => {
  for (;;) {
    try { const got = use(); if (got !== -1) { Atomics.store(told, 0, 0); return parentPort.postMessage(got) } } catch (error) { Atomics.store(told, 0, 0); return parentPort.postMessage(error.message) }
  }
})
parentPort.postMessage('ready')`

/** What a thread answers that is told of new memory `rounds` times, while it looks. */
async function told (bytes: Uint8Array, rounds: number, grow: (at: ReturnType<typeof made>) => number): Promise<Set<unknown>> {
  const at = made(bytes)
  const worker = new Worker(THREAD, { eval: true, workerData: { memory: at.memory, module: at.module } })
  const answers = new Set<unknown>()
  worker.on('error', (error) => { answers.add(error) })
  const next = async (): Promise<unknown> => await new Promise((resolve) => { worker.once('message', resolve) })
  try {
    await next()
    for (let round = 0; round < rounds; round++) {
      const answered = next()
      worker.postMessage('look')
      await new Promise((resolve) => setTimeout(resolve, 1))
      const page = grow(at)
      Atomics.store(new Int32Array(at.memory.buffer, TOLD, 1), 0, page * PAGE + PAGE)
      answers.add(await answered)
    }
  } finally { await worker.terminate() }
  return answers
}

describe('memory another thread grew', () => {
  it('traps where nothing is done about it, so that the next test says something', async () => {
    expect(await told(program(), 40, ({ exports }) => exports.grow(2))).toContain('memory access out of bounds')
  })

  it('can be read and written as soon as its address is known, whether the program or the host grew it', async () => {
    const bytes = followOwnGrowth(program())
    expect(await told(bytes, 150, ({ exports }) => exports.grow(2))).toEqual(new Set([7]))
    expect(await told(bytes, 150, ({ memory, sizePage }) => growMemory(memory, 2, sizePage))).toEqual(new Set([7]))
  })

  it('is known to a module of code the program made', async () => {
    const page = readModuleInfo(followOwnGrowth(program())).sizePage as number
    const { memory } = made(followOwnGrowth(program()))
    const module = new WebAssembly.Module(followMemoryGrowth(program(), page) as Uint8Array<ArrayBuffer>)
    const { grow } = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports
    const before = grow(5)
    expect(new Int32Array(memory.buffer, wordAt(page), 1)[0]).toBe(before + 5)
  })
})

describe('the page that holds the size', () => {
  it('is not told to the program, which grows its memory as before', () => {
    const { exports, sizePage } = made(followOwnGrowth(program()))
    expect([sizePage, exports.size()]).toEqual([PAGES, PAGES])
    expect(exports.grow(0)).toBe(PAGES + 1)
    expect(exports.grow(2)).toBe(PAGES + 1)
    expect([exports.size(), exports.grow(MOST), exports.size()]).toEqual([PAGES + 3, -1, PAGES + 3])
  })

  it('is not in a library that is rewritten ahead: it lies where its program has it, and that one is not known yet', () => {
    const from = program()
    const dylink = [8, ...new TextEncoder().encode('dylink.0'), 1, 4, 0, 0, 0, 0]
    const library = joined([from.subarray(0, 8), [0, ...leb(dylink.length), ...dylink], from.subarray(8)])
    const ahead = followOwnGrowth(library)
    expect(ahead).not.toEqual(library)
    expect(readModuleInfo(ahead).sizePage).toBeUndefined()
    // Its program's page is this one, which it is told of when it is loaded.
    const memory = new WebAssembly.Memory({ initial: 200, maximum: MOST, shared: true })
    const module = new WebAssembly.Module(followMemoryGrowth(ahead, 199) as Uint8Array<ArrayBuffer>)
    const { grow } = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports
    expect(grow(5)).toBe(200)
    const written = new Int32Array(memory.buffer).reduce<number[][]>((all, value, at) => value === 0 ? all : [...all, [at * 4, value]], [])
    expect(written).toEqual([[wordAt(199), 205]])
  })

  it('is left out of a memory that has no room for it, and of a program that shares nothing', () => {
    expect(readModuleInfo(followOwnGrowth(program(PAGES))).sizePage).toBeUndefined()
    const alone = program().slice()
    // Its atomic loads made plain ones: nothing it reads is another thread's.
    for (let at = 0; at < alone.length - 1; at++) if (alone[at] === 0xfe && alone[at + 1] === 0x10) alone.set([0x28, 2, 0, 0x01], at)
    expect(WebAssembly.validate(alone)).toBe(true)
    expect(readModuleInfo(followOwnGrowth(alone)).sizePage).toBeUndefined()
  })
})

it('grows no further than the host allows now, and answers -1 as at the end of its own most', () => {
  const { exports, memory, sizePage } = made(followOwnGrowth(program()))
  const before = memory.grow(0)
  expect(boundMemory(memory, sizePage, before + 10)).toBe(true)
  expect([exports.grow(11), exports.grow(4), exports.grow(7), exports.grow(6), exports.grow(1), exports.grow(0)]).toEqual([-1, before, -1, before + 4, -1, before + 10])
  boundMemory(memory, sizePage, before + 11)
  expect([exports.grow(1), memory.grow(0)]).toEqual([before + 10, before + 11])
  expect(boundMemory(memory, undefined, 5)).toBe(false)
})
