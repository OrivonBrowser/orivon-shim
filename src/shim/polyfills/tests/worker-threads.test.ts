// The `worker_threads` module target: importing it succeeds, what is true on the page answers truly, and what needs a
// nested thread refuses by name when used.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import workerThreads, { receiveMessageOnPort as namespaceReceive,
  BroadcastChannel, MessageChannel, MessagePort, Worker, getEnvironmentData, isMainThread, isMarkedAsUntransferable,
  markAsUntransferable, parentPort, setEnvironmentData, threadId, workerData
} from '../worker-threads.js'

const refusal = (api: string, reason: string): unknown => expect.objectContaining({ name: 'OrivonShimError', api, reason })

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
})

describe('worker_threads', () => {
  it('answers as Node\'s main thread does, with none of the registered symbol a thread sets', () => {
    expect([isMainThread, threadId, parentPort, workerData]).toEqual([true, 0, null, null])
    expect(workerThreads.parentPort).toBeNull()
    expect(workerThreads.SHARE_ENV).toBe(Symbol.for('nodejs.worker_threads.SHARE_ENV'))
  })

  it('reads isMainThread, threadId, parentPort and workerData off the registered symbol a thread sets before this module evaluates', async () => {
    const fakePort = { fake: true }
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 3, workerData: { size: 4 }, parentPort: fakePort, resourceLimits: { maxOldGenerationSizeMb: 16 } }
    vi.resetModules()
    const reloaded = await import('../worker-threads.js')
    expect(reloaded.isMainThread).toBe(false)
    expect(reloaded.threadId).toBe(3)
    expect(reloaded.workerData).toEqual({ size: 4 })
    expect(reloaded.parentPort).toBe(fakePort)
    expect(reloaded.resourceLimits).toEqual({ maxOldGenerationSizeMb: 16 })
    vi.resetModules()
  })

  it('keeps environment data, and forgets a key set to undefined', () => {
    setEnvironmentData('pool', { size: 4 })
    expect(getEnvironmentData('pool')).toEqual({ size: 4 })
    setEnvironmentData('pool', undefined)
    expect(getEnvironmentData('pool')).toBeUndefined()
  })

  it('marks an object untransferable', () => {
    const buffer = new ArrayBuffer(8)
    expect(isMarkedAsUntransferable(buffer)).toBe(false)
    markAsUntransferable(buffer)
    expect(isMarkedAsUntransferable(buffer)).toBe(true)
    expect(isMarkedAsUntransferable(1)).toBe(false)
  })

  it('checks a Worker\'s arguments as Node does, in the main thread and in a thread alike (eval and nested threads are no longer refused), and refuses a member it lacks when called', () => {
    expect(() => new Worker(5 as never, { eval: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => new Worker('foo.js')).toThrow(expect.objectContaining({ code: 'ERR_WORKER_PATH' }))
    ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = { threadId: 1, workerData: null, parentPort: null, resourceLimits: {} }
    expect(() => new Worker('foo.js')).toThrow(expect.objectContaining({ code: 'ERR_WORKER_PATH' }))
    delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
    const { moveMessagePortToContext } = workerThreads as unknown as { moveMessagePortToContext: () => unknown }
    expect(() => moveMessagePortToContext()).toThrow(refusal('worker_threads.moveMessagePortToContext', 'unimplemented'))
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
