// `worker_threads` module target (module-map.ts): a thread is a child
// Worker from the same blob runtime child_process.fork uses (Worker,
// ../child-process/thread.ts), started over its own MessageChannel.
// isMainThread/threadId/threadName/parentPort/workerData/resourceLimits read the
// registered symbol runtime-thread.ts sets before importing the app module
// that evaluates this file, so every bundle's copy of this polyfill agrees
// with the thread it is actually running in.

import { reviveEventKeys, withCarriedKeys } from '../worker/key-transfer.js'
import { Worker } from '../child-process/thread.js'
// Registers how a `KeyObject` that arrives in a message is made, before `workerData` is read below.
import './crypto-key-object.js'
import { markAsUncloneable, refuseUncloneable } from '../uncloneable.js'
import { isMarkedAsUntransferable, markAsUntransferable } from '../untransferable.js'
import { environmentDataOf } from '../worker/environment-data.js'
import { NodeMessagePort, createMessageChannel, enableSynchronousPorts, receiveMessageOnPort, wrapPort } from '../worker/node-port.js'
import { wrapPortsDeep } from '../worker/deep-ports.js'
import type { ThreadResourceLimits } from '../worker/protocol.js'
import { createPostMessageToThread, installRootRouter } from '../worker/thread-messages.js'
import type { Liveness } from '../worker/liveness.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../worker/symbols.js'
import { nodeModule } from './module-proxy.js'
import { moveMessagePortToContext } from './vm-port.js'
import { lockManager } from './worker-locks.js'
// The page's `BroadcastChannel`, which this module's extends, gets Node's `ref` and `unref`.
import '../node-globals/ports.js'
import { framedBroadcastChannel } from '../worker/framed-broadcast-channel.js'
import { pinNames } from '../pin-names.js'

const registered = (globalThis as unknown as Record<symbol, WorkerThreadsGlobals | undefined>)[WORKER_THREADS_SYMBOL]
// The copy the runtime imports for a run-time `require`, ahead of the thread's own module, leaves the thread's ports to
// the copy that module is bundled with: it claims nothing and reads them only when `require`'s answer is asked for one.
const deferred = registered?.deferPorts === true
// This copy of the package is the one the thread's code runs on: every port the runtime hands it is wrapped by this
// copy's node-port.ts, so `parentPort` is this `MessagePort`. The first copy to load decides; a thread has no more.
if (registered !== undefined && !deferred) registered.ports ??= { wrapPort, wrapPortsDeep }
// A realm that has this module can ask for a message while its thread is blocked: its ports take shared memory with them
// (../worker/port-mailbox.ts), set before any port is made or read.
enableSynchronousPorts()

export { Worker }
export const threadId = registered?.threadId ?? 0
export const isMainThread = registered === undefined
export const isInternalThread = false
// `''` on the page and in a forked child, the thread's `name` option (or `WorkerThread`) in a thread.
export const threadName = registered?.name ?? ''
export const parentPort = deferred ? null : registered?.parentPort ?? null
// `null` on the main thread; in a thread what the parent sent, `undefined` when it sent none, as Node's.
export const workerData = registered === undefined || deferred ? null : registered.workerData
export const resourceLimits: Partial<ThreadResourceLimits> = registered === undefined ? {} : { ...registered.resourceLimits }
export const locks = lockManager()
export const SHARE_ENV = Symbol.for('nodejs.worker_threads.SHARE_ENV')

export function getEnvironmentData (key: unknown): unknown {
  return environmentDataOf().get(key)
}

export function setEnvironmentData (key: unknown, value: unknown): void {
  if (value === undefined) environmentDataOf().delete(key)
  else environmentDataOf().set(key, value)
}

export { isMarkedAsUntransferable, markAsUntransferable, markAsUncloneable, receiveMessageOnPort }

/** The page, or a forked child's main, answers the messages its threads post up; a thread's own runtime set up its end. */
if (registered === undefined) installRootRouter()

export const postMessageToThread = createPostMessageToThread()

export class MessageChannel {
  readonly port1: NodeMessagePort
  readonly port2: NodeMessagePort

  constructor () {
    const channel = createMessageChannel()
    this.port1 = channel.port1
    this.port2 = channel.port2
  }
}

export const MessagePort = NodeMessagePort

// Kept under Node's names: a bundle renames a class whose name another module of the bundle already holds (`MessageChannel2`, `BroadcastChannel2`).
Object.defineProperty(MessageChannel, 'name', { value: 'MessageChannel', configurable: true })

const PlatformBroadcastChannel = globalThis.BroadcastChannel as typeof globalThis.BroadcastChannel | undefined
/** Node's `ref` and `unref` on the platform's port, where it has them (Node's own, under the unit suite). */
const platformHold = (channel: object, name: 'ref' | 'unref'): void => {
  (PlatformBroadcastChannel?.prototype as unknown as Partial<Record<'ref' | 'unref', (this: object) => void>>)[name]?.call(channel)
}

/**
 * The platform's, with what Node's adds: a value that holds an object marked uncloneable is refused before it is posted
 * (the platform's own `postMessage` and `structuredClone` never read the mark), a `KeyObject` in a message arrives as
 * one, where the platform's clone gives `{}`, and an open, referenced channel keeps a
 * thread or a forked child running. A page has nothing to keep running, so there `ref` and `unref` change nothing.
 */
export const BroadcastChannel = (PlatformBroadcastChannel === undefined
  ? undefined
  : class BroadcastChannel extends framedBroadcastChannel(PlatformBroadcastChannel) {
    /** The count this channel holds a reference on, while it does. */
    #held: Liveness | undefined
    #closed = false

    constructor (...args: [name: string]) {
      super(...args)
      // First to hear each message, so that every later listener reads a key where one was posted.
      this.addEventListener('message', reviveEventKeys)
      this.ref()
    }

    ref (): this {
      if (this.#closed || this.#held !== undefined) return this
      this.#held = (globalThis as unknown as Record<symbol, Liveness | undefined>)[FORK_LIVENESS_SYMBOL]
      this.#held?.ref()
      platformHold(this, 'ref')
      return this
    }

    unref (): this {
      this.#held?.unref()
      this.#held = undefined
      platformHold(this, 'unref')
      return this
    }

    override close (): void {
      this.unref()
      this.#closed = true
      super.close()
    }

    override postMessage (message: unknown): void {
      refuseUncloneable(message)
      super.postMessage(withCarriedKeys(message))
    }
  }) as typeof globalThis.BroadcastChannel
if (BroadcastChannel !== undefined) Object.defineProperty(BroadcastChannel, 'name', { value: 'BroadcastChannel', configurable: true })

// A port of a `vm` context over the channel of a port (vm-port.ts); the one name of this module that belongs to `vm`.
export { moveMessagePortToContext }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/worker-threads.js'

const members = {
  Worker,
  threadId,
  isMainThread,
  isInternalThread,
  threadName,
  parentPort,
  workerData,
  resourceLimits,
  locks,
  SHARE_ENV,
  getEnvironmentData,
  setEnvironmentData,
  markAsUntransferable,
  isMarkedAsUntransferable,
  markAsUncloneable,
  postMessageToThread,
  MessageChannel,
  MessagePort,
  BroadcastChannel,
  receiveMessageOnPort,
  moveMessagePortToContext
}
// The deferring copy answers the two ports from the thread's globals when asked, wrapped by the copy that claimed them by then.
if (deferred) {
  Object.defineProperties(members, {
    parentPort: { get: () => (registered as WorkerThreadsGlobals).parentPort, enumerable: true, configurable: true },
    workerData: { get: () => (registered as WorkerThreadsGlobals).workerData, enumerable: true, configurable: true }
  })
}

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('worker_threads', members), {
  getEnvironmentData: 'getEnvironmentData',
  isMarkedAsUntransferable: 'isMarkedAsUntransferable',
  markAsUncloneable: 'markAsUncloneable',
  markAsUntransferable: 'markAsUntransferable',
  postMessageToThread: 'postMessageToThread',
  receiveMessageOnPort: 'receiveMessageOnPort',
  setEnvironmentData: 'setEnvironmentData'
})
