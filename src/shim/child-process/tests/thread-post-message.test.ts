// postMessageToThread between real `Worker`s: the hub files each thread's control port when the Worker starts it, the
// thread runtime's own end of that port runs the target's `workerMessage` listeners, and the root answers for thread 0
// and forwards between threads. Each in-process thread runs in the test's own realm (support/in-process-worker.ts), so a
// thread's call is made for its scope's realm, as the thread's own module would make it in a Worker.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { wrapPort } from '../../worker/node-port.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL, threadHub } from '../../worker/thread-hub.js'
import { markAsUncloneable } from '../../uncloneable.js'
import { markAsUntransferable } from '../../untransferable.js'
import { createPostMessageToThread, installRootRouter, realmOfScope } from '../../worker/thread-messages.js'
import { Worker } from '../thread.js'
import { threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-post-message.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  installRootRouter()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  process.removeAllListeners('workerMessage')
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

/** The page's own call: thread 0, no control port. */
const rootPost = createPostMessageToThread(() => realmOfScope(globalThis))

const processOf = (scope: ForkScope): { on: (event: string, listener: (...args: unknown[]) => void) => void } =>
  scope.process as unknown as { on: (event: string, listener: (...args: unknown[]) => void) => void }

/** A thread that keeps itself alive on its parentPort and records what its `workerMessage` listener gets. */
function listener (id: string, heard: unknown[][]): void {
  threadModules.set(`${ORIGIN}/${id}.js`, (scope) => {
    processOf(scope).on('workerMessage', (...args) => { heard.push(args) })
    ;(scope as unknown as { [WORKER_THREADS_SYMBOL]: { parentPort: { on: (event: string, listener: () => void) => void } } })[WORKER_THREADS_SYMBOL].parentPort.on('message', () => {})
  })
}

const online = async (worker: Worker): Promise<void> => { await new Promise((resolve) => worker.once('online', resolve)) }

describe('postMessageToThread between Workers', () => {
  it('delivers from the page to a thread\'s workerMessage listener with the page as source, and resolves after it ran', async () => {
    const heard: unknown[][] = []
    listener('target', heard)
    const worker = new Worker('/target.js')
    await online(worker)
    await vi.waitFor(async () => { expect(await rootPost(worker.threadId, { n: 1 })).toBeUndefined() })
    expect(heard[0]).toEqual([{ n: 1 }, 0])
    await worker.terminate()
  })

  it('delivers from a thread to the page, and from one thread to another through the page', async () => {
    const heardByPage: unknown[][] = []
    process.on('workerMessage', (...args: unknown[]) => { heardByPage.push(args) })
    const heardBySecond: unknown[][] = []
    listener('second', heardBySecond)
    const second = new Worker('/second.js')
    await online(second)
    const outcomes: unknown[] = []
    threadModules.set(`${ORIGIN}/first.js`, (scope) => {
      const post = createPostMessageToThread(() => realmOfScope(scope))
      const id = (scope as unknown as { [WORKER_THREADS_SYMBOL]: { threadId: number } })[WORKER_THREADS_SYMBOL].threadId
      void (async () => {
        outcomes.push(['to page', await post(0, `from ${id}`)])
        outcomes.push(['to sibling', await post(second.threadId, 'hello sibling')])
        outcomes.push(['to own id', await post(id, 'x').catch((error: { code: string }) => error.code)])
        outcomes.push(['to unknown', await post(999, 'x').catch((error: { code: string }) => error.code)])
      })()
      ;(scope as unknown as { [WORKER_THREADS_SYMBOL]: { parentPort: { on: (event: string, listener: () => void) => void } } })[WORKER_THREADS_SYMBOL].parentPort.on('message', () => {})
    })
    const first = new Worker('/first.js')
    await vi.waitFor(() => { expect(outcomes).toHaveLength(4) })
    expect(outcomes).toEqual([['to page', undefined], ['to sibling', undefined], ['to own id', 'ERR_WORKER_MESSAGING_SAME_THREAD'], ['to unknown', 'ERR_WORKER_MESSAGING_FAILED']])
    expect(heardByPage).toEqual([[`from ${first.threadId}`, first.threadId]])
    expect(heardBySecond).toEqual([['hello sibling', first.threadId]])
    await first.terminate()
    await second.terminate()
  })

  it('finds no listener once the target thread has ended', async () => {
    const heard: unknown[][] = []
    listener('target', heard)
    const worker = new Worker('/target.js')
    await online(worker)
    await vi.waitFor(async () => { expect(await rootPost(worker.threadId, 'x')).toBeUndefined() })
    await worker.terminate()
    await vi.waitFor(async () => { await expect(rootPost(worker.threadId, 'y')).rejects.toMatchObject({ code: 'ERR_WORKER_MESSAGING_FAILED' }) })
  })

  it('does not keep a thread alive for a workerMessage listener, as in Node', async () => {
    threadModules.set(`${ORIGIN}/idle.js`, (scope) => { processOf(scope).on('workerMessage', () => {}) })
    const worker = new Worker('/idle.js')
    expect(await new Promise((resolve) => worker.once('exit', resolve))).toBe(0)
  })
})

describe('Worker#postMessage and the marks', () => {
  it('refuses a value that holds an uncloneable object and a transfer list that names an untransferable one, as Node does, and posts nothing', async () => {
    const heard: unknown[] = []
    threadModules.set(`${ORIGIN}/marks.js`, (scope) => {
      const { parentPort } = (scope as unknown as { [WORKER_THREADS_SYMBOL]: { parentPort: { on: (event: string, listener: (value: unknown) => void) => void } } })[WORKER_THREADS_SYMBOL]
      parentPort.on('message', (value) => { heard.push(value) })
    })
    const worker = new Worker('/marks.js')
    const uncloneable = {}
    markAsUncloneable(uncloneable)
    const untransferable = new ArrayBuffer(8)
    markAsUntransferable(untransferable)
    expect(() => { worker.postMessage({ inside: uncloneable }) }).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25, message: 'Cannot clone object of unsupported type.' }))
    expect(() => { worker.postMessage(untransferable, [untransferable]) }).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' }))
    expect(untransferable.byteLength).toBe(8)
    worker.postMessage('fine')
    await vi.waitFor(() => { expect(heard).toEqual(['fine']) })
    await worker.terminate()
  })

  it('refuses workerData that holds an uncloneable object from the constructor, also in a container that holds a port, and starts no thread', () => {
    threadModules.set(`${ORIGIN}/marked-data.js`, () => {})
    const uncloneable = {}
    markAsUncloneable(uncloneable)
    const refused = expect.objectContaining({ name: 'DataCloneError', code: 25, message: 'Cannot clone object of unsupported type.' })
    expect(() => new Worker('/marked-data.js', { workerData: { inside: [uncloneable] } })).toThrow(refused)
    const { port2 } = new MessageChannel()
    const container = { port: wrapPort(port2), inside: uncloneable }
    expect(() => new Worker('/marked-data.js', { workerData: { container }, transferList: [port2] })).toThrow(refused)
    expect(workers).toHaveLength(0)
  })

  it('refuses a transferList from the constructor that names an untransferable object, and starts no thread', () => {
    threadModules.set(`${ORIGIN}/marked-transfer.js`, () => {})
    const untransferable = new ArrayBuffer(8)
    markAsUntransferable(untransferable)
    expect(() => new Worker('/marked-transfer.js', { workerData: untransferable, transferList: [untransferable] })).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' }))
    expect(untransferable.byteLength).toBe(8)
    expect(workers).toHaveLength(0)
  })
})
