// `Atomics.wait` on a page's main thread, which the platform refuses and Node does not: the wait spins, so the page is
// stopped as Node's main thread is, and uses a processor meanwhile. What a stopped page can still do for the threads it
// waits on is done from inside the spin:
// - a Web Worker starts only through its maker's event loop, so a bundle that waits and starts threads keeps one spare
//   Worker started ahead, which the next `new Worker` takes (child-process/thread.ts);
// - a thread's `orivon.fs` calls are served by the page, which keeps them in shared memory the spin reads
//   (orivon-server.ts), and answers with the page's own synchronous calls.
// A call with no synchronous form (the network) waits for the page. One registry of a registered symbol is shared by every
// bundle's copy of the shim in the realm.

import { refuseShim } from '../errors.js'
import type { SyncOrivonFs } from '../fs/sync-orivon.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (launch-self.ts).
import { createChildWorker } from '../worker/launch.js'
import { Mailbox } from './port-mailbox.js'
import { createChannelBuffer, hasSharedMemory } from './sync-channel.js'

/** The page's blocking `fs`, which a wait answers its threads' calls with: fs/sync-orivon.ts's, loaded by `worker_threads`. */
export interface PageFs {
  readonly fs: () => SyncOrivonFs | undefined
  readonly forFiles: () => SyncOrivonFs
  readonly retried: <T>(run: () => T) => T
}

/** The memory a thread of a waiting page has beside its port: its calls, and the buffer a synchronous reply is written in. */
export interface PageMail {
  readonly requests: SharedArrayBuffer
  readonly replies: SharedArrayBuffer
}

interface Spare {
  readonly worker: Worker
  ready: boolean
  /** Settled once the Worker is ready, or when it is clear that it will not be. */
  readonly settled: Promise<void>
}

/** How long a program is held for a spare that says nothing, as one a policy keeps from starting does. */
const SPARE_WAIT_MS = 5000

interface Registry {
  /** A bundle here names `Atomics.wait`. */
  waits: boolean
  /** A copy of `worker_threads` here, on a page that can start threads, says how to prepare the spare. */
  warm?: () => void
  spare?: Spare
  pageFs?: PageFs
  /** Threads started with no spare ready, which cannot run until the page's code returns. */
  readonly unstarted: Set<object>
  /** Threads that can run. */
  readonly running: Set<object>
  readonly pumps: Set<() => void>
}

const REGISTRY = Symbol.for('orivon.page-wait')

function registry (): Registry {
  const holder = globalThis as unknown as Record<symbol, Registry | undefined>
  return (holder[REGISTRY] ??= { waits: false, unstarted: new Set(), running: new Set(), pumps: new Set() })
}

/** `Atomics.wait` as the platform has it: by name through `Reflect`, so the plugin's replacement never reaches this module's own. */
const platformWait = (): typeof Atomics.wait => Reflect.get(Atomics, 'wait') as typeof Atomics.wait

let blocks: boolean | undefined

/** Whether this realm may block: a Worker may, a page's main thread may not. */
export function mayBlock (): boolean {
  if (blocks === undefined) {
    if (typeof SharedArrayBuffer !== 'function') return (blocks = typeof (globalThis as { document?: unknown }).document === 'undefined')
    try {
      platformWait()(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 0)
      blocks = true
    } catch {
      blocks = false
    }
  }
  return blocks
}

/** The bundle names `Atomics.wait`: where it also has `worker_threads`, a spare is made now. */
export function noteWaits (): void {
  const state = registry()
  state.waits = true
  state.warm?.()
}

/** `worker_threads` is loaded on a page that may start threads ahead; `prepare` runs once, when a wait is also there. */
export function offerSpares (prepare: () => void): void {
  if (mayBlock() || !hasSharedMemory()) return
  const state = registry()
  let prepared = false
  state.warm = () => {
    prepareSpare()
    if (!prepared) { prepared = true; prepare() }
  }
  if (state.waits) state.warm()
}

export function offerPageFs (pageFs: PageFs): void {
  registry().pageFs = pageFs
}

export function pageFs (): PageFs | undefined {
  return registry().pageFs
}

/** The spare's readiness, or undefined where there is none to wait for. */
export function spareSettled (): Promise<void> | undefined {
  const spare = registry().spare
  return spare === undefined || spare.ready ? undefined : spare.settled
}

/** Whether a thread started now must be kept runnable for a wait. */
export function pageWaits (): boolean {
  return registry().waits && !mayBlock() && hasSharedMemory()
}

function prepareSpare (): void {
  const state = registry()
  if (state.spare !== undefined) return
  let worker: Worker
  try {
    worker = createChildWorker('WorkerThread')
  } catch {
    return
  }
  let settle = (): void => {}
  const spare: Spare = { worker, ready: false, settled: new Promise<void>((resolve) => { settle = resolve }) }
  state.spare = spare
  // The Worker answers once its runtime runs; it takes a message posted while the page spins from the task after that.
  worker.onmessage = () => { setTimeout(() => { spare.ready = true; settle() }, 0) }
  worker.onerror = (event) => { event.preventDefault(); settle(); if (state.spare === spare) delete state.spare }
  setTimeout(settle, SPARE_WAIT_MS)
  worker.postMessage({ type: 'warm' })
}

/**
 * The Worker a new thread runs in: the spare where there is one, with another made behind it. `thread` is what
 * `threadEnded` is told. A thread that got no ready spare cannot start while the page waits.
 */
export function takeThreadWorker (thread: object, name: string): Worker {
  const state = registry()
  const spare = state.spare
  delete state.spare
  const worker = spare === undefined ? createChildWorker(name) : spare.worker
  worker.onmessage = null
  worker.onerror = null
  if (spare?.ready === true) state.running.add(thread)
  else {
    state.unstarted.add(thread)
    worker.addEventListener('message', () => {
      if (state.unstarted.delete(thread)) state.running.add(thread)
    }, { once: true })
  }
  prepareSpare()
  return worker
}

export function threadEnded (thread: object): void {
  const state = registry()
  state.unstarted.delete(thread)
  state.running.delete(thread)
}

export function createPageMail (): PageMail {
  const requests = new Mailbox()
  requests.attach()
  return { requests: requests.buffer, replies: createChannelBuffer() }
}

/** Calls `pump` inside every spin until the returned function is called. */
export function whileWaiting (pump: () => void): () => void {
  const pumps = registry().pumps
  pumps.add(pump)
  return () => { pumps.delete(pump) }
}

type Result = 'ok' | 'not-equal' | 'timed-out'

/**
 * A page's `Atomics.wait`: the platform's own checks and errors (`waitAsync` makes `wait`'s, and waits for nothing when
 * given no time), then a loop that reads the value. A wait ends when the value is no longer the one waited on; a
 * `notify` that changes nothing is not seen, as its promise needs the event loop the loop holds.
 */
export function waitOnPage (array: Int32Array | BigInt64Array, index: number, value: number | bigint, timeout?: number): Result {
  if (mayBlock()) return platformWait()(array as Int32Array, index, value as number, timeout)
  const check = (Atomics as unknown as { waitAsync: (a: unknown, i: unknown, v: unknown, t: number) => unknown }).waitAsync
  check(array, index, value, 0)
  const expected = array instanceof BigInt64Array ? BigInt.asIntN(64, value as bigint) : (value as number) | 0
  const at = Number(index)
  const cell = array as Int32Array
  if (Atomics.load(cell, at) !== expected) return 'not-equal'
  const limit = Number(timeout ?? Infinity)
  const until = performance.now() + (Number.isNaN(limit) ? Infinity : Math.max(limit, 0))
  const state = registry()
  if (until === Infinity && (state.unstarted.size > 0 || state.running.size === 0)) refuseForever()
  for (;;) {
    for (const pump of state.pumps) pump()
    if (Atomics.load(cell, at) !== expected) return 'ok'
    if (performance.now() >= until) return 'timed-out'
  }
}

function refuseForever (): never {
  throw refuseShim(
    'Atomics.wait',
    'not-applicable',
    "a wait with no time limit on the page's main thread would freeze the page: the thread that would end it cannot start until the page's code returns. " +
    'Make the Worker a turn of the event loop before waiting for it, or give the wait a time limit'
  )
}
