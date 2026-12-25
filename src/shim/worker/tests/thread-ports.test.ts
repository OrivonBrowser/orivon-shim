// The ports a thread is handed all come from one copy of node-port.ts, the one the thread's own `worker_threads` runs
// on, though the runtime bundle and the app's bundle each hold a copy. Each case below is the one Chromium measured in a
// real thread (receiveMessageOnPort and instanceof of `parentPort` and of a port in `workerData`, forwarding such a
// port), run against Node's own answers.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'
import { transferableAbortController } from '../../polyfills/util-abort.js'
import { installThreadMessages } from '../thread-messages.js'
import { createMessageChannel } from '../node-port.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-ports.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetModules()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

type NodePort = typeof import('../node-port.js')

/** A second copy of node-port.ts in this realm, as an app's bundle holds beside the runtime's. */
async function anotherCopy (): Promise<NodePort> {
  vi.resetModules()
  return await import('../node-port.js')
}

const slotOf = (scope: ForkScope): WorkerThreadsGlobals => (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals

describe('a thread whose worker_threads runs on its own copy of the package', () => {
  /** Runs `read` in a thread whose app code loads a copy of the polyfill the runtime's copy did not load. */
  async function inThread (data: (port: unknown) => unknown, read: (wt: typeof import('../../polyfills/worker-threads.js')) => unknown): Promise<unknown> {
    let result: unknown
    threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
      const kept = (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
      ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = slotOf(scope)
      vi.resetModules()
      try { result = read(await import('../../polyfills/worker-threads.js')) } finally { (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = kept }
      slotOf(scope).parentPort.on('message', () => {})
    })
    const channel = new nodeWorkerThreads.MessageChannel()
    const worker = new Worker('/app.js', { workerData: { port: channel.port2, data: data(channel.port2) }, transferList: [channel.port2 as never] })
    // A thread starts as late as the machine lets it, and one left behind fails after its test.
    await vi.waitFor(() => { expect(result).toBeDefined() }, { timeout: 30_000 })
    channel.port1.close()
    await worker.terminate()
    return result
  }

  it('hands parentPort and a port in workerData as that copy\'s own MessagePort, which receiveMessageOnPort reads and instanceof recognises, as Node does', async () => {
    const seen = await inThread(() => 0, ({ parentPort, workerData, MessagePort, receiveMessageOnPort }) => {
      const port = (workerData as { port: object }).port
      return {
        parentInstanceof: parentPort instanceof MessagePort,
        dataPortInstanceof: port instanceof MessagePort,
        parentProto: Object.getPrototypeOf(parentPort) === MessagePort.prototype,
        dataPortProto: Object.getPrototypeOf(port) === MessagePort.prototype,
        receiveOnParent: receiveMessageOnPort(parentPort) ?? null,
        receiveOnDataPort: receiveMessageOnPort(port) ?? null
      }
    })
    expect(seen).toEqual({ parentInstanceof: true, dataPortInstanceof: true, parentProto: true, dataPortProto: true, receiveOnParent: null, receiveOnDataPort: null })
    // Node's answers to the same reads.
    expect(nodeWorkerThreads.receiveMessageOnPort(new nodeWorkerThreads.MessageChannel().port1)).toBeUndefined()
  })

  it('lets the thread forward a port it was handed through a channel of its own', async () => {
    const seen = await inThread(() => 0, ({ workerData, MessageChannel }) => {
      const { port1, port2 } = new MessageChannel()
      try { port1.postMessage({ p: (workerData as { port: object }).port }, [(workerData as { port: object }).port]); return 'posted' } catch (error) { return String(error) } finally { port2.close() }
    })
    expect(seen).toBe('posted')
  })

  it('hands every copy of the polyfill the one workerData object and the one parentPort', async () => {
    let seen: unknown
    threadModules.set(`${ORIGIN}/twice.js`, async (scope) => {
      const kept = (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
      ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = slotOf(scope)
      try {
        vi.resetModules()
        const first = await import('../../polyfills/worker-threads.js')
        vi.resetModules()
        const second = await import('../../polyfills/worker-threads.js')
        seen = { polyfills: first !== second, workerData: first.workerData === second.workerData, parentPort: first.parentPort === second.parentPort, secondRecognises: second.parentPort instanceof first.MessagePort }
      } finally { (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = kept }
      slotOf(scope).parentPort.on('message', () => {})
    })
    const worker = new Worker('/twice.js', { workerData: { a: { b: 1 } } })
    await vi.waitFor(() => { expect(seen).toBeDefined() })
    await worker.terminate()
    expect(seen).toEqual({ polyfills: true, workerData: true, parentPort: true, secondRecognises: true })
  })
})

describe('the ports of a workerMessage', () => {
  it('are wrapped by the copy the thread\'s worker_threads runs on, and by the runtime\'s own when no copy has loaded', async () => {
    const heard: unknown[] = []
    const control = new MessageChannel()
    const ack = new MessageChannel()
    const scope = { [WORKER_THREADS_SYMBOL]: { threadId: 4, ports: { wrapPort: () => undefined, wrapPortsDeep: (value: unknown) => ({ wrappedBy: 'the thread\'s copy', value }) } } }
    installThreadMessages(scope, control.port2 as never, (event, ...args) => { heard.push([event, ...args]); return true })
    control.port1.postMessage({ type: 'worker-message', source: 1, target: 4, value: 'hello', transfer: [], ack: ack.port2 }, [ack.port2])
    await vi.waitFor(() => { expect(heard).toHaveLength(1) })
    expect(heard[0]).toEqual(['workerMessage', { wrappedBy: 'the thread\'s copy', value: 'hello' }, 1])
    control.port1.close(); ack.port1.close()
  })
})

describe('two copies of node-port.ts in one realm', () => {
  it('agree on what a MessagePort is: a port wrapped by one is read, transferred and recognised by the other', async () => {
    const first = await import('../node-port.js')
    const second = await anotherCopy()
    expect(second.NodeMessagePort).not.toBe(first.NodeMessagePort)
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapped = first.wrapPort(native.port2 as never)
    expect(wrapped instanceof second.NodeMessagePort).toBe(true)
    expect(second.wrapPort(native.port2 as never)).toBe(wrapped)
    expect(second.receiveMessageOnPort(wrapped)).toBeUndefined()
    const target = second.createMessageChannel()
    const arrival = new Promise<{ p: unknown }>((resolve) => { target.port2.once('message', resolve) })
    target.port1.postMessage({ p: wrapped }, [wrapped])
    expect(await arrival).toEqual({ p: expect.anything() })
    native.port1.close()
    expect({}).not.toBeInstanceOf(second.NodeMessagePort)
    expect((1 as unknown) instanceof second.NodeMessagePort).toBe(false)
  })
})

describe('a transferable signal in a thread\'s workerData', () => {
  it('arrives in the thread as a signal that aborts when the source does, as in Node', async () => {
    const heard: unknown[] = []
    threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
      const { data } = slotOf(scope).workerData as { data: AbortSignal }
      heard.push(data instanceof AbortSignal, data.aborted)
      data.addEventListener('abort', () => { heard.push(data.reason) })
      slotOf(scope).parentPort.on('message', () => {})
    })
    const controller = transferableAbortController()
    const worker = new Worker('/app.js', { workerData: { data: controller.signal }, transferList: [controller.signal as never] })
    await vi.waitFor(() => { expect(heard).toHaveLength(2) })
    controller.abort('stop')
    await vi.waitFor(() => { expect(heard).toEqual([true, false, 'stop']) })
    await worker.terminate()
  })

  it('arrives beside a port listed with it, which is still a port', async () => {
    const heard: unknown[] = []
    threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
      const { s, p } = slotOf(scope).workerData as { s: AbortSignal, p: { on?: unknown, postMessage: (value: unknown) => void } }
      heard.push(s instanceof AbortSignal, typeof p.on)
      p.postMessage?.('through')
      slotOf(scope).parentPort.on('message', () => {})
    })
    const controller = transferableAbortController()
    const channel = createMessageChannel()
    const arrived = new Promise((resolve) => { channel.port1.once('message', resolve) })
    const worker = new Worker('/app.js', { workerData: { s: controller.signal, p: channel.port2 }, transferList: [controller.signal as never, channel.port2 as never] })
    await vi.waitFor(() => { expect(heard).toEqual([true, 'function']) })
    expect(await arrived).toBe('through')
    channel.port1.close()
    await worker.terminate()
  })

  it('refuses a marked signal that is not listed, as Node does', () => {
    expect(() => new Worker('/app.js', { workerData: { data: transferableAbortController().signal } })).toThrow('not listed in transferList')
  })
})
