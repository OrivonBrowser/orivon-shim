// The threads of a thread and of a forked child, where the site is cross-origin isolated. A realm may block
// (`Atomics.wait`) right after `new Worker()`, and a Web Worker starts only through the event loop of the realm that
// made it, so a realm that does not block (the page, the child host) makes the Web Worker and serves its orivon.*, and
// the asking realm holds a port to it that carries what it posts and hears. A structured clone and a transfer cross
// that port as they would cross the Worker's own `postMessage`. A thread asks its process's thread hub, or, where it
// was made this way, its own *maker* port, which also ends what it asked for when it ends.
//
// Its children too: a Worker that is ended while those it made still load may stay in the browser for good, with them, for
// as long as the page lives (end-later.ts). So a thread or a forked child makes none, whatever it starts, and can be ended
// at any moment; the root, which goes with the page, ends each child as it ends its own.

import { hostLocks } from '../child-process/host-locks.js'
import { runSpawnSync, type SpawnSyncRequest } from '../child-process/spawn-sync.js'
import { spawn } from '../child-process/spawn.js'
import { getOrivon } from '../orivon-global.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (launch-self.ts).
import { createChildWorker, loadChildRuntime } from '../worker/launch.js'
import { endLater, leaves } from './end-later.js'
import { LinkedWorker, type FromLinked, type ToLinked } from './linked-worker.js'
import { serveOrivon, type OrivonServer } from './orivon-server.js'
import { pageWaits } from './page-wait.js'
import type { FromWorker } from './protocol.js'
import { threadHub, type ChildThreads, type HostedKind, type ThreadHub } from './thread-hub.js'

type ToRoot = ToLinked | { readonly type: 'serve', readonly port: MessagePort }

type FromRoot = FromLinked

/** What the thread holds in place of the Web Worker it asked the root for. */
export class HostedWorker extends LinkedWorker {
  /** The root serves the thread's orivon.* on `port`: the maker's own loop may be stopped for as long as the thread runs. */
  serve (port: MessagePort): OrivonServer {
    this.link.postMessage({ type: 'serve', port } satisfies ToRoot, [port])
    return { dispose: async () => {} }
  }
}

/** A child's Worker that the root holds: it outlasts the realm that asked for it by as long as its own ending takes (end-later.ts). */
export class HostedChild extends HostedWorker {
  readonly rootEnds = true
}

/** The Worker of a child of this realm, where a root makes it; undefined where this realm makes its own. */
export function hostedChild (name: string, kind: HostedKind): HostedChild | undefined {
  const request = threadHub().requestChild
  if (request === undefined) return undefined
  const { port1, port2 } = new MessageChannel()
  request(name, port2, kind)
  return new HostedChild(port1)
}

/** A thread's `new Worker`: asks the root for it through `request`, in the same task, so it is made even if the thread blocks next. */
export function hostedWorker (request: (name: string, link: MessagePort) => void, name: string): HostedWorker {
  const { port1, port2 } = new MessageChannel()
  request(name, port2)
  return new HostedWorker(port1)
}

type ToMaker =
  | { readonly type: 'thread-worker', readonly name: string, readonly link: MessagePort, readonly kind?: HostedKind }
  /** A maker port for a child of the asking realm (child-threads.ts), which ends it by `id`. */
  | { readonly type: 'thread-maker', readonly id: number, readonly port: MessagePort }
  | { readonly type: 'thread-maker-end', readonly id: number }

/** Serves one maker port: makes the Workers asked for on it. The returned function ends them all, as the port closing does. */
export function serveMaker (port: MessagePort): () => void {
  const ends = new Set<() => void>()
  const children = new Map<number, () => void>()
  const end = (): void => {
    for (const stop of [...ends, ...children.values()]) stop()
    ends.clear()
    children.clear()
    port.close()
  }
  port.onmessage = (event: MessageEvent<ToMaker>) => {
    const message = event.data
    if (message.type === 'thread-worker') host(ends, message.name, message.link, message.kind)
    else if (message.type === 'thread-maker') children.set(message.id, serveMaker(message.port))
    else {
      children.get(message.id)?.()
      children.delete(message.id)
    }
  }
  port.addEventListener('close', end)
  ;(port as { unref?: () => void }).unref?.()
  return end
}

/** Makes the Worker of a thread, or of a child where `kind` is said, and keeps what ends it in `stops` for as long as there is something to end. */
function host (stops: Set<() => void>, name: string, link: MessagePort, kind: HostedKind | undefined): void {
  if (kind === undefined) { stops.add(hostThread(name, link)); return }
  // One whose Worker is refused is gone before there is anything to keep.
  let gone = false
  const stop = hostChild(name, link, kind, () => { gone = true; stops.delete(end) })
  function end (): void { stop() }
  if (!gone) stops.add(end)
}

/** The maker's end of one hosted thread: it ends when the thread does, when its maker asks, and when its maker is gone. Returns that end. */
function hostThread (name: string, link: MessagePort): () => void {
  let worker: Worker | undefined
  let server: OrivonServer | undefined
  // What the thread asked its own maker port for.
  let endThreads = (): void => {}
  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    worker?.terminate()
    endThreads()
    void server?.dispose()
    link.close()
  }
  const report = (message: string): void => { link.postMessage({ type: 'error', message } satisfies FromRoot) }
  try {
    worker = createChildWorker(name)
  } catch (error) {
    report(String((error as Error)?.message ?? error))
    return end
  }
  const running = worker
  running.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown }
    link.postMessage({ type: 'message', data } satisfies FromRoot)
    // The maker's own handling of an exit terminates the Worker; this frees what is held for it.
    if (data.type === 'exit') { endThreads(); void server?.dispose(); server = undefined }
  }
  running.onerror = (event) => {
    event.preventDefault()
    report(event.message)
  }
  link.onmessage = (event: MessageEvent<ToRoot>) => {
    const message = event.data
    if (message.type === 'post') {
      // The thread's start gets a maker port that lives as long as the thread: `terminate()` of a blocked thread ends its threads.
      if ((message.message as { type?: unknown } | null)?.type === 'thread') {
        const { port1, port2 } = new MessageChannel()
        endThreads = serveMaker(port2)
        running.postMessage({ ...message.message as object, maker: port1 }, [...message.transfer, port1])
      } else running.postMessage(message.message, message.transfer)
    } else if (message.type === 'serve') server = servedOn(message.port)
    else end()
  }
  link.addEventListener('close', end)
  return end
}

/** The orivon.* a hosted child is served, and what its own `spawnSync` runs. */
const servedOn = (port: MessagePort): OrivonServer =>
  serveOrivon(port, getOrivon(), async (payload, registerChild) => await runSpawnSync(spawn, payload as SpawnSyncRequest, registerChild), undefined, undefined, hostLocks)

/** The same for a child of a thread or of a forked child. A program is asked to leave, and is ended once its own Workers are gone; `gone` once nothing of it is held here. */
function hostChild (name: string, link: MessagePort, { wasix, window }: HostedKind, gone: () => void): () => void {
  let worker: Worker | undefined
  let server: OrivonServer | undefined
  let ended = false
  /** It has said that it is over, or never ran. */
  let over = false
  const free = (): void => {
    void server?.dispose()
    server = undefined
    gone()
  }
  const end = (): void => {
    if (ended) return
    ended = true
    if (!over && worker !== undefined) { if (wasix) leaves(worker); else worker.terminate() }
    free()
    link.close()
  }
  const report = (message: string): void => { link.postMessage({ type: 'error', message } satisfies FromRoot) }
  const make = (): void => {
    if (ended) return
    try {
      worker = createChildWorker(name, wasix, window)
    } catch (error) {
      report(String((error as Error)?.message ?? error))
      over = true
      free()
      return
    }
    const running = worker
    let heard = false
    running.onmessage = (event: MessageEvent<FromWorker>) => {
      const { data } = event
      heard = true
      link.postMessage({ type: 'message', data } satisfies FromRoot)
      // One that left programs running is served until it says they are gone.
      if (over || !((data.type === 'exit' && data.orphans !== true) || data.type === 'gone' || data.type === 'failed')) return
      over = true
      if (wasix || (data.type !== 'failed' && data.saysOver === true)) endLater(running)
      else running.terminate()
      free()
    }
    running.onerror = (event) => {
      event.preventDefault()
      report(event.message)
      // Nothing was ever heard of it: its script did not run, so it will never say that it is over.
      if (heard || over) return
      over = true
      running.terminate()
      free()
    }
    // Only now: what was sent meanwhile has waited in the port.
    link.onmessage = (event: MessageEvent<ToRoot>) => {
      const message = event.data
      if (message.type === 'post') running.postMessage(message.message, message.transfer)
      else if (message.type === 'serve') server = servedOn(message.port)
      else end()
    }
  }
  link.addEventListener('close', end)
  const loading = loadChildRuntime(wasix, window)
  if (loading === undefined) make(); else void loading.then(make)
  return end
}

/** Whether this realm's threads may ask for their children's Workers: not of a page that waits, whose loop would answer once the wait is over, which may be for that very child. */
export const makesChildren = (hub: ThreadHub): boolean => hub.requestWorker === undefined ? !pageWaits() : hub.requestChild !== undefined

const served = new WeakSet<ThreadHub>()

/** The root answers its threads' requests for threads of their own, and ends what a thread asked for when the thread ends. */
export function serveHostedWorkers (hub: ThreadHub): void {
  if (served.has(hub)) return
  served.add(hub)
  const asked = new Map<number, Set<() => void>>()
  hub.onControl((id, message) => {
    const request = message as { type?: unknown, name?: unknown, link?: unknown, kind?: HostedKind } | null
    if (request?.type !== 'thread-worker' || typeof request.name !== 'string' || typeof request.link !== 'object' || request.link === null) return
    const stops = asked.get(id) ?? new Set()
    asked.set(id, stops)
    host(stops, request.name, request.link as MessagePort, request.kind)
  })
  hub.onUnregister((id) => {
    for (const end of asked.get(id) ?? []) end()
    asked.delete(id)
  })
}

/** What a realm gives a child it forks: `undefined` where nothing there can block. */
export function childThreads (): ChildThreads | undefined {
  if ((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== true) return undefined
  // A realm with a maker of its own (a forked child, or a thread) passes one of that maker's ports on: it may block.
  const onward = threadHub().newMaker
  if (onward !== undefined) return onward()
  const { port1, port2 } = new MessageChannel()
  return { port: port2, end: serveMaker(port1) }
}
