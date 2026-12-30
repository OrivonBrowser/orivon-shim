// What a thread is spared as it starts: what the program's table holds is told from the module's bytes, what is sent to its
// Worker is small and says the same, and Workers are ready for a program that has many threads.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { jspiWebAssembly as wasm } from '../../wasi/tests/support/jspi.js'
import { GuestMemory } from '../../wasi/memory.js'
import { placedFunctions } from '../casts-table.js'
import { Flag, createChannel, KernelChannel } from '../channel.js'
import { runGuest } from '../guest/enter.js'
import { signaturesOf } from '../guest/local/functions.js'
import { isScalar, makeProbe, type Signature, signatureKey } from '../guest/trampoline.js'
import type { Guest } from '../guest/types.js'
import { LIMITS } from '../kernel/limits.js'
import { compileRunnable } from '../kernel/programs/prepare.js'
import { WorkerPool } from '../kernel/workers.js'
import type { FromGuest, GuestWorker, RunMessage } from '../messages.js'
import { infoForThread, infoOfThread, type ModuleInfo, readModuleInfo } from '../module-info.js'
import { fixture } from './support/fixture.js'
import { enableEngineFeatures } from './support/run-program.js'

// This file's own: it compiles programs and runs none.
beforeAll(enableEngineFeatures)

/** An instance of a program that is never run, with nothing behind its imports. */
async function placed (name: Parameters<typeof fixture>[0]): Promise<{ info: ModuleInfo, table: WebAssembly.Table, memory: WebAssembly.Memory }> {
  const { module, info } = await compileRunnable(fixture(name), wasm, false, true)
  const limits = info.imports.flatMap((entry) => entry.kind === 'memory' ? [entry.limits] : [])[0]
  const memory = new wasm.Memory({ initial: limits?.minimum ?? 1, maximum: limits?.maximum ?? 65536, shared: true })
  const imports: Record<string, Record<string, unknown>> = {}
  for (const entry of info.imports) (imports[entry.module] ??= {})[entry.name] = entry.kind === 'memory' ? memory : () => 0
  const { exports } = new wasm.Instance(module, imports as WebAssembly.Imports)
  return { info, table: exports.__indirect_function_table as WebAssembly.Table, memory }
}

const section = (id: number, body: number[]): number[] => [id, body.length, ...body]
const module = (...sections: number[][]): Uint8Array => Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, ...sections.flat()])
/** Two types, three functions (of types 0, 1, 1), and `elements` as the segments. */
const withElements = (...elements: number[]): Uint8Array => module(section(1, [2, 0x60, 0, 0, 0x60, 1, 0x7f, 0]), section(3, [3, 0, 1, 1]), section(9, elements))
const read = (bytes: Uint8Array): number[] | undefined => {
  const found = placedFunctions(bytes, readModuleInfo(bytes))
  return found === undefined ? undefined : [...found]
}

describe('what a program\'s table holds as it starts', () => {
  it('is, for every slot, the function and the type the engine has there', async () => {
    const { info, table, memory } = await placed('thread-side')
    const scalars = info.types.filter(isScalar) as Signature[]
    const probe = makeProbe({ wasm, memory, table }, scalars)
    expect(info.table?.length).toBeGreaterThan(20)
    let known = 0
    for (let slot = 0; slot < table.length; slot++) {
      const fn = table.get(slot) as Function | null
      const index = info.table?.[slot * 2] ?? -1
      expect(index === -1, `slot ${slot}`).toBe(fn === null)
      if (fn === null) continue
      expect(fn.name).toBe(String(index))
      const type = info.types[info.table?.[slot * 2 + 1] as number]
      if (type === undefined || !isScalar(type)) continue
      expect(signatureKey(type)).toBe(signatureKey(scalars[probe(slot)] as Signature))
      known++
    }
    expect(known).toBeGreaterThan(10)
  })

  it('is read from segments of indices and of expressions, with what lies between left empty', () => {
    // At 1: functions 2 and 0; at 4, as expressions: function 1 and an empty reference.
    expect(read(withElements(2, 0, 0x41, 1, 0x0b, 2, 2, 0, 4, 0x41, 4, 0x0b, 2, 0xd2, 1, 0x0b, 0xd0, 0x70, 0x0b)))
      .toEqual([-1, -1, 2, 1, 0, 0, -1, -1, 1, 1, -1, -1])
  })

  it.each([
    ['at a place that is worked out', [1, 0, 0x23, 0, 0x0b, 1, 0]],
    ['placed below 0', [1, 0, 0x41, 0x7f, 0x0b, 1, 0]],
    ['that waits for the program to place it', [1, 1, 0, 1, 0]],
    ['cut off', [1, 0, 0x41]]
  ])('is not told where a segment is one %s', (_, elements) => {
    expect(read(withElements(...elements))).toBeUndefined()
  })
})

describe('the type of a function in the table', () => {
  function guestOf (info: ModuleInfo, table: WebAssembly.Table, memory: WebAssembly.Memory): { guest: Guest, compiled: () => number } {
    let compiled = 0
    const view = new GuestMemory()
    view.bind(memory)
    const counting = { ...wasm, Module: class { constructor (bytes: BufferSource) { compiled++; return new wasm.Module(bytes) } }, Instance: wasm.Instance }
    const guest = { wasm: counting, level: () => {}, memory: view, table, run: { memory, libraries: [], info }, instance: { exports: {} } } as unknown as Guest
    return { guest, compiled: () => compiled }
  }

  it('is found without compiling anything, from what a thread is sent', async () => {
    const { info, table, memory } = await placed('thread-side')
    const { guest, compiled } = guestOf(infoOfThread(structuredClone(infoForThread(info))), table, memory)
    for (let slot = 0; slot < table.length; slot++) {
      const type = info.types[info.table?.[slot * 2 + 1] as number]
      const found = signaturesOf(guest).of(slot)
      if (type !== undefined && isScalar(type)) expect(found.state === 'found' && signatureKey(found.type)).toBe(signatureKey(type))
    }
    expect(compiled()).toBe(0)
  })

  it('is that of what the slot holds now, once another function was put there', async () => {
    const { info, table, memory } = await placed('thread-side')
    const { guest } = guestOf(info, table, memory)
    const slots = Array.from({ length: table.length }, (_, slot) => slot).filter((slot) => table.get(slot) !== null)
    const typeAt = (slot: number): string => signatureKey(info.types[info.table?.[slot * 2 + 1] as number] as Signature)
    const first = slots[0] as number
    const other = slots.find((slot) => typeAt(slot) !== typeAt(first)) as number
    table.set(first, table.get(other))
    const found = signaturesOf(guest).of(first)
    expect(found.state === 'found' && signatureKey(found.type)).toBe(typeAt(other))
  })
})

describe('what a thread is sent of its program', () => {
  it('says the same of its types, and leaves out what no thread of a program without libraries asks', () => {
    const info = readModuleInfo(fixture('thread-side'))
    const sent = structuredClone(infoForThread(info))
    const got = infoOfThread(sent)
    expect(got.types).toEqual(info.types)
    expect(got.typeAt?.(3)).toEqual(info.types[3])
    expect(got.typeAt?.(info.types.length)).toBeUndefined()
    expect(got.typeAt?.(-1)).toBeUndefined()
    expect(got.imports).toEqual(info.imports)
    expect(got.globals).toEqual(info.globals)
    expect(got.exports).toEqual(info.exports.filter((entry) => entry.kind === 'global'))
    expect(sent.functions).toEqual([])
  })

  it('is all of it for one that loads libraries, its names as bytes the threads share', () => {
    const info = { ...readModuleInfo(fixture('thread-side')), dynamic: {} } as unknown as ModuleInfo
    const sent = infoForThread(info)
    expect(infoForThread(info)).toBe(sent)
    expect(sent.listed).toBeInstanceOf(SharedArrayBuffer)
    expect([sent.exports, sent.functions]).toEqual([[], []])
    const got = infoOfThread(structuredClone(sent))
    expect(got.exports).toEqual(info.exports)
    expect(got.functions).toEqual(info.functions)
    expect(got.types).toEqual(info.types)
    expect(got.imports).toEqual(info.imports)
  })
})

describe('the Workers that wait for a thread', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function pool (): { pool: WorkerPool, take: (beside?: boolean) => GuestWorker, all: GuestWorker[], alive: () => number } {
    const all: GuestWorker[] = []
    let gone = 0
    const made = new WorkerPool(() => {
      const worker = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => { gone++ } }
      all.push(worker)
      return worker
    })
    return { pool: made, take: (beside = true) => made.take(() => {}, () => {}, beside), all, alive: () => all.length - gone }
  }

  it('are one for a program with a few threads, and a few for one with many', () => {
    const few = pool()
    for (let n = 0; n < 3; n++) { few.take(); vi.advanceTimersByTime(100) }
    expect(few.all.length).toBe(4)
    const many = pool()
    for (let n = 0; n < 40; n++) many.take()
    vi.advanceTimersByTime(100)
    expect(many.all.length).toBe(40 + LIMITS.workersAhead)
    many.pool.close()
    expect(many.alive()).toBe(0)
  })

  it('are taken in the order they were made, so that the first has loaded its script', () => {
    const { take, all } = pool()
    for (let n = 0; n < 16; n++) take()
    vi.advanceTimersByTime(100)
    const waiting = all.slice(16)
    expect(waiting.map(() => take())).toEqual(waiting)
  })

  it('are used again when that many threads come back, and go after a while when they do not', () => {
    const { pool: held, take, all, alive } = pool()
    const round = (): void => {
      const workers = Array.from({ length: 50 }, () => take())
      vi.advanceTimersByTime(100)
      for (const worker of workers) held.give(worker)
    }
    round()
    const made = all.length
    round()
    expect(all.length).toBe(made)
    // Halved each 5 s down to the few that a program that still starts threads now and then finds, and one once it is at rest.
    vi.advanceTimersByTime(21_000)
    expect(alive()).toBe(LIMITS.idleWorkers)
    vi.advanceTimersByTime(60_000)
    expect(alive()).toBe(1)
  })

  it('stay the few for as long as a thread starts now and then', () => {
    const { pool: held, take, alive } = pool()
    const workers = Array.from({ length: 50 }, () => take())
    for (const worker of workers) held.give(worker)
    for (let seconds = 0; seconds < 120; seconds += 15) {
      const worker = take()
      vi.advanceTimersByTime(15_000)
      held.give(worker)
    }
    expect(alive()).toBe(LIMITS.idleWorkers)
  })

  it('are no more than before for many programs of one thread, whose memory each would hold', () => {
    const { pool: held, take, alive } = pool()
    const workers = Array.from({ length: 50 }, () => take(false))
    for (const worker of workers) held.give(worker)
    expect(alive()).toBe(LIMITS.idleWorkers)
  })
})

it('makes no instance where its program was over before it began, and says so', async () => {
  const { module, info } = await compileRunnable(fixture('thread-side'), wasm, false, true)
  const limits = info.imports.flatMap((entry) => entry.kind === 'memory' ? [entry.limits] : [])[0]
  const memory = new wasm.Memory({ initial: limits?.minimum ?? 1, maximum: limits?.maximum ?? 65536, shared: true })
  const channel = createChannel()
  const kernel = new KernelChannel(channel)
  kernel.raiseFlag(Flag.END)
  const words = (count: number): SharedArrayBuffer => new SharedArrayBuffer(count * 8)
  const message: RunMessage = {
    type: 'run', module, info: infoForThread(info), memory, channel, pid: 1, tid: 2, entry: { kind: 'main' }, libraries: [], record: [], clockOffsets: words(4), cpuTimes: words(4096), cpuSlot: 0
  }
  const said: FromGuest[] = []
  const made: WebAssembly.Module[] = []
  const Instance = function (of: WebAssembly.Module, imports: WebAssembly.Imports): WebAssembly.Instance { made.push(of); return new wasm.Instance(of, imports) }
  await runGuest(message, (one) => { said.push(one) }, { ...wasm, Module: wasm.Module, Memory: wasm.Memory, Instance } as unknown as typeof WebAssembly)
  expect(said).toEqual([{ type: 'idle', unused: true }])
  expect(made).not.toContain(module)
  expect(kernel.bell).toBe(0)
})
