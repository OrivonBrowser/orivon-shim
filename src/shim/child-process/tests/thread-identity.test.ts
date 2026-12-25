// What a worker_threads thread reads about itself, each case measured in Node 24.11.1: its `name`, the limits it was given
// over Node's defaults, what `workerData` is when none was sent, and the environment data it starts with. The in-process
// harness runs every thread in the test's own realm, so a module that starts a thread or reads the environment data first
// becomes that thread's realm (`inThreadRealm`), as the thread's own global scope is in a real Worker.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { environmentDataOf } from '../../worker/environment-data.js'
import { mapDeep } from '../../worker/deep-ports.js'
import { wrapPort } from '../../worker/node-port.js'
import { Worker } from '../thread.js'
import { InProcessWorker, threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-identity.test'
const DEFAULTS = { maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 }
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

const symbols = (scope: ForkScope): Record<symbol, unknown> => scope as unknown as Record<symbol, unknown>
const globalsOf = (scope: ForkScope): WorkerThreadsGlobals => symbols(scope)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
/** What the thread's own `getEnvironmentData(key)` reads: the map the runtime seeded on its scope. */
const dataOf = (scope: ForkScope): Map<unknown, unknown> => symbols(scope)[ENVIRONMENT_DATA_SYMBOL] as Map<unknown, unknown>

/** Makes this realm the thread whose scope this is for the call that starts a thread or reads the data there. */
function inThreadRealm<T> (scope: ForkScope, run: () => T): T {
  const own = globalThis as unknown as Record<symbol, unknown>
  const kept = [THREAD_HUB_SYMBOL, FORK_LIVENESS_SYMBOL, ENVIRONMENT_DATA_SYMBOL].map((symbol) => [symbol, own[symbol]] as const)
  for (const [symbol] of kept) own[symbol] = symbols(scope)[symbol]
  vi.stubGlobal('orivon', scope.orivon)
  try {
    return run()
  } finally {
    for (const [symbol, value] of kept) own[symbol] = value
  }
}

/** Runs a thread to the point its module has run, and hands back what its globals and data held. */
async function started (path: string, options: ConstructorParameters<typeof Worker>[1] = {}): Promise<{ worker: Worker, globals: WorkerThreadsGlobals, data: Map<unknown, unknown> }> {
  let seen: { globals: WorkerThreadsGlobals, data: Map<unknown, unknown> } | undefined
  threadModules.set(`${ORIGIN}${path}`, (scope) => {
    seen = { globals: globalsOf(scope), data: new Map(dataOf(scope)) }
    globalsOf(scope).parentPort.on('message', () => {})
  })
  const worker = new Worker(path, options)
  await vi.waitFor(() => { expect(seen).toBeDefined() })
  return { worker, ...(seen as NonNullable<typeof seen>) }
}

describe('the name a thread reads', () => {
  it('is WorkerThread when none was given, the name option trimmed when one was, and WorkerThread again for an empty one', async () => {
    const names: string[] = []
    for (const options of [{}, { name: 'abc' }, { name: '  padded  ' }, { name: '' }]) {
      const { worker, globals } = await started(`/name-${names.length}.js`, options)
      names.push(globals.name)
      await worker.terminate()
    }
    expect(names).toEqual(['WorkerThread', 'abc', 'padded', 'WorkerThread'])
  })
})

describe('the resource limits a thread reads', () => {
  it('are Node\'s defaults where none were given, and the given ones over them where some were, as Node measured them', async () => {
    const cases: Array<[unknown, unknown]> = [
      [undefined, DEFAULTS],
      [{ maxOldGenerationSizeMb: 64 }, { ...DEFAULTS, maxOldGenerationSizeMb: 64 }],
      [{ maxOldGenerationSizeMb: 8, stackSizeMb: 2, codeRangeSizeMb: 5, maxYoungGenerationSizeMb: 7 }, { maxYoungGenerationSizeMb: 7, maxOldGenerationSizeMb: 8, codeRangeSizeMb: 5, stackSizeMb: 2 }]
    ]
    for (const [index, [given, expected]] of cases.entries()) {
      const { worker, globals } = await started(`/limits-${index}.js`, given === undefined ? {} : { resourceLimits: given as Record<string, unknown> })
      expect(globals.resourceLimits).toEqual(expected)
      expect(worker.resourceLimits).toEqual(expected)
      await worker.terminate()
    }
  })

  it('are a copy of the thread\'s own: what the thread does to them never reaches the Worker', async () => {
    const { worker, globals } = await started('/copy.js', { resourceLimits: { maxOldGenerationSizeMb: 64 } })
    expect(globals.resourceLimits).not.toBe(worker.resourceLimits)
    await worker.terminate()
  })

  it('are never inherited: a thread started by a thread reads the defaults whatever its creator was given', async () => {
    let inner: WorkerThreadsGlobals | undefined
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => { inner = globalsOf(scope) })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      inThreadRealm(scope, () => new Worker('/inner.js')).on('error', () => {})
      globalsOf(scope).parentPort.on('message', () => {})
    })
    const outer = new Worker('/outer.js', { resourceLimits: { maxOldGenerationSizeMb: 64 } })
    await vi.waitFor(() => { expect(inner).toBeDefined() })
    expect(inner?.resourceLimits).toEqual(DEFAULTS)
    await outer.terminate()
  })
})

describe('workerData', () => {
  it('reads as undefined in a thread given none, null where null was sent, and what was sent otherwise', async () => {
    const read: unknown[] = []
    for (const options of [{}, { workerData: undefined }, { workerData: null }, { workerData: 0 }, { workerData: { a: [1] } }]) {
      const { worker, globals } = await started(`/data-${read.length}.js`, options)
      read.push(globals.workerData)
      await worker.terminate()
    }
    expect(read).toEqual([undefined, undefined, null, 0, { a: [1] }])
  })
})

describe('the environment data a thread starts with', () => {
  it('is a copy of what its creator had set when it started it: set before reaches it, set after never does', async () => {
    environmentDataOf().set('before', 1)
    environmentDataOf().set('obj', { x: [1, 2, { y: new Date(0) }] })
    environmentDataOf().set(7, 'num')
    const { worker, data } = await started('/env.js')
    environmentDataOf().set('after', 2)
    expect(Object.fromEntries([...data].map(([key, value]) => [String(key), value]))).toEqual({ before: 1, obj: { x: [1, 2, { y: new Date(0) }] }, 7: 'num' })
    expect(data.has('after')).toBe(false)
    // A thread started now has it.
    const later = await started('/env-later.js')
    expect(later.data.get('after')).toBe(2)
    await worker.terminate()
    await later.worker.terminate()
  })

  it('is a clone: a value changed after the thread started, or by the thread, is not seen on the other side', async () => {
    const shared = { n: 1 }
    environmentDataOf().set('o', shared)
    const { worker, data } = await started('/env-clone.js')
    shared.n = 99
    expect(data.get('o')).toEqual({ n: 1 })
    expect(data.get('o')).not.toBe(shared)
    ;(data.get('o') as { n: number }).n = 5
    expect(shared.n).toBe(99)
    await worker.terminate()
  })

  it('leaves out a key set to undefined, and starts empty where nothing was set', async () => {
    environmentDataOf().set('gone', 5)
    environmentDataOf().delete('gone')
    const { worker, data } = await started('/env-empty.js')
    expect([...data]).toEqual([])
    await worker.terminate()
  })

  it('refuses a value that cannot be cloned from the constructor with DataCloneError, and starts no thread', async () => {
    environmentDataOf().set('fn', () => {})
    threadModules.set(`${ORIGIN}/env-fn.js`, () => {})
    expect(() => new Worker('/env-fn.js')).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25 }))
    environmentDataOf().delete('fn')
    environmentDataOf().set('sym', Symbol('s'))
    expect(() => new Worker('/env-fn.js')).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(workers).toHaveLength(0)
  })

  it('is the thread\'s own from there: what it sets reaches the threads it starts later and never the thread that started it', async () => {
    environmentDataOf().set('before', 1)
    environmentDataOf().set('after', 2)
    const inner: Array<Map<unknown, unknown>> = []
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => { inner.push(new Map(dataOf(scope))) })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      // The thread's own `setEnvironmentData`: the polyfill writes to the realm's map, which is this scope's.
      inThreadRealm(scope, () => {
        const own = environmentDataOf()
        const first = new Worker('/inner.js')
        first.on('error', () => {})
        own.set('set-in-thread', 1)
        own.set('before', 'changed')
        own.delete('after')
        const second = new Worker('/inner.js')
        second.on('error', () => {})
      })
      globalsOf(scope).parentPort.on('message', () => {})
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(inner).toHaveLength(2) })
    expect(Object.fromEntries(inner[0] as Map<string, unknown>)).toEqual({ before: 1, after: 2 })
    expect(Object.fromEntries(inner[1] as Map<string, unknown>)).toEqual({ before: 'changed', 'set-in-thread': 1 })
    expect(environmentDataOf().get('before')).toBe(1)
    expect(environmentDataOf().has('set-in-thread')).toBe(false)
    await outer.terminate()
  })
})

describe('a port inside workerData', () => {
  /** What the Worker handed the runtime as the start message, which a real Worker would structured-clone. */
  function startMessages (): Array<{ type: string, workerData?: unknown }> {
    const sent: Array<{ type: string, workerData?: unknown }> = []
    const post = InProcessWorker.prototype.postMessage
    vi.spyOn(InProcessWorker.prototype, 'postMessage').mockImplementation(function (this: InProcessWorker, message) {
      sent.push(message as never)
      post.call(this, message)
    })
    return sent
  }

  it('reaches the thread in Node\'s shape at every depth, in a nested object, an array, a Map and a Set, and talks both ways', async () => {
    const sent = startMessages()
    const channels = [new MessageChannel(), new MessageChannel(), new MessageChannel(), new MessageChannel()]
    const wrapped = channels.map(({ port2 }) => wrapPort(port2))
    const workerData = { a: { port: wrapped[0] }, list: [{ deep: [wrapped[1]] }], map: new Map([['p', wrapped[2]]]), set: new Set([wrapped[3]]), keep: 'x' }
    const { worker, globals } = await started('/ports.js', { workerData, transferList: wrapped as never })
    // What crossed holds web ports, not wrappers, at every depth (a Node-shaped port cannot be transferred).
    const message = sent.find((each) => each.type === 'thread') as { workerData: typeof workerData }
    const crossed = message.workerData as unknown as { a: { port: unknown }, list: Array<{ deep: unknown[] }>, map: Map<string, unknown>, set: Set<unknown>, keep: string }
    expect([crossed.a.port, crossed.list[0]?.deep[0], crossed.map.get('p'), [...crossed.set][0]].every((port) => port instanceof MessagePort)).toBe(true)
    const read = globals.workerData as typeof workerData
    const ports = [read.a.port, read.list[0]?.deep[0], read.map.get('p'), [...read.set][0]] as Array<{ on: unknown, postMessage: (value: unknown) => void }>
    expect(ports.every((port) => typeof port.on === 'function' && typeof port.postMessage === 'function')).toBe(true)
    expect(read.keep).toBe('x')
    // A message through the port at depth four reaches the other end held by the caller.
    const heard = new Promise((resolve) => wrapPort(channels[1]?.port1 as MessagePort).once('message', resolve))
    ports[1]?.postMessage('from the thread')
    expect(await heard).toBe('from the thread')
    await worker.terminate()
  })

  it('keeps shared references and cycles of the rest of workerData, and hands back the same object where it holds no port', async () => {
    const shared = { n: 1 }
    const cyclic: { self?: unknown, shared: unknown } = { shared }
    cyclic.self = cyclic
    const { worker, globals } = await started('/cycle.js', { workerData: { one: shared, two: [shared], cyclic } })
    const read = globals.workerData as { one: unknown, two: unknown[], cyclic: { self: unknown, shared: unknown } }
    expect(read.two[0]).toBe(read.one)
    expect(read.cyclic.self).toBe(read.cyclic)
    expect(read.cyclic.shared).toBe(read.one)
    await worker.terminate()
    const plain = { a: [1, { b: 2 }] }
    expect(mapDeep(plain, (item) => item)).toBe(plain)
  })

  it('is refused as Node refuses it where the port is not in the transferList, wherever it sits', async () => {
    const { port2 } = new MessageChannel()
    threadModules.set(`${ORIGIN}/refused.js`, () => {})
    expect(() => new Worker('/refused.js', { workerData: { a: { b: [wrapPort(port2)] } } })).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(workers).toHaveLength(0)
  })
})
