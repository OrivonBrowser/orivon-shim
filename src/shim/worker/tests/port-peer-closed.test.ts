// A port whose other end has closed keeps what had reached it and stays open until it is started and has delivered it:
// Node delivers 'a', 'b', 'c' and then emits 'close' to a listener that arrives 50 ms after the other end posted three
// messages and closed, reads them with `receiveMessageOnPort`, and hands the port on with them. A port nobody has
// started is never closed for it (a close listener alone does not start it). Each case runs Node's own answer beside the
// shim's, for a pair made in this realm (`createMessageChannel`), for a web port the wrapper adopted (a thread's end,
// where the platform's own `close` is what says the other end is gone) and across a thread.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

interface Listenable { on: (event: string, listener: (...args: any[]) => void) => unknown }

/** Listens for messages and 'close' on `port` and returns what it hears, in order. */
function listen (port: Listenable): unknown[] {
  const heard: unknown[] = []
  port.on('message', (value: unknown) => heard.push(value))
  port.on('close', () => heard.push('close'))
  return heard
}

/** What `receiveMessageOnPort` answers `count` times in a row, in a shape both Node's answer and the shim's share. */
function readAll (read: () => { message: unknown } | undefined, count: number): unknown[] {
  return Array.from({ length: count }, () => read()?.message ?? 'nothing')
}

const post3AndClose = (port: { postMessage: (value: unknown) => void, close: () => void }): void => {
  port.postMessage('a'); port.postMessage('b'); port.postMessage('c')
  port.close()
}

describe('a pair made in this realm whose other end posted three messages and closed', () => {
  it('delivers all three and then closes, to a listener that arrives later, as Node does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    post3AndClose(node.port2)
    await sleep(50)
    const heardByNode = listen(node.port1)
    await sleep(50)
    expect(heardByNode).toEqual(['a', 'b', 'c', 'close'])

    const { port1, port2 } = createMessageChannel()
    post3AndClose(port2)
    await sleep(50)
    const heard = listen(port1)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })

  it('delivers all three and then closes to a listener that was there first', async () => {
    const { port1, port2 } = createMessageChannel()
    const heard = listen(port1)
    post3AndClose(port2)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })

  it('reads them with receiveMessageOnPort and closes behind the last one, though nobody started the port, as Node does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    post3AndClose(node.port2)
    await sleep(50)
    let nodeClosed = false
    node.port1.on('close', () => { nodeClosed = true })
    expect(readAll(() => nodeWorkerThreads.receiveMessageOnPort(node.port1), 2)).toEqual(['a', 'b'])
    await sleep(50)
    expect(nodeClosed).toBe(false)
    expect(readAll(() => nodeWorkerThreads.receiveMessageOnPort(node.port1), 2)).toEqual(['c', 'nothing'])
    await sleep(50)
    expect(nodeClosed).toBe(true)

    const { port1, port2 } = createMessageChannel()
    post3AndClose(port2)
    await sleep(50)
    let closed = false
    port1.on('close', () => { closed = true })
    expect(readAll(() => receiveMessageOnPort(port1), 2)).toEqual(['a', 'b'])
    await sleep(50)
    expect(closed).toBe(false)
    expect(readAll(() => receiveMessageOnPort(port1), 2)).toEqual(['c', 'nothing'])
    await sleep(50)
    expect(closed).toBe(true)
  })

  it('keeps an unstarted port open for a close listener alone while a message is unread, and closes it at once when none is, as Node does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    node.port2.postMessage('a'); node.port2.close()
    let nodeClosed = false
    node.port1.on('close', () => { nodeClosed = true })
    await sleep(50)
    expect(nodeClosed).toBe(false)
    expect(nodeWorkerThreads.receiveMessageOnPort(node.port1)).toEqual({ message: 'a' })
    expect(() => { node.port1.postMessage('x') }).not.toThrow()
    const nodeEmpty = new nodeWorkerThreads.MessageChannel()
    let nodeEmptyClosed = false
    nodeEmpty.port1.on('close', () => { nodeEmptyClosed = true })
    nodeEmpty.port2.close()
    await sleep(50)
    expect(nodeEmptyClosed).toBe(true)

    const { port1, port2 } = createMessageChannel()
    port2.postMessage('a'); port2.close()
    let closed = false
    port1.on('close', () => { closed = true })
    await sleep(50)
    expect(closed).toBe(false)
    expect(receiveMessageOnPort(port1)).toEqual({ message: 'a' })
    expect(() => { port1.postMessage('x') }).not.toThrow()
    const empty = createMessageChannel()
    let emptyClosed = false
    empty.port1.on('close', () => { emptyClosed = true })
    empty.port2.close()
    await sleep(50)
    expect(emptyClosed).toBe(true)
  })

  it('hands them on with the port: the next owner hears all three and the close, as Node\'s does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    post3AndClose(node.port2)
    await sleep(50)
    const nodeCarrier = new nodeWorkerThreads.MessageChannel()
    nodeCarrier.port1.postMessage({ p: node.port1 }, [node.port1])
    const nodeNext = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    const heardByNode = listen(nodeNext.p)
    await sleep(50)
    expect(heardByNode).toEqual(['a', 'b', 'c', 'close'])
    nodeCarrier.port1.close()

    const { port1, port2 } = createMessageChannel()
    post3AndClose(port2)
    await sleep(50)
    const raw = port1.rawPort()
    const next = wrapPort(structuredClone(raw, { transfer: [raw] }))
    const heard = listen(next)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })

  it('hands them on to a new wrapper of the same channel (detach), whether the wrapper is started at once or later', async () => {
    for (const startAfter of [0, 50]) {
      const { port1, port2 } = createMessageChannel()
      post3AndClose(port2)
      await sleep(startAfter === 0 ? 0 : 50)
      const moved = port1.detach()
      expect(moved).toBeDefined()
      if (moved === undefined) return
      await sleep(startAfter)
      const heard = listen(moved)
      await sleep(50)
      expect(heard).toEqual(['a', 'b', 'c', 'close'])
    }
  })
})

describe('a web port the wrapper adopted, whose other end posted three messages and closed', () => {
  it('delivers all three and then closes to a listener that arrives later', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapper = wrapPort(native.port1 as unknown as MessagePort)
    post3AndClose(native.port2)
    await sleep(50)
    const heard = listen(wrapper)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })

  it('keeps what receiveMessageOnPort took from the platform, and delivers it, then closes, to a listener that arrives after the platform said the other end closed', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapper = wrapPort(native.port1 as unknown as MessagePort)
    let closedEarly = false
    wrapper.on('close', () => { closedEarly = true })
    // The first call starts the reading and answers nothing yet (worker/README.md, the receiveMessageOnPort row).
    expect(receiveMessageOnPort(wrapper)).toBeUndefined()
    post3AndClose(native.port2)
    await sleep(50)
    expect(closedEarly).toBe(false)
    expect(receiveMessageOnPort(wrapper)).toEqual({ message: 'a' })
    const heard = listen(wrapper)
    await sleep(50)
    expect(heard).toEqual(['b', 'c', 'close'])
  })

  it('hands the port on with what the platform still held, and closes the wrapper only when a listener starts it', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapper = wrapPort(native.port1 as unknown as MessagePort)
    post3AndClose(native.port2)
    await sleep(50)
    const raw = wrapper.rawPort()
    const next = wrapPort(structuredClone(raw, { transfer: [raw] }))
    const heard = listen(next)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })
})

describe('a thread that posts three messages and closes its end', () => {
  const ORIGIN = 'https://port-peer-closed.test'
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

  /** Starts a thread that posts 'a', 'b', 'c' on the end it was given, closes it and ends; the page's end is wrapped and nobody listens to it. */
  async function afterThread (): Promise<ReturnType<typeof wrapPort>> {
    threadModules.set(`${ORIGIN}/poster.js`, (scope) => {
      const slot = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
      const port = (slot.workerData as { port: { postMessage: (value: unknown) => void, close: () => void } }).port
      post3AndClose(port)
      slot.parentPort.close()
    })
    const channel = new nodeWorkerThreads.MessageChannel()
    const page = wrapPort(channel.port1 as unknown as MessagePort)
    const worker = new Worker('/poster.js', { workerData: { port: channel.port2 }, transferList: [channel.port2 as never] })
    await new Promise((resolve) => worker.once('exit', resolve))
    await sleep(100)
    return page
  }

  it('leaves all three, and the close, for a listener that arrives later', async () => {
    const page = await afterThread()
    const heard = listen(page)
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })

  it('leaves all three for receiveMessageOnPort, the first call starting the reading', async () => {
    const page = await afterThread()
    expect(receiveMessageOnPort(page)).toBeUndefined()
    await sleep(50)
    expect(readAll(() => receiveMessageOnPort(page), 4)).toEqual(['a', 'b', 'c', 'nothing'])
  })

  it('leaves all three for the next owner of the port', async () => {
    const page = await afterThread()
    const raw = page.rawPort()
    const heard = listen(wrapPort(structuredClone(raw, { transfer: [raw] })))
    await sleep(50)
    expect(heard).toEqual(['a', 'b', 'c', 'close'])
  })
})
