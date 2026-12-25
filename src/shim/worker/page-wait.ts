// `Atomics.wait` on a page's main thread, which the platform refuses and Node does not: the wait spins, so the page is
// stopped as Node's main thread is, and uses a processor meanwhile. What a stopped page can still do for the threads it
// waits on is done from inside the spin:
// - a Web Worker starts only through its maker's event loop, so a bundle that waits and starts threads has them made by a
//   Worker of its own, whose loop is never held (thread-maker.ts; child-process/thread.ts);
// - a thread's `orivon.fs` calls are served by the page, which keeps them in shared memory the spin reads
//   (orivon-server.ts), and answers with the page's own synchronous calls.
// A call with no synchronous form (the network) waits for the page. One registry of a registered symbol is shared by every
// bundle's copy of the shim in the realm.

import { refuseShim } from '../errors.js'
import type { SyncOrivonFs } from '../fs/sync-orivon.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (launch-self.ts).
import { childRuntimeMissing, childWorkerUrl, createChildWorker, loadChildRuntime } from '../worker/launch.js'
import { LinkedWorker } from './linked-worker.js'
import { Mailbox } from './port-mailbox.js'
import { createChannelBuffer, hasSharedMemory } from './sync-channel.js'
import { startThreadMaker, type ToThreadMaker } from './thread-maker.js'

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

interface Maker {
  /** Undefined while the runtime it starts threads from is still unpacking. */
  worker: Worker | undefined
  /** Links asked for before there was a Worker to give them to. */
  readonly links: MessagePort[]
  ready: boolean
  /** Settled once the maker is up, or when it is clear that it will not be. */
  readonly settled: Promise<void>
  /** Threads asked for before it was up. */
  readonly asked: Map<object, LinkedWorker>
}

/** How long a program is held for a maker that says nothing, as one a policy keeps from starting does. */
const MAKER_WAIT_MS = 5000

interface Registry {
  /** A bundle here names `Atomics.wait`. */
  waits: boolean
  /** A copy of `worker_threads` here, on a page that can start threads, says how to start the maker of its threads. */
  warm?: () => void
  maker?: Maker
  pageFs?: PageFs
  /** Threads asked for before the maker was up, which cannot run until the page's code returns. */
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

/** The bundle names `Atomics.wait`: where it also has `worker_threads`, the maker of its threads starts now. */
export function noteWaits (): void {
  const state = registry()
  state.waits = true
  state.warm?.()
}

/** `worker_threads` is loaded on a page that may wait on its threads; `prepare` runs once, when a wait is also there. */
export function offerThreads (prepare: () => void): void {
  if (mayBlock() || !hasSharedMemory()) return
  const state = registry()
  let prepared = false
  state.warm = () => {
    startMaker()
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

/** Settled once a thread started now can run while the page waits, or undefined where there is nothing to wait for. */
export function threadsSettled (): Promise<void> | undefined {
  const maker = registry().maker
  return maker === undefined || maker.ready ? undefined : maker.settled
}

/** Whether a thread started now must be kept runnable for a wait. */
export function pageWaits (): boolean {
  return registry().waits && !mayBlock() && hasSharedMemory()
}

function startMaker (): void {
  const state = registry()
  if (state.maker !== undefined) return
  let settle = (): void => {}
  const maker: Maker = { worker: undefined, links: [], ready: false, settled: new Promise<void>((resolve) => { settle = resolve }), asked: new Map() }
  state.maker = maker
  const fail = (message: string): void => {
    if (state.maker === maker) delete state.maker
    for (const linked of maker.asked.values()) linked.fail(message)
    maker.asked.clear()
    settle()
  }
  const start = (): void => {
    let worker: Worker
    try {
      worker = startThreadMaker(childWorkerUrl(), childRuntimeMissing())
    } catch (error) {
      fail(String((error as Error)?.message ?? error))
      return
    }
    maker.worker = worker
    // It answers once it runs, and takes a message posted while the page spins from the task after that.
    worker.onmessage = () => {
      setTimeout(() => {
        maker.ready = true
        for (const thread of maker.asked.keys()) if (state.unstarted.delete(thread)) state.running.add(thread)
        maker.asked.clear()
        settle()
      }, 0)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      fail(event.message)
    }
    for (const link of maker.links.splice(0)) worker.postMessage({ link } satisfies ToThreadMaker, [link])
    setTimeout(settle, MAKER_WAIT_MS)
  }
  // Unpacked off the thread first, so that a page that waits is not held as it loads.
  const loading = loadChildRuntime()
  if (loading === undefined) start()
  else void loading.then(start)
}

/**
 * The Worker a new thread runs in, made where the page's wait does not hold it. `thread` is what `threadEnded` is told.
 * A thread asked for before the maker is up cannot start while the page waits.
 */
export function takeThreadWorker (thread: object, name: string): Worker | LinkedWorker {
  const state = registry()
  startMaker()
  const { maker } = state
  if (maker === undefined) {
    const worker = createChildWorker(name)
    state.unstarted.add(thread)
    worker.addEventListener('message', () => {
      if (state.unstarted.delete(thread)) state.running.add(thread)
    }, { once: true })
    return worker
  }
  const { port1, port2 } = new MessageChannel()
  if (maker.worker === undefined) maker.links.push(port2)
  else maker.worker.postMessage({ link: port2 } satisfies ToThreadMaker, [port2])
  const worker = new LinkedWorker(port1)
  if (maker.ready) state.running.add(thread)
  else {
    state.unstarted.add(thread)
    maker.asked.set(thread, worker)
  }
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
