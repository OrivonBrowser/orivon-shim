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
import { type Exports, made, MOST, PAGES, program, TOLD, withGrow } from './support/growing-program.js'

const PAGE = 65_536

beforeAll(() => { setFlagsFromString('--wasm-enforce-bounds-checks') })
afterAll(() => { setFlagsFromString('--no-wasm-enforce-bounds-checks') })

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

  it('is known to a thread that asks for the size by growing by nothing', async () => {
    // Loads the last word of the memory it is told of.
    const bytes = followOwnGrowth(withGrow(65_536, [0, 0x20, 0, 0x40, 0, 0x41, 0x80, 0x80, 4, 0x6c, 0x41, 4, 0x6b, 0x28, 2, 0, 0x0b]))
    const at = made(bytes, 65_536)
    const ended = new Int32Array(new SharedArrayBuffer(4))
    const worker = new Worker(`const { workerData: { memory, module, ended }, parentPort } = require('node:worker_threads')
const { grow } = new WebAssembly.Instance(module, { env: { memory } }).exports
parentPort.postMessage('ready')
let said = 'nothing'
try { while (Atomics.load(ended, 0) === 0) grow(0) } catch (error) { said = error.message }
parentPort.postMessage(said)`, { eval: true, workerData: { memory: at.memory, module: at.module, ended } })
    const next = async (): Promise<unknown> => await new Promise((resolve, reject) => { worker.once('message', resolve).once('error', reject) })
    await next()
    const said = next()
    for (let pages = 0; pages < 20_000; pages++) growMemory(at.memory, 1, at.sizePage)
    Atomics.store(ended, 0, 1)
    expect(await said).toBe('nothing')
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
