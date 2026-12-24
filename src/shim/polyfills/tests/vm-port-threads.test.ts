// `moveMessagePortToContext` where more than one copy of `worker_threads` is in play. A thread's runtime wraps
// `parentPort` and the ports of `workerData` with the copy it loads itself, and the app's bundle holds a copy of its own
// (worker/node-port.ts keeps one registry for both), so the port a thread was handed and the port of a context that
// moves it come from different copies; and a port of a context that travels to a thread (`workerData`, a transfer list)
// arrives there as an ordinary port. Each case is what Node 24.11.1 does, measured in a real thread.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadBuiltins, threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import * as shimVm from '../vm.js'
import * as shimWt from '../worker-threads.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://vm-port-threads.test'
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

type Wt = typeof import('../worker-threads.js')
type Vm = typeof import('../vm.js')
const slotOf = (scope: ForkScope): WorkerThreadsGlobals => (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals

/** Runs `body` in a thread whose app code loads a copy of `worker_threads` and `vm` of its own, beside the runtime's copy that wrapped its ports. */
function thread (body: (wt: Wt, vm: Vm, scope: ForkScope) => void | Promise<void>): void {
  threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
    const kept = (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = slotOf(scope)
    vi.resetModules()
    try {
      const wt = await import('../worker-threads.js')
      const vm = await import('../vm.js')
      await body(wt, vm, scope)
    } finally { (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = kept }
    slotOf(scope).parentPort.on('message', () => {})
  })
}

async function messageFrom (worker: InstanceType<typeof Worker>): Promise<unknown> {
  return await new Promise((resolve) => { worker.once('message', resolve) })
}

describe('a thread moves a port the runtime\'s copy of worker_threads wrapped', () => {
  it('moves parentPort, which then hears the parent and answers it, as Node\'s does', async () => {
    thread((wt, vm) => {
      const moved = wt.moveMessagePortToContext(wt.parentPort as never, vm.createContext({}))
      ;(moved as { onmessage: unknown }).onmessage = (event: { data: unknown, ports: unknown[] }) => { moved.postMessage({ echo: event.data, ports: event.ports.length }) }
      moved.start()
      // parentPort itself is quiet now: what the thread says to its parent goes through the port of the context.
      moved.postMessage('moved-ready')
    })
    const worker = new Worker('/app.js')
    expect(await messageFrom(worker)).toBe('moved-ready')
    worker.postMessage({ q: 1 })
    expect(await messageFrom(worker)).toEqual({ echo: { q: 1 }, ports: 0 })
    await worker.terminate()
  })

  it('moves a port in workerData, which then hears its other end and answers it', async () => {
    thread((wt, vm) => {
      const moved = wt.moveMessagePortToContext((wt.workerData as { port: never }).port, vm.createContext({}))
      ;(moved as { onmessage: unknown }).onmessage = (event: { data: unknown }) => { moved.postMessage({ echo: event.data }) }
      moved.start()
      wt.parentPort?.postMessage('moved-ready')
    })
    // The platform's own channel: this harness runs the thread in the page's realm and hands a transferred port over by
    // reference, where a thread of its own would receive a new one.
    const channel = new nodeWorkerThreads.MessageChannel()
    const worker = new Worker('/app.js', { workerData: { port: channel.port2 }, transferList: [channel.port2 as never] })
    expect(await messageFrom(worker)).toBe('moved-ready')
    const echoed = new Promise((resolve) => { channel.port1.once('message', resolve) })
    channel.port1.postMessage({ q: 2 })
    expect(await echoed).toEqual({ echo: { q: 2 } })
    channel.port1.close()
    await worker.terminate()
  })

  it('moves a port that arrived in a message to the thread, wrapped by the runtime\'s copy', async () => {
    thread((wt, vm) => {
      wt.parentPort?.once('message', (message: { port: never }) => {
        const moved = wt.moveMessagePortToContext(message.port, vm.createContext({}))
        ;(moved as { onmessage: unknown }).onmessage = (event: { data: unknown }) => { moved.postMessage({ echo: event.data }) }
        moved.start()
        wt.parentPort?.postMessage('moved-ready')
      })
    })
    const channel = new shimWt.MessageChannel()
    const worker = new Worker('/app.js')
    worker.postMessage({ port: channel.port2 }, [channel.port2 as never])
    expect(await messageFrom(worker)).toBe('moved-ready')
    const echoed = new Promise((resolve) => { channel.port1.once('message', resolve) })
    channel.port1.postMessage('hello')
    expect(await echoed).toEqual({ echo: 'hello' })
    channel.port1.close()
    await worker.terminate()
  })
})

describe('a thread that posted and closed before its port is moved', () => {
  it('leaves everything it posted for the port of a context, which hears it in order when started, as in Node', async () => {
    thread((wt) => {
      const { port } = wt.workerData as { port: { postMessage: (value: unknown) => void, close: () => void } }
      for (const letter of ['a', 'b', 'c']) port.postMessage(letter)
      port.close()
      wt.parentPort?.postMessage('done')
    })
    const { port1, port2 } = new shimWt.MessageChannel()
    const worker = new Worker('/app.js', { workerData: { port: port2 }, transferList: [port2 as never] })
    expect(await messageFrom(worker)).toBe('done')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const moved = shimWt.moveMessagePortToContext(port1 as never, shimVm.createContext({}))
    const heard: unknown[] = []
    ;(moved as { onmessage: unknown }).onmessage = (event: { data: unknown }) => { heard.push(event.data) }
    moved.start()
    await vi.waitFor(() => { expect(heard).toEqual(['a', 'b', 'c']) })
    moved.close()
    await worker.terminate()
  })
})

describe('a port that left to a thread', () => {
  it('cannot be moved once a Worker\'s transfer list carried it, as in Node', async () => {
    thread((wt) => { wt.parentPort?.postMessage('up') })
    const { port1, port2 } = new shimWt.MessageChannel()
    const worker = new Worker('/app.js', { workerData: { port: port2 }, transferList: [port2 as never] })
    expect(await messageFrom(worker)).toBe('up')
    const attempt = (): unknown => shimWt.moveMessagePortToContext(port2 as never, shimVm.createContext({}))
    expect(attempt).toThrow(expect.objectContaining({ code: 'ERR_CLOSED_MESSAGE_PORT', message: 'Cannot send data on closed MessagePort' }))
    // The one it was paired with is not affected.
    expect(shimWt.moveMessagePortToContext(port1 as never, shimVm.createContext({}))).toBeDefined()
    await worker.terminate()
  })
})

describe('one copy of worker_threads wraps a port and another moves it', () => {
  it('moves a port another copy wrapped, and moves on a port of a context another copy made', async () => {
    const { port1, port2 } = new shimWt.MessageChannel()
    vi.resetModules()
    const another = await import('../worker-threads.js')
    const anotherVm = await import('../vm.js')
    const moved = another.moveMessagePortToContext(port1 as never, anotherVm.createContext({}))
    const heard = new Promise((resolve) => { (moved as { onmessage: unknown }).onmessage = (event: { data: unknown }) => { resolve(event.data) } })
    moved.start()
    port2.postMessage('across copies')
    expect(await heard).toBe('across copies')
    // The first copy reads the port of a context the second made, and moves it on.
    port2.postMessage('read by the first copy')
    await vi.waitFor(() => { expect(shimWt.receiveMessageOnPort(moved as never)).toBeDefined() })
    const again = shimWt.moveMessagePortToContext(moved as never, shimVm.createContext({}))
    expect(typeof again.postMessage).toBe('function')
    again.close()
    port2.close()
  })
})

describe('a port of a context moved on by another copy of worker_threads', () => {
  it('still holds the process for the first copy, as Node\'s own does after it was moved', async () => {
    const { port2, port1 } = new shimWt.MessageChannel()
    const first = shimWt.moveMessagePortToContext(port1 as never, shimVm.createContext({}))
    vi.resetModules()
    const another = await import('../worker-threads.js')
    const anotherVm = await import('../vm.js')
    const second = another.moveMessagePortToContext(first as never, anotherVm.createContext({}))
    expect([first.hasRef(), second.hasRef()]).toEqual([true, true])
    second.close()
    port2.close()
  })
})

describe('a port of a context that travels to a thread', () => {
  it('is handed in workerData and a transfer list as an ordinary port, which hears the channel it moved, as in Node', async () => {
    thread((wt) => {
      const { port, deep } = wt.workerData as { port: { on: (event: string, listener: (value: unknown) => void) => void, constructor: { name: string } }, deep: { port: unknown } }
      port.on('message', (value) => { wt.parentPort?.postMessage({ got: value, ctor: port.constructor.name, deepIsPort: deep.port instanceof wt.MessagePort }) })
    })
    const { port1, port2 } = new shimWt.MessageChannel()
    const moved = shimWt.moveMessagePortToContext(port1 as never, shimVm.createContext({}))
    const worker = new Worker('/app.js', { workerData: { port: moved, deep: { port: moved } }, transferList: [moved as never] })
    port2.postMessage('x')
    expect(await messageFrom(worker)).toEqual({ got: 'x', ctor: 'MessagePort', deepIsPort: true })
    port2.close()
    await worker.terminate()
  })

  it('is handed as a port when the same one is in a message to the thread', async () => {
    thread((wt) => {
      wt.parentPort?.once('message', (message: { port: { on: (event: string, listener: (value: unknown) => void) => void } }) => {
        message.port.on('message', (value) => { wt.parentPort?.postMessage({ got: value }) })
        wt.parentPort?.postMessage('ready')
      })
    })
    const { port1, port2 } = new shimWt.MessageChannel()
    const moved = shimWt.moveMessagePortToContext(port1 as never, shimVm.createContext({}))
    const worker = new Worker('/app.js')
    worker.postMessage({ port: moved }, [moved as never])
    expect(await messageFrom(worker)).toBe('ready')
    port2.postMessage('y')
    expect(await messageFrom(worker)).toEqual({ got: 'y' })
    port2.close()
    await worker.terminate()
  })

  it('reaches a thread of Node\'s own the same way', async () => {
    // What the thread above does, in Node: the port arrives as a port and hears the other end.
    const { port1, port2 } = new nodeWorkerThreads.MessageChannel()
    const moved = nodeWorkerThreads.moveMessagePortToContext(port1, (await import('node:vm')).createContext({}))
    const worker = new nodeWorkerThreads.Worker(`const { workerData, parentPort } = require('node:worker_threads')
      workerData.port.on('message', (value) => parentPort.postMessage({ got: value, ctor: workerData.port.constructor.name }))`, { eval: true, workerData: { port: moved }, transferList: [moved as never] })
    port2.postMessage('x')
    expect(await new Promise((resolve) => { worker.once('message', resolve) })).toEqual({ got: 'x', ctor: 'MessagePort' })
    port2.close()
    await worker.terminate()
  })
})
