// A referenced `MessagePort` keeps its thread running however it reached the thread, as Node's does: in `workerData`,
// in a message, or made there. Each case runs the same thread body in Node and in the shim and compares whether the
// thread ended by itself.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import { MessageChannel } from '../../polyfills/worker-threads.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-port-liveness.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

interface Port { on: (event: string, listener: (value: never) => void) => unknown, off: (event: string, listener: (value: never) => void) => unknown, addEventListener: (type: string, listener: () => void) => unknown, onmessage: unknown, ref: () => unknown, unref: () => unknown, start: () => unknown, close: () => void }
type Channel = new () => { port1: Port, port2: Port }
type Body = (port: Port, Channel: Channel) => unknown

const DATA_BODIES: Array<[string, Body]> = [
  ['on', (p) => { p.on('message', () => {}) }],
  ['onmessage', (p) => { p.onmessage = () => {} }],
  ['addEventListener', (p) => { p.addEventListener('message', () => {}) }],
  ['nothing', () => {}],
  ['ref alone', (p) => { p.ref() }],
  ['start alone', (p) => { p.start() }],
  ['on then unref', (p) => { p.on('message', () => {}); p.unref() }],
  ['on, unref, ref', (p) => { p.on('message', () => {}); p.unref(); p.ref() }],
  ['unref then on', (p) => { p.unref(); p.on('message', () => {}) }],
  ['on then close', (p) => { p.on('message', () => {}); p.close() }],
  ['on then off', (p) => { const listener = (): void => {}; p.on('message', listener); p.off('message', listener) }],
  ['a channel of its own', (_, Channel) => { new Channel().port1.on('message', () => {}) }],
  ['a channel of its own whose twin closed', (_, Channel) => { const c = new Channel(); c.port1.on('message', () => {}); c.port2.close() }]
]

/** Whether the Worker ends by itself within a moment; one that does not is terminated. */
async function ends (worker: { on: (event: 'exit', listener: () => void) => unknown, terminate: () => unknown }): Promise<boolean> {
  let ended = false
  worker.on('exit', () => { ended = true })
  await new Promise((resolve) => setTimeout(resolve, 400))
  const byItself = ended
  await worker.terminate()
  return byItself
}

/** A thread running `body` in the shim, its global holding the thread's liveness as a real thread's does. */
function shimThread (body: (thread: WorkerThreadsGlobals) => void): void {
  threadModules.set(`${ORIGIN}/app.js`, (scope: ForkScope) => {
    const thread = scope as unknown as Record<symbol, unknown>
    ;(globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] = thread[FORK_LIVENESS_SYMBOL]
    body(thread[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals)
  })
}

describe('a port handed to a thread in workerData', () => {
  it.each(DATA_BODIES)('keeps it running or lets it end as Node\'s does: %s', async (_, body) => {
    const node = new nodeWorkerThreads.MessageChannel()
    const source = `const { workerData, MessageChannel } = require('worker_threads'); (${body.toString()})(workerData, MessageChannel)`
    const expected = await ends(new nodeWorkerThreads.Worker(source, { eval: true, workerData: node.port2, transferList: [node.port2] }))
    shimThread((thread) => { body(thread.workerData as Port, MessageChannel as unknown as Channel) })
    const channel = new nodeWorkerThreads.MessageChannel()
    const actual = await ends(new Worker('/app.js', { workerData: channel.port2, transferList: [channel.port2 as never] }))
    channel.port1.close()
    expect(actual).toBe(expected)
  })
})

describe('a port a thread receives in a message', () => {
  it('keeps it running while it listens, as Node\'s does', async () => {
    const source = "require('worker_threads').parentPort.once('message', (port) => { port.on('message', () => {}) })"
    const node = new nodeWorkerThreads.MessageChannel()
    const first = new nodeWorkerThreads.Worker(source, { eval: true })
    first.postMessage(node.port2, [node.port2])
    const expected = await ends(first)
    shimThread((thread) => {
      const parentPort = thread.parentPort as unknown as { once: (event: 'message', listener: (port: Port) => void) => void }
      parentPort.once('message', (port) => { port.on('message', () => {}) })
    })
    const channel = new nodeWorkerThreads.MessageChannel()
    const worker = new Worker('/app.js')
    worker.postMessage(channel.port2, [channel.port2 as never])
    const actual = await ends(worker)
    channel.port1.close()
    expect([expected, actual]).toEqual([false, false])
  })
})
