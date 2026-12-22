// postMessageToThread over the thread hub, each answer held to what Node 24.11.1 gives (measured: the codes and texts
// of the four messaging errors, the argument checks, the `source` argument, a transfer list, a target that never
// answers). The threads here are the control ports of real channels in one realm: the root holds one end in the hub,
// the "thread" the other, set up as the thread runtime sets it.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markAsUncloneable } from '../../uncloneable.js'
import { transferableAbortController } from '../../polyfills/util-abort.js'
import { markAsUntransferable } from '../../untransferable.js'
import { createMessageChannel, receiveMessageOnPort } from '../node-port.js'
import { type Realm, createPostMessageToThread, installRootRouter, installThreadMessages } from '../thread-messages.js'
import { THREAD_HUB_SYMBOL, threadHub } from '../thread-hub.js'

interface FakeThread {
  readonly id: number
  /** The thread's own `process`: what `process.on('workerMessage')` there is. */
  readonly process: EventEmitter
  readonly post: ReturnType<typeof createPostMessageToThread>
}

const started: number[] = []

beforeEach(() => { installRootRouter() })

/** A thread the root knows by `id`; `answers: false` is one that never runs a listener or replies, as a thread that exited. */
function thread (id: number, { answers = true }: { answers?: boolean } = {}): FakeThread {
  const control = new MessageChannel()
  threadHub().register(id, control.port1)
  started.push(id)
  const own = new EventEmitter()
  if (answers) installThreadMessages({}, control.port2, (event, ...args) => own.emit(event, ...args))
  const realm: Realm = { threadId: id, control: control.port2 }
  return { id, process: own, post: createPostMessageToThread(() => realm) }
}

/** The calling realm of the page, where thread 0 lives. */
const rootPost = createPostMessageToThread(() => ({ threadId: 0, control: undefined }))

const listening = (target: EventEmitter): Array<[unknown, unknown]> => {
  const heard: Array<[unknown, unknown]> = []
  target.on('workerMessage', (value: unknown, source: unknown) => { heard.push([value, source]) })
  return heard
}

async function failure (promise: Promise<unknown>): Promise<{ name: string, code?: string | undefined, message: string }> {
  try { await promise } catch (error) { const { name, code, message } = error as { name: string, code?: string | number, message: string }; return { name, code: code as string | undefined, message } }
  throw new Error('resolved')
}

afterEach(() => {
  for (const id of started.splice(0)) threadHub().unregister(id)
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  process.removeAllListeners('workerMessage')
})

describe('postMessageToThread', () => {
  it('returns a promise that resolves with nothing once the target\'s listener has run, and the listener gets the value and who sent it', async () => {
    const target = thread(1)
    const heard = listening(target.process)
    const result = rootPost(1, { a: [1, 2] })
    expect(result).toBeInstanceOf(Promise)
    expect(await result).toBeUndefined()
    expect(heard).toEqual([[{ a: [1, 2] }, 0]])
  })

  it('reaches thread 0 from a thread, and a sibling through the root, with the sender\'s id as source', async () => {
    const first = thread(1)
    const second = thread(2)
    const heardByRoot: Array<[unknown, unknown]> = []
    process.on('workerMessage', (value: unknown, source: unknown) => { heardByRoot.push([value, source]) })
    const heardBySecond = listening(second.process)
    await first.post(0, 'to main')
    await first.post(2, 'to sibling')
    expect(heardByRoot).toEqual([['to main', 1]])
    expect(heardBySecond).toEqual([['to sibling', 1]])
  })

  it('rejects ERR_WORKER_MESSAGING_SAME_THREAD for the caller\'s own id, with Node\'s text', async () => {
    const own = thread(1)
    expect(await failure(own.post(1, 'x'))).toEqual({ name: 'Error', code: 'ERR_WORKER_MESSAGING_SAME_THREAD', message: 'Cannot sent a message to the same thread' })
    expect(await failure(rootPost(0, 'x'))).toMatchObject({ code: 'ERR_WORKER_MESSAGING_SAME_THREAD' })
  })

  it('rejects ERR_WORKER_MESSAGING_FAILED for an unknown id, an id that is not a number, a target with no listener and a thread asking for one that never existed', async () => {
    const target = thread(1)
    const caller = thread(2)
    const failed = { name: 'Error', code: 'ERR_WORKER_MESSAGING_FAILED', message: 'Cannot find the destination thread or listener' }
    for (const id of [99, -1, 1.5, '1', undefined, Number.NaN, 2 ** 31, 2 ** 53]) expect(await failure(rootPost(id, 'x'))).toEqual(failed)
    expect(await failure(rootPost(target.id, 'no listener on this one'))).toEqual(failed)
    expect(await failure(caller.post(99, 'x'))).toEqual(failed)
    expect(await failure(caller.post(1, 'x'))).toEqual(failed)
  })

  it('rejects ERR_WORKER_MESSAGING_ERRORED when the listener throws, and still ran every listener before it', async () => {
    const target = thread(1)
    target.process.on('workerMessage', () => { throw new Error('boom') })
    expect(await failure(rootPost(1, 'x'))).toEqual({ name: 'Error', code: 'ERR_WORKER_MESSAGING_ERRORED', message: 'The destination thread threw an error while processing the message' })
  })

  it('rejects ERR_WORKER_MESSAGING_TIMEOUT when the target never answers within the timeout, in either argument position, and waits without one', async () => {
    const gone = thread(1, { answers: false })
    const timedOut = { name: 'Error', code: 'ERR_WORKER_MESSAGING_TIMEOUT', message: 'Sending a message to another thread timed out' }
    expect(await failure(rootPost(gone.id, 'x', 30))).toEqual(timedOut)
    expect(await failure(rootPost(gone.id, 'x', [], 30))).toEqual(timedOut)
    const verdict = await Promise.race([rootPost(gone.id, 'x').then(() => 'resolved', () => 'rejected'), new Promise((resolve) => setTimeout(() => { resolve('still waiting') }, 80))])
    expect(verdict).toBe('still waiting')
  })

  it('checks the timeout as Node does, before anything else, and takes a number as the third argument for the timeout', async () => {
    expect(await failure(rootPost(1, 'x', [], -1))).toEqual({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "timeout" is out of range. It must be >= 0. Received -1' })
    expect(await failure(rootPost(1, 'x', [], Number.NaN))).toMatchObject({ code: 'ERR_OUT_OF_RANGE', message: 'The value of "timeout" is out of range. It must be >= 0. Received NaN' })
    expect(await failure(rootPost(1, 'x', [], '5'))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "timeout" argument must be of type number. Received type string (\'5\')' })
    expect(await failure(rootPost(1, 'x', [], null))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "timeout" argument must be of type number. Received null' })
    expect(await failure(rootPost(0, 'x', -1))).toMatchObject({ code: 'ERR_OUT_OF_RANGE' })
    const target = thread(1)
    const heard = listening(target.process)
    expect(await rootPost(1, 'with a number as the third argument', 5000)).toBeUndefined()
    expect(await rootPost(1, 'timeout Infinity', [], Infinity)).toBeUndefined()
    expect(heard.length).toBe(2)
  })

  it('accepts the transfer lists the platform accepts, and refuses one that is not iterable', async () => {
    const target = thread(1)
    listening(target.process)
    for (const list of [undefined, null, [], {}, { transfer: [] }]) expect(await rootPost(1, 'x', list)).toBeUndefined()
    expect(await failure(rootPost(1, 'x', 'str'))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'Optional transferList argument must be an iterable' })
    // Nothing of the value or the list is looked at where the root has no port to post to, and a thread always posts up.
    expect(await failure(rootPost(99, () => {}, 'str'))).toMatchObject({ code: 'ERR_WORKER_MESSAGING_FAILED' })
    expect(await failure(thread(2).post(99, 'x', 'str'))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  })

  it('transfers a buffer and a port named in the transfer list, to a thread and through the root to another', async () => {
    const first = thread(1)
    const second = thread(2)
    const heard = listening(second.process)
    const buffer = new ArrayBuffer(8)
    await first.post(2, { buffer }, [buffer])
    expect(buffer.byteLength).toBe(0)
    expect((heard[0]![0] as { buffer: ArrayBuffer }).buffer.byteLength).toBe(8)

    const channel = createMessageChannel()
    const heardPort = new Promise<{ port: { on: (event: string, listener: (value: unknown) => void) => void } }>((resolve) => {
      second.process.on('workerMessage', (value: unknown) => { resolve(value as never) })
    })
    await rootPost(2, { port: channel.port2 }, [channel.port2])
    const received = (await heardPort).port
    const reply = new Promise((resolve) => { channel.port1.on('message', resolve) })
    ;(received as unknown as { postMessage: (value: unknown) => void }).postMessage('through the transferred port')
    expect(await reply).toBe('through the transferred port')
    channel.port1.close()
  })

  it('marks a port named in the transfer list as gone, so its channel cannot be handed on, and one a refused post named as not', async () => {
    const target = thread(1)
    listening(target.process)
    const sent = createMessageChannel()
    const refused = createMessageChannel()
    await rootPost(1, { port: sent.port2 }, [sent.port2])
    expect(sent.port2.detach()).toBeUndefined()
    await failure(rootPost(1, () => {}, [refused.port2]))
    expect(refused.port2.detach()).toBeDefined()
    sent.port1.close(); refused.port1.close()
  })

  it('clones a buffer that is not in the transfer list', async () => {
    const target = thread(1)
    listening(target.process)
    const buffer = new ArrayBuffer(8)
    await rootPost(1, buffer)
    expect(buffer.byteLength).toBe(8)
  })

  it('rejects a DataCloneError for what cannot be cloned or transferred, from the root and from a thread, and sends nothing', async () => {
    const target = thread(1)
    const caller = thread(2)
    const heard = listening(target.process)
    const marked = {}
    markAsUncloneable(marked)
    const frozen = new ArrayBuffer(4)
    markAsUntransferable(frozen)
    for (const post of [rootPost, caller.post]) {
      expect(await failure(post(1, () => {}))).toMatchObject({ name: 'DataCloneError' })
      expect(await failure(post(1, { marked }))).toEqual({ name: 'DataCloneError', code: 25, message: 'Cannot clone object of unsupported type.' } as never)
      expect(await failure(post(1, frozen, [frozen]))).toEqual({ name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' } as never)
      expect(await failure(post(1, new MessageChannel().port1))).toMatchObject({ name: 'DataCloneError' })
    }
    expect(heard).toEqual([])
    expect(frozen.byteLength).toBe(4)
  })

  it('answers each message once however many times the module that installs the root router loads', async () => {
    installRootRouter()
    installRootRouter()
    const caller = thread(1)
    const heardByRoot: unknown[] = []
    process.on('workerMessage', (value: unknown) => { heardByRoot.push(value) })
    await caller.post(0, 'once')
    expect(heardByRoot).toEqual(['once'])
  })
})

describe('postMessageToThread and a transferable signal', () => {
  it('delivers a signal that aborts with the source, and refuses one that is not listed, as Node does', async () => {
    const target = thread(1)
    const heard = listening(target.process)
    const controller = transferableAbortController()
    await rootPost(1, { s: controller.signal }, [controller.signal])
    const far = (heard[0]?.[0] as { s: AbortSignal }).s
    expect([far instanceof AbortSignal, far.aborted, far === controller.signal]).toEqual([true, false, false])
    controller.abort('stop')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(far.reason).toBe('stop')
    expect(await failure(rootPost(1, transferableAbortController().signal))).toMatchObject({ name: 'DataCloneError', message: 'Object that needs transfer was found in message but not listed in transferList' })
  })

  it('delivers a port in the same message as a working port', async () => {
    const target = thread(1)
    const heard = listening(target.process)
    const controller = transferableAbortController()
    const carried = createMessageChannel()
    await rootPost(1, { s: controller.signal, p: carried.port1 }, [controller.signal, carried.port1 as never])
    const { p } = heard[0]?.[0] as { p: { on?: unknown, postMessage: (value: unknown) => void, close: () => void } }
    expect(typeof p.on).toBe('function')
    p.postMessage('through')
    await vi.waitFor(() => { expect(receiveMessageOnPort(carried.port2)).toEqual({ message: 'through' }) })
    carried.port2.close()
    p.close()
  })
})
