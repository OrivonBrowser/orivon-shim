// The threads of a thread and of a forked child, where the site is cross-origin isolated. A realm may block
// (`Atomics.wait`) right after `new Worker()`, and a Web Worker starts only through the event loop of the realm that
// made it, so a realm that does not block (the page, the child host) makes the Web Worker and serves its orivon.*, and
// the asking realm holds a port to it that carries what it posts and hears. A structured clone and a transfer cross
// that port as they would cross the Worker's own `postMessage`. A thread asks its process's thread hub, or, where it
// was made this way, its own *maker* port, which also ends what it asked for when it ends.

import { runSpawnSync, type SpawnSyncRequest } from '../child-process/spawn-sync.js'
import { spawn } from '../child-process/spawn.js'
import { getOrivon } from '../orivon-global.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (launch-self.ts).
import { createChildWorker } from '../worker/launch.js'
import { serveOrivon, type OrivonServer } from './orivon-server.js'
import { threadHub, type ChildThreads, type ThreadHub } from './thread-hub.js'

type ToRoot =
  | { readonly type: 'post', readonly message: unknown, readonly transfer: Transferable[] }
  | { readonly type: 'serve', readonly port: MessagePort }
  | { readonly type: 'terminate' }

type FromRoot =
  | { readonly type: 'message', readonly data: unknown }
  | { readonly type: 'error', readonly message: string }

/** What the thread holds in place of the Web Worker it asked the root for: the `Worker` members a child is run through. */
export class HostedWorker {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly #link: MessagePort

  constructor (link: MessagePort) {
    this.#link = link
    link.onmessage = (event: MessageEvent<FromRoot>) => {
      if (event.data.type === 'message') this.onmessage?.(new MessageEvent('message', { data: event.data.data }))
      else this.onerror?.({ message: event.data.message, preventDefault: () => {} } as ErrorEvent)
    }
    ;(link as { unref?: () => void }).unref?.()
  }

  postMessage (message: unknown, transfer: Transferable[] = []): void {
    this.#link.postMessage({ type: 'post', message, transfer } satisfies ToRoot, transfer)
  }

  terminate (): void {
    this.#link.postMessage({ type: 'terminate' } satisfies ToRoot)
  }

  /** The root serves the thread's orivon.* on `port`: the maker's own loop may be stopped for as long as the thread runs. */
  serve (port: MessagePort): OrivonServer {
    this.#link.postMessage({ type: 'serve', port } satisfies ToRoot, [port])
    return { dispose: async () => {} }
  }
}

/** A thread's `new Worker`: asks the root for it through `request`, in the same task, so it is made even if the thread blocks next. */
export function hostedWorker (request: (name: string, link: MessagePort) => void, name: string): HostedWorker {
  const { port1, port2 } = new MessageChannel()
  request(name, port2)
  return new HostedWorker(port1)
}

type ToMaker =
  | { readonly type: 'thread-worker', readonly name: string, readonly link: MessagePort }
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
    if (message.type === 'thread-worker') ends.add(hostThread(message.name, message.link))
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
    } else if (message.type === 'serve') server = serveOrivon(message.port, getOrivon(), async (payload, registerChild) => await runSpawnSync(spawn, payload as SpawnSyncRequest, registerChild))
    else end()
  }
  link.addEventListener('close', end)
  return end
}

const served = new WeakSet<ThreadHub>()

/** The root answers its threads' requests for threads of their own, and ends what a thread asked for when the thread ends. */
export function serveHostedWorkers (hub: ThreadHub): void {
  if (served.has(hub)) return
  served.add(hub)
  const asked = new Map<number, Array<() => void>>()
  hub.onControl((id, message) => {
    const request = message as { type?: unknown, name?: unknown, link?: unknown } | null
    if (request?.type !== 'thread-worker' || typeof request.name !== 'string' || typeof request.link !== 'object' || request.link === null) return
    asked.set(id, [...asked.get(id) ?? [], hostThread(request.name, request.link as MessagePort)])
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
