// `worker_threads.postMessageToThread`: a message from one thread to another, over the control ports of the thread hub
// (./thread-hub.ts), answered when the target's `process.on('workerMessage', ...)` listeners have run.
//
// The root realm (the page, or a forked child's main: thread 0) holds the control port of every thread. A thread
// reaches the root over the control port it was started with, and the root forwards to the target's port, so a message
// between two threads takes two hops, as Node's takes them through the main thread. The reply is a verdict posted on a
// port that travels with the message and goes straight back to the caller from whoever ran the listeners.
//
// The registered symbols below hold what each realm needs, so every bundle's copy of this module in one realm shares it.

import { codedError } from '../node-errors.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { refuseUncloneable } from '../uncloneable.js'
import { refuseUntransferable } from '../untransferable.js'
import { transferredAway, unwrapPorts, unwrapTransferred } from './node-port.js'
import { wrapPortsDeep } from './deep-ports.js'
import { carrySignals } from './signal-transfer.js'
import { threadHub } from './thread-hub.js'
import { WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from './symbols.js'

/** Where a thread keeps the control port its messages leave by, set by `installThreadMessages`. */
const THREAD_MESSAGES_SYMBOL = Symbol.for('orivon.worker.thread-messages')
/** Set on a hub once the root realm answers the messages threads post up through it. */
const ROOT_ROUTER_SYMBOL = Symbol.for('orivon.worker.thread-messages-root')

type Verdict = 'delivered' | 'no-listener' | 'listener-error'

interface WorkerMessage {
  readonly type: 'worker-message'
  readonly source: number
  readonly target: unknown
  readonly value: unknown
  /** The ports and buffers named in the caller's transfer list, which travel again with the message each hop. */
  readonly transfer: readonly Transferable[]
  /** Where the verdict goes: its own port, since the hops in between never wait for it. */
  readonly ack: MessagePort
}

/** What the realm that runs a call knows about itself. */
export interface Realm {
  readonly threadId: number
  /** A thread's way up to the root; absent in the root. */
  readonly control: MessagePort | undefined
}

type Emit = (event: string, ...args: unknown[]) => boolean

const slotsOf = (scope: object): Record<symbol, unknown> => scope as unknown as Record<symbol, unknown>

/** What the realm of `scope` (a thread's global scope, or the page's) knows about itself. */
export function realmOfScope (scope: object): Realm {
  const thread = slotsOf(scope)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals | undefined
  const slot = slotsOf(scope)[THREAD_MESSAGES_SYMBOL] as { control: MessagePort | undefined } | undefined
  return { threadId: thread?.threadId ?? 0, control: slot?.control }
}

const currentRealm = (): Realm => realmOfScope(globalThis)

/** This realm's own `process`, whose listeners a delivered message reaches. */
function ownEmit (event: string, ...args: unknown[]): boolean {
  const own = (globalThis as { process?: { emit?: Emit } }).process
  return own?.emit?.(event, ...args) ?? false
}

/** The caller closes its end when it has the verdict, which closes this one. */
function answer (ack: MessagePort, verdict: Verdict): void {
  ack.postMessage(verdict)
}

/** Runs the target's `workerMessage` listeners, as Node does: one that throws is a verdict, not an error here. */
function deliver (message: WorkerMessage, emit: Emit, wrap: (value: unknown) => unknown = wrapPortsDeep): void {
  let verdict: Verdict = 'no-listener'
  try {
    if (emit('workerMessage', wrap(message.value), message.source)) verdict = 'delivered'
  } catch {
    verdict = 'listener-error'
  }
  answer(message.ack, verdict)
}

function isWorkerMessage (value: unknown): value is WorkerMessage {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'worker-message'
}

/** The port the root holds to thread `target`; none for a thread it does not know, or an id that is not a thread's number. */
function portTo (target: unknown): MessagePort | undefined {
  return typeof target === 'number' ? threadHub().portOf(target) : undefined
}

/** What the root's `postMessage` to a thread carries: the verdict port goes with the buffers and ports the caller named. */
function carriedBy (message: WorkerMessage): Transferable[] {
  return [message.ack, ...message.transfer]
}

/** Sends a message a thread posted up on to thread `target`, which the root's registry names; no port, or a port that took nothing, is no listener to find. */
function forward (message: WorkerMessage): void {
  const port = portTo(message.target)
  if (port === undefined) { answer(message.ack, 'no-listener'); return }
  try {
    port.postMessage(message, carriedBy(message))
  } catch {
    answer(message.ack, 'no-listener')
  }
}

/** What the root does with a message a thread posted up: run it here for thread 0, send it on for any other. */
function routeFromThread (message: WorkerMessage): void {
  if (message.target === 0) deliver(message, ownEmit)
  else forward(message)
}

/** The root answers the messages threads post up. Idempotent for a hub, whichever bundle's copy asks. */
export function installRootRouter (): void {
  const hub = threadHub()
  const marks = hub as unknown as Record<symbol, unknown>
  if (marks[ROOT_ROUTER_SYMBOL] === true) return
  marks[ROOT_ROUTER_SYMBOL] = true
  hub.onControl((_id, message) => { if (isWorkerMessage(message)) routeFromThread(message) })
}

/** Called by the thread runtime before the thread's module loads: its listeners get what the root sends down `control`, and its own calls leave by it. */
export function installThreadMessages (scope: object, control: MessagePort | undefined, emit: Emit): void {
  slotsOf(scope)[THREAD_MESSAGES_SYMBOL] = { control }
  if (control === undefined) return
  // The ports in the value are wrapped by the copy the thread's own `worker_threads` runs on, once one has loaded.
  const wrap = (value: unknown): unknown => ((slotsOf(scope)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals | undefined)?.ports?.wrapPortsDeep ?? wrapPortsDeep)(value)
  control.addEventListener('message', (event) => {
    const message = (event as MessageEvent).data as unknown
    if (isWorkerMessage(message)) deliver(message, emit, wrap)
  })
  control.start?.()
  // A started port keeps a Node process open; this one is not what a thread is waiting for.
  ;(control as { unref?: () => void }).unref?.()
}

/** Node's `validateNumber(value, name, 0)`. */
function validateTimeout (value: unknown): void {
  if (typeof value !== 'number') throw invalidArgType('timeout', 'of type number', value)
  if (value < 0 || Number.isNaN(value)) throw outOfRangeError('timeout', '>= 0', value)
}

/** The transfer list as the platform's `postMessage` reads it: an array, an iterable, or `{ transfer }`; nothing for `undefined`, `null` or an object that is none of those. */
function transferItems (transferList: unknown): unknown[] {
  if (transferList === undefined || transferList === null) return []
  if (Array.isArray(transferList)) return transferList
  if (typeof transferList === 'object') {
    const iterator = (transferList as { [Symbol.iterator]?: unknown })[Symbol.iterator]
    if (typeof iterator === 'function') return [...(transferList as Iterable<unknown>)]
    return transferItems((transferList as { transfer?: unknown }).transfer)
  }
  throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Optional transferList argument must be an iterable')
}

const MAX_TIMER = 2 ** 31 - 1

const failed = (): Error => codedError(Error, 'ERR_WORKER_MESSAGING_FAILED', 'Cannot find the destination thread or listener')

/** Node's `postMessageToThread(threadId, value[, transferList][, timeout])`, made for the realm `realm()` names each call. */
export function createPostMessageToThread (realm: () => Realm = currentRealm): (threadId: unknown, value: unknown, transferList?: unknown, timeout?: unknown) => Promise<void> {
  return async function postMessageToThread (threadId, value, transferList, timeout) {
    if (typeof transferList === 'number' && timeout === undefined) { timeout = transferList; transferList = [] }
    if (timeout !== undefined) validateTimeout(timeout)
    const here = realm()
    if (threadId === here.threadId) throw codedError(Error, 'ERR_WORKER_MESSAGING_SAME_THREAD', 'Cannot sent a message to the same thread')

    const channel = new MessageChannel()
    let timer: ReturnType<typeof setTimeout> | undefined
    const verdict = new Promise<Verdict | 'timed-out'>((resolve) => {
      channel.port1.onmessage = (event: MessageEvent) => { resolve(event.data as Verdict) }
      // A timer holds at most 2**31 - 1 ms; a longer wait is, in practice, no wait limit.
      if (typeof timeout === 'number' && timeout <= MAX_TIMER) timer = setTimeout(() => { resolve('timed-out') }, timeout)
    })
    const settle = (): void => { if (timer !== undefined) clearTimeout(timer); channel.port1.close() }
    try {
      // Where the message goes first: the root for a thread, the target's own port for the root. The root with no such
      // port has nothing to post, so, as in Node, nothing about the value or the transfer list is looked at.
      const port = here.control ?? (here.threadId === 0 ? portTo(threadId) : undefined)
      if (port === undefined) {
        answer(channel.port2, 'no-listener')
      } else {
        const list = transferItems(transferList)
        refuseUntransferable(list)
        refuseUncloneable(value)
        const signals = carrySignals(value, list)
        const transfer = signals.list.map(unwrapTransferred) as Transferable[]
        const message: WorkerMessage = { type: 'worker-message', source: here.threadId, target: threadId, value: unwrapPorts(signals.value), transfer, ack: channel.port2 }
        port.postMessage(message, carriedBy(message))
        signals.commit()
        transferredAway(list)
      }
    } catch (error) {
      settle()
      throw error
    }
    const result = await verdict
    settle()
    if (result === 'timed-out') throw codedError(Error, 'ERR_WORKER_MESSAGING_TIMEOUT', 'Sending a message to another thread timed out')
    if (result === 'no-listener') throw failed()
    if (result === 'listener-error') throw codedError(Error, 'ERR_WORKER_MESSAGING_ERRORED', 'The destination thread threw an error while processing the message')
  }
}
