// A thread's ports and the modules its run-time `require` answers. The runtime imports its own copy of `worker_threads`
// before the thread's code (runtime.ts `loadThreadBuiltins`), and the app's bundle may hold a copy of its own: the
// ports of the thread are wrapped by the copy the thread's code runs on, so `parentPort`, a port in `workerData` and
// `MessagePort` agree on one prototype, as Node's do (measured in Chromium, `Object.getPrototypeOf(parentPort) ===
// MessagePort.prototype`), whichever copy loaded first. A string run with `eval: true` has no copy but the runtime's.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadBuiltins, threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-builtins-ports.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  threadBuiltins.on = true
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetModules()
  threadBuiltins.on = false
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

const slotOf = (scope: ForkScope): WorkerThreadsGlobals => (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
type Polyfill = typeof import('../../polyfills/worker-threads.js')

describe('a thread whose code is bundled with a copy of worker_threads, beside the runtime\'s own', () => {
  /** Runs `read` in a thread whose module loads a copy of the polyfill after the runtime's builtin copy has: `require` is what the runtime's registry answers. */
  async function inThread (read: (wt: Polyfill, require: (name: string) => Polyfill) => unknown): Promise<unknown> {
    let result: unknown
    threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
      const kept = (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
      ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = slotOf(scope)
      vi.resetModules()
      try { result = read(await import('../../polyfills/worker-threads.js'), scope.require as (name: string) => Polyfill) } finally { (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = kept }
      slotOf(scope).parentPort.on('message', () => {})
    })
    const channel = new nodeWorkerThreads.MessageChannel()
    const worker = new Worker('/app.js', { workerData: { port: channel.port2, deep: { port: channel.port2 } }, transferList: [channel.port2 as never] })
    await vi.waitFor(() => { expect(result).toBeDefined() })
    channel.port1.close()
    await worker.terminate()
    return result
  }

  it('hands parentPort and the ports in workerData as the app\'s own MessagePort, by prototype and constructor, as Node does', async () => {
    const seen = await inThread(({ parentPort, workerData, MessagePort }) => {
      const data = workerData as { port: object, deep: { port: object } }
      return {
        parentProto: Object.getPrototypeOf(parentPort) === MessagePort.prototype,
        parentCtor: parentPort?.constructor === MessagePort,
        dataProto: Object.getPrototypeOf(data.port) === MessagePort.prototype,
        deepProto: Object.getPrototypeOf(data.deep.port) === MessagePort.prototype,
        instanceof: parentPort instanceof MessagePort
      }
    })
    expect(seen).toEqual({ parentProto: true, parentCtor: true, dataProto: true, deepProto: true, instanceof: true })
  })

  it('answers a run-time require with the runtime\'s copy, whose parentPort and workerData are the very ones the app\'s copy has', async () => {
    const seen = await inThread((wt, require) => {
      const required = require('worker_threads')
      return {
        another: required !== wt.default,
        parentPort: required.parentPort === wt.parentPort,
        workerData: required.workerData === wt.workerData,
        recognised: required.parentPort instanceof wt.MessagePort && wt.parentPort instanceof required.MessagePort,
        threadId: required.threadId === wt.threadId && !required.isMainThread
      }
    })
    expect(seen).toEqual({ another: true, parentPort: true, workerData: true, recognised: true, threadId: true })
  })

  it('answers a run-time require made before any copy of the app has loaded, the thread\'s ports wrapped by the runtime\'s copy', async () => {
    let seen: unknown
    threadModules.set(`${ORIGIN}/dynamic.js`, (scope) => {
      const wt = (scope.require as (name: string) => Polyfill)('worker_threads')
      seen = { parentPort: typeof wt.parentPort?.postMessage, workerData: wt.workerData, instanceof: wt.parentPort instanceof wt.MessagePort, same: wt.parentPort === wt.parentPort }
      slotOf(scope).parentPort.on('message', () => {})
    })
    const worker = new Worker('/dynamic.js', { workerData: { a: 1 } })
    await vi.waitFor(() => { expect(seen).toBeDefined() })
    await worker.terminate()
    expect(seen).toEqual({ parentPort: 'function', workerData: { a: 1 }, instanceof: true, same: true })
  })
})

describe('a thread started with eval: true, whose only copy of worker_threads is the runtime\'s', () => {
  it('hands parentPort and a port in workerData as that copy\'s MessagePort, as plain data properties, as Node does', async () => {
    const channel = new nodeWorkerThreads.MessageChannel()
    const worker = new Worker(`const wt = require('worker_threads')
      const { parentPort, workerData, MessagePort, receiveMessageOnPort } = wt
      parentPort.postMessage({
        parentProto: Object.getPrototypeOf(parentPort) === MessagePort.prototype,
        dataProto: Object.getPrototypeOf(workerData.port) === MessagePort.prototype,
        receiveOnParent: receiveMessageOnPort(parentPort) ?? null,
        receiveOnData: receiveMessageOnPort(workerData.port) ?? null,
        parentPortIsValue: 'value' in Object.getOwnPropertyDescriptor(wt, 'parentPort'),
        workerDataIsValue: 'value' in Object.getOwnPropertyDescriptor(wt, 'workerData')
      })`, { eval: true, workerData: { port: channel.port2 }, transferList: [channel.port2 as never] })
    const message = await new Promise((resolve) => { worker.once('message', resolve) })
    channel.port1.close()
    await worker.terminate()
    expect(message).toEqual({ parentProto: true, dataProto: true, receiveOnParent: null, receiveOnData: null, parentPortIsValue: true, workerDataIsValue: true })
    // Node's own answers to the same descriptors.
    expect('value' in Object.getOwnPropertyDescriptor(process.getBuiltinModule('node:worker_threads'), 'parentPort')!).toBe(true)
  })
})
