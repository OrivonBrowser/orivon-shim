// A thread's own threads, where the site is cross-origin isolated. A thread may block (`Atomics.wait`) right after
// `new Worker()`, and a Web Worker starts only through the event loop of the realm that made it, so the root (the realm
// that has the thread hub) makes the Web Worker and serves its orivon.*, and the thread holds a port to it that
// carries what it posts and hears. A structured clone and a transfer cross that port as they would cross the Worker's
// own `postMessage`.

import { runSpawnSync, type SpawnSyncRequest } from '../child-process/spawn-sync.js'
import { spawn } from '../child-process/spawn.js'
import { getOrivon } from '../orivon-global.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (launch-self.ts).
import { createChildWorker } from '../worker/launch.js'
import { serveOrivon, type OrivonServer } from './orivon-server.js'
import type { ThreadHub } from './thread-hub.js'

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

/** The root's end of one hosted thread: it ends when the thread does, when its maker asks, and when its maker is gone. */
function host (name: string, link: MessagePort): void {
  let worker: Worker
  let server: OrivonServer | undefined
  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    worker.terminate()
    void server?.dispose()
    link.close()
  }
  const report = (message: string): void => { link.postMessage({ type: 'error', message } satisfies FromRoot) }
  try {
    worker = createChildWorker(name)
  } catch (error) {
    report(String((error as Error)?.message ?? error))
    return
  }
  worker.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown }
    link.postMessage({ type: 'message', data } satisfies FromRoot)
    // The maker's own handling of an exit terminates the Worker; this frees what the root holds for it.
    if (data.type === 'exit') { void server?.dispose(); server = undefined }
  }
  worker.onerror = (event) => {
    event.preventDefault()
    report(event.message)
  }
  link.onmessage = (event: MessageEvent<ToRoot>) => {
    const message = event.data
    if (message.type === 'post') worker.postMessage(message.message, message.transfer)
    else if (message.type === 'serve') server = serveOrivon(message.port, getOrivon(), async (payload, registerChild) => await runSpawnSync(spawn, payload as SpawnSyncRequest, registerChild))
    else end()
  }
  link.addEventListener('close', end)
}

const served = new WeakSet<ThreadHub>()

/** The root answers its threads' requests for threads of their own. */
export function serveHostedWorkers (hub: ThreadHub): void {
  if (served.has(hub)) return
  served.add(hub)
  hub.onControl((_id, message) => {
    const asked = message as { type?: unknown, name?: unknown, link?: unknown } | null
    if (asked?.type === 'thread-worker' && typeof asked.name === 'string' && typeof asked.link === 'object' && asked.link !== null) host(asked.name, asked.link as MessagePort)
  })
}
