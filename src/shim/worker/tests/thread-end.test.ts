// A thread's 'exit' comes after every message it posted, as Node's does: each case runs the same thread body in Node
// and in the shim and compares the order of the events the Worker tells, where Node promises one.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'
import { ThreadEnd } from '../thread-end.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-end.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

interface Port { postMessage: (value: unknown) => void, close: () => void }
type Body = (port: Port, exit: (code: number) => never) => void

interface Watched { on: (event: string, listener: (value: never) => void) => unknown }

async function events (worker: Watched): Promise<string[]> {
  const seen: string[] = []
  return await new Promise((resolve) => {
    worker.on('message', (value) => { seen.push(`message ${String(value)}`) })
    worker.on('error', (error: Error) => { seen.push(`error ${error.message}`) })
    worker.on('exit', (code) => { seen.push(`exit ${String(code)}`); resolve(seen) })
  })
}

const inNode = async (body: Body): Promise<string[]> =>
  await events(new nodeWorkerThreads.Worker(`(${body.toString()})(require('worker_threads').parentPort, process.exit)`, { eval: true }) as unknown as Watched)

async function inShim (body: Body): Promise<string[]> {
  threadModules.set(`${ORIGIN}/app.js`, (scope: ForkScope) => {
    const { parentPort } = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
    body(parentPort as unknown as Port, (scope.process as unknown as { exit: (code: number) => never }).exit)
  })
  return await events(new Worker('/app.js') as unknown as Watched)
}

const BODIES: Array<[string, Body]> = [
  ['a thread that ends on its own', (port) => { for (let at = 0; at < 50; at++) port.postMessage(at) }],
  ['process.exit right after posting', (port, exit) => { port.postMessage('result'); port.postMessage('last'); exit(3) }],
  ['parentPort.close() right after posting', (port) => { port.postMessage('result'); port.close() }],
  ['a thread that posts nothing', () => {}]
]

const THROWS_AFTER_POSTING: Body = (port) => { port.postMessage(1); port.postMessage(2); throw new Error('boom') }

describe('the order of a Worker\'s last messages and its exit', () => {
  it.each(BODIES)('is Node\'s for %s', async (_name, body) => {
    expect(await inShim(body)).toEqual(await inNode(body))
  })

  // Node promises no order between an uncaught error and the messages posted before it: only that 'exit' is last.
  it('is the messages, the error and the exit for an uncaught error after posting', async () => {
    const told = ['message 1', 'message 2', 'error boom', 'exit 1']
    expect(await inShim(THROWS_AFTER_POSTING)).toEqual(told)
    const node = await inNode(THROWS_AFTER_POSTING)
    expect([...node].sort()).toEqual([...told].sort())
    expect(node.at(-1)).toBe('exit 1')
  })

  it('reports a terminated thread\'s exit without waiting for a mark', async () => {
    threadModules.set(`${ORIGIN}/app.js`, (scope: ForkScope) => {
      const { parentPort } = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
      parentPort.postMessage('up')
      parentPort.on('message', () => {})
    })
    const worker = new Worker('/app.js')
    const seen = events(worker as unknown as Watched)
    worker.once('message', () => { void worker.terminate() })
    expect(await seen).toEqual(['message up', 'exit 1'])
  })
})

describe('waiting for the end mark', () => {
  const setup = (): { end: ThreadEnd, delivered: unknown[], closePort: () => void, finish: ReturnType<typeof vi.fn<() => void>> } => {
    let closed: () => void = () => {}
    const delivered: unknown[] = []
    const end = new ThreadEnd({ on: (_, listener) => { closed = listener }, takeMessage: () => undefined }, (message) => { delivered.push(message) })
    return { end, delivered, closePort: () => { closed() }, finish: vi.fn<() => void>() }
  }

  it('does not wait the quiet second for a runtime that announced none, only for what was already sent', async () => {
    const { end, finish } = setup()
    end.wait(finish)
    await vi.waitFor(() => { expect(finish).toHaveBeenCalledOnce() }, { timeout: 500 })
  })

  it('reports the exit after a quiet second when an announced mark never comes, each message starting the second again', () => {
    vi.useFakeTimers()
    const { end, delivered, finish } = setup()
    end.announced = true
    end.wait(finish)
    vi.advanceTimersByTime(900)
    end.receive('late')
    vi.advanceTimersByTime(900)
    expect(finish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(finish).toHaveBeenCalledOnce()
    expect(delivered).toEqual(['late'])
  })

  it('delivers what reached the port and was not read before it finishes, the mark left out', async () => {
    const unread: unknown[] = []
    const order: unknown[] = []
    const end = new ThreadEnd({ on: () => {}, takeMessage: () => unread.length === 0 ? undefined : { message: unread.shift() } }, (message) => { order.push(message) })
    unread.push('one', { 'orivon:thread-end': end.token }, 'two')
    end.wait(() => { order.push('exit') })
    await vi.waitFor(() => { expect(order).toContain('exit') })
    expect(order).toEqual(['one', 'two', 'exit'])
  })

  it('stops waiting when the port closes, and never delivers the mark', () => {
    const { end, delivered, closePort, finish } = setup()
    end.announced = true
    end.wait(finish)
    end.receive({ 'orivon:thread-end': 'another thread\'s' })
    closePort()
    end.receive({ 'orivon:thread-end': end.token })
    expect(finish).toHaveBeenCalledOnce()
    expect(delivered).toEqual([{ 'orivon:thread-end': 'another thread\'s' }])
  })
})
