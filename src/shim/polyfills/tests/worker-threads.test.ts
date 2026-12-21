// The `worker_threads` module target: importing it succeeds, what is true on the page answers truly, and a port moves into
// a `vm` context (the cases against Node's own are in vm-port.test.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ENVIRONMENT_DATA_SYMBOL, WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import { createContext } from '../vm.js'
import workerThreads, { receiveMessageOnPort as namespaceReceive,
  BroadcastChannel, MessageChannel, MessagePort, Worker, getEnvironmentData, isInternalThread, isMainThread, isMarkedAsUntransferable,
  locks, markAsUntransferable, parentPort, resourceLimits, setEnvironmentData, threadId, threadName, workerData
} from '../worker-threads.js'

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[ENVIRONMENT_DATA_SYMBOL]
})

describe('worker_threads', () => {
  it('answers as Node\'s main thread does, with none of the registered symbol a thread sets', () => {
    expect([isMainThread, isInternalThread, threadName, threadId, parentPort, workerData]).toEqual([true, false, '', 0, null, null])
    expect(resourceLimits).toEqual({})
    expect(workerThreads.parentPort).toBeNull()
    expect(workerThreads.SHARE_ENV).toBe(Symbol.for('nodejs.worker_threads.SHARE_ENV'))
    expect(workerThreads.locks).toBe(locks)
    expect(Object.keys(workerThreads)).toEqual(expect.arrayContaining(['isInternalThread', 'threadName', 'locks']))
  })

  it('reads isMainThread, threadId, threadName, parentPort, workerData and resourceLimits off the registered symbol a thread sets before this module evaluates', async () => {
    const fakePort = { fake: true }
    const limits = { maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 16, codeRangeSizeMb: 0, stackSizeMb: 4 }
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 3, workerData: { size: 4 }, parentPort: fakePort, name: 'abc', resourceLimits: limits }
    vi.resetModules()
    const reloaded = await import('../worker-threads.js')
    expect(reloaded.isMainThread).toBe(false)
    expect(reloaded.isInternalThread).toBe(false)
    expect(reloaded.threadId).toBe(3)
    expect(reloaded.threadName).toBe('abc')
    expect(reloaded.workerData).toEqual({ size: 4 })
    expect(reloaded.parentPort).toBe(fakePort)
    // Node's merge of its defaults and the limits the parent gave, as the thread's start carries it.
    expect(reloaded.resourceLimits).toEqual(limits)
    vi.resetModules()
  })

  it('reads workerData as undefined in a thread whose parent gave none, as Node does, and as null only on the main thread', async () => {
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 1, workerData: undefined, parentPort: {}, name: 'WorkerThread', resourceLimits: {} }
    vi.resetModules()
    expect((await import('../worker-threads.js')).workerData).toBeUndefined()
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 1, workerData: null, parentPort: {}, name: 'WorkerThread', resourceLimits: {} }
    vi.resetModules()
    expect((await import('../worker-threads.js')).workerData).toBeNull()
    vi.resetModules()
  })

  it('keeps environment data, and forgets a key set to undefined', () => {
    expect(getEnvironmentData('pool')).toBeUndefined()
    expect((getEnvironmentData as () => unknown)()).toBeUndefined()
    setEnvironmentData('pool', { size: 4 })
    expect(getEnvironmentData('pool')).toEqual({ size: 4 })
    // The same object each time, as Node's, and any value as a key.
    expect(getEnvironmentData('pool')).toBe(getEnvironmentData('pool'))
    setEnvironmentData(7, 'seven')
    expect(getEnvironmentData(7)).toBe('seven')
    expect(getEnvironmentData('7')).toBeUndefined()
    setEnvironmentData('pool', undefined)
    expect(getEnvironmentData('pool')).toBeUndefined()
    setEnvironmentData(7, undefined)
  })

  it('marks an object untransferable', () => {
    const buffer = new ArrayBuffer(8)
    expect(isMarkedAsUntransferable(buffer)).toBe(false)
    markAsUntransferable(buffer)
    expect(isMarkedAsUntransferable(buffer)).toBe(true)
    expect(isMarkedAsUntransferable(1)).toBe(false)
  })

  it('checks a Worker\'s arguments as Node does, in the main thread and in a thread alike (eval and nested threads are no longer refused), and moves a port into a context', async () => {
    expect(() => new Worker(5 as never, { eval: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => new Worker('foo.js')).toThrow(expect.objectContaining({ code: 'ERR_WORKER_PATH' }))
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 1, workerData: null, parentPort: null, name: 'WorkerThread', resourceLimits: {} }
    expect(() => new Worker('foo.js')).toThrow(expect.objectContaining({ code: 'ERR_WORKER_PATH' }))
    delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
    // `moveMessagePortToContext` is built (vm-port.ts): it checks its port and its context as Node does, and moves a port into a context.
    const { moveMessagePortToContext } = workerThreads as unknown as { moveMessagePortToContext: (port?: unknown, context?: unknown) => unknown }
    expect(() => moveMessagePortToContext()).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "port" argument must be a MessagePort instance' }))
    expect(() => moveMessagePortToContext(new MessageChannel().port1, {})).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'Invalid context argument' }))
    const { port1, port2 } = new MessageChannel()
    const moved = moveMessagePortToContext(port1, createContext({})) as { start: () => void, close: () => void, onmessage: (event: { data: unknown }) => void }
    const seen: unknown[] = []
    moved.onmessage = (event) => { seen.push(event.data) }
    moved.start()
    port2.postMessage('through')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(seen).toEqual(['through'])
    moved.close()
    port2.close()
  })

  it('reads a message on a port as Node does, from the default export and from the namespace a bundled require() gets', () => {
    const { receiveMessageOnPort } = workerThreads as unknown as { receiveMessageOnPort: (port: unknown) => unknown }
    for (const receive of [receiveMessageOnPort, namespaceReceive]) {
      const channel = new MessageChannel()
      channel.port1.postMessage({ hello: 'world' })
      expect(receive(channel.port2)).toEqual({ message: { hello: 'world' } })
      expect(receive(channel.port2)).toBeUndefined()
      expect(() => receive(1)).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "port" argument must be a MessagePort instance' }))
    }
  })

  it('gives MessageChannel two Node-shaped ports that round-trip a message as a value, and exports MessagePort and the platform\'s BroadcastChannel', async () => {
    const channel = new MessageChannel()
    expect(channel.port1).toBeInstanceOf(MessagePort)
    expect(channel.port2).toBeInstanceOf(MessagePort)
    const reply = new Promise((resolve) => channel.port2.on('message', resolve))
    channel.port1.postMessage('ping')
    expect(await reply).toBe('ping')
    // Node's BroadcastChannel is the global one; here it is that class, refusing a value that holds an uncloneable object.
    expect(new BroadcastChannel('worker-threads-test')).toBeInstanceOf(globalThis.BroadcastChannel)
  })
})
