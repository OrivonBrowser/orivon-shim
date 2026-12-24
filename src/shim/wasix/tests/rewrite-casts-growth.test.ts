// Two things the rewriters write, run on hand-built modules: the value a stub gives for a missing result
// (call-casts.ts), and a copy between the arena and memory another thread has just grown (arena/emit.ts).

import { Worker } from 'node:worker_threads'
import { beforeAll, describe, expect, it } from 'vitest'
import { ARENA } from '../arena/layout.js'
import { BULK_PARAMS, bulkHelper } from '../arena/emit.js'
import { allowCallCasts } from '../call-casts.js'
import { BULK, joined, leb } from '../wasm-code.js'

const I32 = 0x7f
const V128 = 0x7b
const PAGE = 65_536

const name = (text: string): number[] => [...leb(text.length), ...Array.from(text, (letter) => letter.charCodeAt(0))]
const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]
const vector = (items: ReadonlyArray<readonly number[]>): number[] => [...leb(items.length), ...items.flat()]
const body = (code: readonly number[]): number[] => [...leb(code.length + 1), 0, ...code]
const built = (...parts: ReadonlyArray<readonly number[]>): Uint8Array<ArrayBuffer> => new Uint8Array(joined([[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0], ...parts]))

describe('a call through a pointer of another type', () => {
  it('gives sixteen zero bytes where a v128 was wanted and the function has no result', () => {
    // `run` calls slot 0, which holds a `() -> ()`, as `() -> v128`, and answers the first lane.
    const module = built(
      section(1, vector([[0x60, 0, 0], [0x60, 0, 1, V128], [0x60, 0, 1, I32]])),
      section(3, vector([[0], [2]])),
      section(4, vector([[0x70, 0, 1]])),
      section(7, vector([[...name('run'), 0, 1]])),
      section(9, vector([[0, 0x41, 0, 0x0b, 1, 0]])),
      section(10, vector([body([0x0b]), body([0x41, 0, 0x11, 1, 0, 0xfd, 0x1b, 0, 0x0b])]))
    )
    const rewritten = new Uint8Array(allowCallCasts(module))
    expect(WebAssembly.validate(rewritten)).toBe(true)
    const instance = new WebAssembly.Instance(new WebAssembly.Module(rewritten))
    expect((instance.exports['run'] as () => number)()).toBe(0)
  })
})

/**
 * `run(to, from, length)`: says it is here, reads a word of own memory many times over until it is set, and copies with
 * the instructions `bulkHelper` writes. No call lies between the wait and the copy, as where an engine inlines the helper,
 * so nothing there tells the thread of a growth.
 */
function copier (): Uint8Array {
  const read = [0x41, 4, 0x28, 2, 0]
  const wait = [0x41, 0, 0x41, 1, 0x36, 2, 0, 0x03, 0x40, ...new Array<number[]>(100_000).fill([...read, 0x1a]).flat(), ...read, 0x45, 0x0d, 0, 0x0b]
  const [, ...copy] = bulkHelper({ kind: 'bulk', code: BULK.COPY, segment: 0, memories: [0, 0], params: BULK_PARAMS, results: [] })
  const memories = [[...name('env'), ...name('memory'), 2, 3, 1, ...leb(1024)], [...name('env'), ...name('arena'), 2, 3, 4, ...leb((2 ** 32 - ARENA) / PAGE)]]
  return built(
    section(1, vector([[0x60, 3, I32, I32, I32, 0]])),
    section(2, vector(memories)),
    section(3, vector([[0]])),
    section(7, vector([[...name('run'), 0, 0]])),
    section(10, vector([body([...wait, ...copy.slice(0, -1), 0x0b])]))
  )
}

const THREAD = `
const { parentPort, workerData: d } = require('node:worker_threads')
const instance = new WebAssembly.Instance(d.module, { env: { memory: d.memory, arena: d.arena } })
try { instance.exports.run(d.to, d.from, 16); parentPort.postMessage('done') } catch (error) { parentPort.postMessage(String(error)) }
`

/** Runs the copy on another thread and grows own memory while that thread waits in the module. */
async function copyAcrossGrowth (module: WebAssembly.Module, to: number, from: number): Promise<{ said: unknown, memory: WebAssembly.Memory, arena: WebAssembly.Memory }> {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1024, shared: true })
  const arena = new WebAssembly.Memory({ initial: 4, maximum: (2 ** 32 - ARENA) / PAGE, shared: true })
  new Uint8Array(arena.buffer).fill(7, PAGE, PAGE + 16)
  const thread = new Worker(THREAD, { eval: true, workerData: { module, memory, arena, to, from } })
  const said = new Promise<unknown>((resolve) => { thread.once('message', resolve); thread.once('error', resolve) })
  const words = new Int32Array(memory.buffer)
  while (Atomics.load(words, 0) === 0) await new Promise((resolve) => setImmediate(resolve))
  memory.grow(4)
  if (from < ARENA) new Uint8Array(memory.buffer).fill(9, from, from + 16)
  Atomics.store(words, 1, 1)
  const answer = await said
  await thread.terminate()
  return { said: answer, memory, arena }
}

describe('a copy that names both memories', () => {
  // Several times each: a growth that lands before the thread's last look at its pending work hides the fault.
  const ATTEMPTS = 6
  let module: WebAssembly.Module
  beforeAll(() => { module = new WebAssembly.Module(copier() as Uint8Array<ArrayBuffer>) })

  it('reads own memory another thread has just grown', async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { said, arena } = await copyAcrossGrowth(module, ARENA + PAGE, 3 * PAGE)
      expect(said).toBe('done')
      expect(new Uint8Array(arena.buffer, PAGE, 16).slice()).toEqual(new Uint8Array(16).fill(9))
    }
  })

  it('writes own memory another thread has just grown', async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { said, memory } = await copyAcrossGrowth(module, 3 * PAGE, ARENA + PAGE)
      expect(said).toBe('done')
      expect(new Uint8Array(memory.buffer, 3 * PAGE, 16).slice()).toEqual(new Uint8Array(16).fill(7))
    }
  })
})
