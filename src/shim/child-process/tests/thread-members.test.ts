// The members of a Worker's prototype Node 24.11.1 has: what they answer while the thread runs and once it has exited,
// the limits it reports, and the deprecated callback of terminate().

import { Worker as NodeWorker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { nodeVersion } from '../../node-builtin-exports.generated.json'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-members.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  threadModules.set(`${ORIGIN}/loop.js`, (scope: ForkScope) => {
    (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL]?.parentPort.on('message', () => {})
  })
})

const made: Worker[] = []

afterEach(async () => {
  await Promise.all(made.splice(0).map(async (worker) => await worker.terminate()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  threadModules.clear()
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

function start (options: ConstructorParameters<typeof Worker>[1] = {}): Worker {
  const worker = new Worker('/loop.js', options)
  made.push(worker)
  return worker
}

/** A thread that is up and stays up. */
async function running (): Promise<Worker> {
  const worker = start()
  await new Promise((resolve) => worker.once('online', resolve))
  return worker
}

/** What a promise settles to: its value, or the error it rejects with. */
async function settled (promise: Promise<unknown>): Promise<unknown> {
  return await promise.catch((error: unknown) => error)
}

const NODE_HEAP_KEYS = [
  'total_heap_size', 'total_heap_size_executable', 'total_physical_size', 'total_available_size', 'used_heap_size', 'heap_size_limit',
  'malloced_memory', 'peak_malloced_memory', 'does_zap_garbage', 'number_of_native_contexts', 'number_of_detached_contexts',
  'total_global_handles_size', 'used_global_handles_size', 'external_memory'
]

describe('the prototype', () => {
  it('has the members Node\'s has, but the three streams, which a Worker here keeps as properties of the instance', () => {
    expect(Object.getOwnPropertyNames(Worker.prototype).sort()).toEqual(
      ['constructor', 'cpuUsage', 'getHeapSnapshot', 'getHeapStatistics', 'postMessage', 'ref', 'resourceLimits', 'startCpuProfile', 'startHeapProfile', 'terminate', 'threadId', 'threadName', 'unref'])
  })

  it.skipIf(process.versions.node !== nodeVersion)('is held to the Node that runs the tests: every member of its Worker prototype is here', () => {
    const names = Object.getOwnPropertyNames(NodeWorker.prototype).filter((name) => !['stdin', 'stdout', 'stderr'].includes(name)).sort()
    expect(Object.getOwnPropertyNames(Worker.prototype).sort()).toEqual(names)
  })
})

describe('getHeapStatistics', () => {
  it('resolves an object with Node\'s keys, from the realm\'s performance.memory where the platform has one', async () => {
    vi.stubGlobal('performance', { now: () => 0, memory: { totalJSHeapSize: 5000, usedJSHeapSize: 3000, jsHeapSizeLimit: 9000 } })
    const worker = await running()
    const statistics = await worker.getHeapStatistics()
    expect(Object.keys(statistics)).toEqual(NODE_HEAP_KEYS)
    expect(statistics).toMatchObject({ total_heap_size: 5000, used_heap_size: 3000, heap_size_limit: 9000, total_available_size: 6000, number_of_native_contexts: 1 })
    await worker.terminate()
  })

  it('answers with zeros where there is no performance.memory, and is a Promise either way', async () => {
    const worker = await running()
    const promise = worker.getHeapStatistics()
    expect(promise).toBeInstanceOf(Promise)
    expect(await promise).toMatchObject({ total_heap_size: 0, used_heap_size: 0, heap_size_limit: 0 })
    await worker.terminate()
  })
})

describe('cpuUsage', () => {
  it('resolves { user, system } in microseconds, less prev when given', async () => {
    let now = 0
    vi.stubGlobal('performance', { now: () => now })
    const worker = await running()
    now = 2.5
    expect(await worker.cpuUsage()).toEqual({ user: 2500, system: 0 })
    expect(await worker.cpuUsage({ user: 1000, system: 0 })).toEqual({ user: 1500, system: 0 })
    await worker.terminate()
  })

  it('refuses a prev Node refuses, with Node\'s messages, at the call', async () => {
    const worker = await running()
    expect(() => worker.cpuUsage(1 as never)).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "prev" argument must be of type object. Received type number (1)' }))
    expect(() => worker.cpuUsage('x' as never)).toThrow(expect.objectContaining({ message: 'The "prev" argument must be of type object. Received type string (\'x\')' }))
    expect(() => worker.cpuUsage({ system: 0 } as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "prev.user" property must be of type number. Received undefined' }))
    expect(() => worker.cpuUsage({ user: -1, system: 0 })).toThrow(expect.objectContaining({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "prev.user" is out of range. It must be >= 0 && <= 9007199254740991. Received -1' }))
    expect(() => worker.cpuUsage(null as never)).not.toThrow()
    await worker.terminate()
  })
})

describe('the members a page cannot do', () => {
  it('refuse by name while the thread runs: no heap snapshot, no profiler', async () => {
    const worker = await running()
    for (const [member, api] of [['getHeapSnapshot', 'worker_threads.Worker.getHeapSnapshot'], ['startCpuProfile', 'worker_threads.Worker.startCpuProfile'], ['startHeapProfile', 'worker_threads.Worker.startHeapProfile']] as const) {
      const promise = worker[member]()
      expect(promise).toBeInstanceOf(Promise)
      expect(await settled(promise)).toMatchObject({ name: 'OrivonShimError', api, reason: 'not-applicable' })
    }
    await worker.terminate()
  })
})

describe('once the thread has exited', () => {
  it('every member that asks the thread rejects with ERR_WORKER_NOT_RUNNING, as Node\'s do', async () => {
    const worker = await running()
    await worker.terminate()
    for (const member of ['getHeapStatistics', 'cpuUsage', 'getHeapSnapshot', 'startCpuProfile', 'startHeapProfile'] as const) {
      expect(await settled(worker[member]())).toMatchObject({ name: 'Error', code: 'ERR_WORKER_NOT_RUNNING', message: 'Worker instance not running' })
    }
  })
})

describe('resourceLimits', () => {
  it('is what Node reports: the limits given until the thread is up, the given ones over the defaults after, {} once it has exited', async () => {
    const none = start()
    expect(none.resourceLimits).toEqual({ maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 })
    const given = start({ resourceLimits: { maxOldGenerationSizeMb: 64 } })
    expect(given.resourceLimits).toEqual({ maxYoungGenerationSizeMb: -1, maxOldGenerationSizeMb: 64, codeRangeSizeMb: -1, stackSizeMb: 4 })
    await new Promise((resolve) => given.once('online', resolve))
    expect(given.resourceLimits).toEqual({ maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 64, codeRangeSizeMb: 0, stackSizeMb: 4 })
    expect(start({ resourceLimits: {} }).resourceLimits).toEqual({ maxYoungGenerationSizeMb: -1, maxOldGenerationSizeMb: -1, codeRangeSizeMb: -1, stackSizeMb: 4 })
    expect(start({ resourceLimits: { maxYoungGenerationSizeMb: 8, stackSizeMb: 2, codeRangeSizeMb: 16, bogus: 1 } }).resourceLimits)
      .toEqual({ maxYoungGenerationSizeMb: 8, maxOldGenerationSizeMb: -1, codeRangeSizeMb: 16, stackSizeMb: 2 })
    // The old generation is never below 2, whatever number was given.
    expect(start({ resourceLimits: { maxOldGenerationSizeMb: 1 } }).resourceLimits.maxOldGenerationSizeMb).toBe(2)
    expect(start({ resourceLimits: 'x' as never }).resourceLimits).toEqual({ maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 })
    await given.terminate()
    expect(given.resourceLimits).toEqual({})
    expect(given.resourceLimits).not.toBe(given.resourceLimits)
  })
})

describe('terminate', () => {
  it('takes the deprecated callback as Node does: a warning, then (null, exitCode), and the promise still resolves', async () => {
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    const worker = await running()
    const calls: unknown[] = []
    const result = await worker.terminate((error: Error | null, code: number) => { calls.push([error, code]) })
    expect(result).toBe(1)
    expect(calls).toEqual([[null, 1]])
    expect(emitWarning).toHaveBeenCalledWith('Passing a callback to worker.terminate() is deprecated. It returns a Promise instead.', 'DeprecationWarning', 'DEP0132')
    expect(await worker.terminate(() => { throw new Error('never called') })).toBeUndefined()
  })
})
