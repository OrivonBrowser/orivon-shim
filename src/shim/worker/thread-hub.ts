// The registry of the `worker_threads` threads of one process, and where their ids come from.
//
// A process is the page, or a forked child's main: the root realm. It owns the hub, a map from a thread's id to the
// port the root holds to that thread (its control port), filled where `Worker` starts a thread and emptied when the
// thread exits. A thread that starts threads of its own reaches the same hub through the control port it was started
// with: it sends `register` and `unregister` up, and the root files the nested thread's own control port, so one
// registry knows every thread whatever started it. Whatever routes between threads (`postMessageToThread`) asks
// `portOf(id)` and speaks over the port it gets.
//
// Ids are Node's one counter per process. Where the site is cross-origin isolated every realm draws from one
// `SharedArrayBuffer` and ids come out strictly in order, as Node's do. Elsewhere only the root counts: a thread gets a
// block of ids at its start, hands the upper half of what is left to each thread it starts in turn, and its own
// nested ids are unique but start at `NESTED_ID_BASE`, so the ids of the threads the root starts stay 1, 2, 3.
// A registered symbol holds the hub, so every bundle's copy of the shim in one realm finds the same one.
//
// The working directory is the process's, as in Node: a thread starts in its creator's directory, and the root tells
// every thread it holds a port to each directory `process.chdir` moves it to (and the directory it is in when a thread
// is filed), so a thread's `process.cwd()` follows the root's. The directory arrives as a message, a turn of the
// thread's event loop after the `chdir`, since a thread has no memory it shares with the root.

import type { ProcessHost } from '../globals-types.js'
import { codedError } from '../node-errors.js'

/** `[next, end)`: the ids a thread may give the threads it starts. */
export interface ThreadIdBlock {
  readonly next: number
  readonly end: number
}

/** What a new thread's start carries so it can number the threads it starts. */
export interface ThreadIdSource {
  readonly idBlock?: ThreadIdBlock
  readonly idCounter?: SharedArrayBuffer
}

export interface ThreadAllocation extends ThreadIdSource {
  readonly id: number
}

/** A message a thread posts up its control port; the root answers `register` and `unregister` itself. */
export type HubMessage =
  | { readonly type: 'register', readonly id: number, readonly port: MessagePort }
  | { readonly type: 'unregister', readonly id: number }

export interface ThreadHub {
  /** The id of the next thread this realm starts, and what that thread needs to number its own. */
  allocate (): ThreadAllocation
  /** The id of the next thread this realm starts. */
  nextId (): number
  /** Files `port`, the end of a thread's control channel this realm (or the root, for a nested thread) holds. */
  register (id: number, port: MessagePort): void
  unregister (id: number): void
  /** The port the root holds to thread `id`; only the root knows, a thread reads `undefined`. */
  portOf (id: number): MessagePort | undefined
  /** Messages a thread posted up its control port that the hub did not answer itself. */
  onControl (handler: (id: number, message: unknown) => void): void
  /** Holds `stop` until the realm ends, which stops every thread it started; the returned function lets go. */
  adopt (stop: () => void): () => void
}

/** What the root posts down a thread's control port: the directory the process is in now. */
export interface DirectoryMessage {
  readonly type: 'chdir'
  readonly cwd: string
}

export const THREAD_HUB_SYMBOL = Symbol.for('orivon.worker.thread-hub')

/** Where `globals.ts` keeps what a realm's `process` lets the realm hold (`reallyExit` carries it). */
const PROCESS_HOST_SYMBOL = Symbol.for('orivon.process.host')

/** The host of this realm's shim `process`; none where `process` is not the shim's. */
function processHost (): ProcessHost | undefined {
  const reallyExit = (globalThis as { process?: { reallyExit?: unknown } }).process?.reallyExit as Record<symbol, ProcessHost | undefined> | undefined
  return reallyExit?.[PROCESS_HOST_SYMBOL]
}

/** Keeps a thread's working directory level with the process's: `setDirectory` is told each directory the root announces down `control`. */
export function followDirectory (control: MessagePort | undefined, setDirectory: (directory: string) => void): void {
  if (control === undefined) return
  control.addEventListener('message', (event) => {
    const message = (event as MessageEvent).data as Partial<DirectoryMessage> | null
    if (message?.type === 'chdir' && typeof message.cwd === 'string') setDirectory(message.cwd)
  })
  control.start?.()
}

/** The first id a thread's nested threads get where ids are not one counter: far above any a root will start. */
export const NESTED_ID_BASE = 2 ** 20
/** How many ids a thread started by the root gets for the threads it starts. */
export const NESTED_ID_BLOCK = 4096

/** One `SharedArrayBuffer` counter shared by every realm, where the site can make one. */
function sharedCounter (): Int32Array | undefined {
  const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true
  if (!isolated || typeof SharedArrayBuffer !== 'function') return undefined
  const counter = new Int32Array(new SharedArrayBuffer(4))
  counter[0] = 1
  return counter
}

class RootHub implements ThreadHub {
  readonly #ports = new Map<number, MessagePort>()
  readonly #handlers: Array<(id: number, message: unknown) => void> = []
  readonly #counter: Int32Array | undefined
  #next = 1
  #nextBlock = NESTED_ID_BASE

  constructor (counter: Int32Array | undefined = sharedCounter()) {
    this.#counter = counter
    const host = processHost()
    if (host !== undefined) {
      const before = host.directoryChanged
      host.directoryChanged = (directory) => {
        before?.(directory)
        for (const port of this.#ports.values()) this.#tell(port, directory)
      }
    }
  }

  allocate (): ThreadAllocation {
    if (this.#counter !== undefined) return { id: Atomics.add(this.#counter, 0, 1), idCounter: this.#counter.buffer as SharedArrayBuffer }
    const idBlock = { next: this.#nextBlock, end: this.#nextBlock + NESTED_ID_BLOCK }
    this.#nextBlock += NESTED_ID_BLOCK
    return { id: this.#next++, idBlock }
  }

  nextId (): number {
    return this.allocate().id
  }

  register (id: number, port: MessagePort): void {
    this.unregister(id)
    this.#ports.set(id, port)
    port.addEventListener('message', (event) => { this.#received(id, (event as MessageEvent).data) })
    // Where the process is now: a nested thread is filed some turns after it was started, and the process may have moved since.
    if (processHost() !== undefined) this.#tell(port, (globalThis as { process: { cwd: () => string } }).process.cwd())
    // Either end closing, or the thread's realm going, ends the entry: a nested thread whose creator died is never told of.
    port.addEventListener('close', () => { if (this.#ports.get(id) === port) this.#ports.delete(id) })
    // A started port keeps a Node process alive: nothing here should.
    ;(port as { unref?: () => void }).unref?.()
    ;(port as { start?: () => void }).start?.()
  }

  unregister (id: number): void {
    const port = this.#ports.get(id)
    if (port === undefined) return
    this.#ports.delete(id)
    port.close()
  }

  portOf (id: number): MessagePort | undefined {
    return this.#ports.get(id)
  }

  onControl (handler: (id: number, message: unknown) => void): void {
    this.#handlers.push(handler)
  }

  adopt (): () => void {
    return () => {}
  }

  #tell (port: MessagePort, cwd: string): void {
    try {
      port.postMessage({ type: 'chdir', cwd } satisfies DirectoryMessage)
    } catch {
      // A port that closed since: its thread is gone.
    }
  }

  #received (id: number, message: unknown): void {
    const hub = message as Partial<HubMessage> | null
    if (hub?.type === 'register' && typeof hub.id === 'number' && hub.port !== undefined) this.register(hub.id, hub.port)
    else if (hub?.type === 'unregister' && typeof hub.id === 'number') this.unregister(hub.id)
    else for (const handler of this.#handlers) handler(id, message)
  }
}

/** A thread's hub: ids from its own block (or the shared counter), registrations sent up its control port. */
class LinkHub implements ThreadHub {
  readonly #control: MessagePort | undefined
  readonly #counter: Int32Array | undefined
  readonly #children = new Set<() => void>()
  readonly #fallback: RootHub | undefined
  #block: ThreadIdBlock | undefined

  constructor (control: MessagePort | undefined, source: ThreadIdSource) {
    this.#control = control
    this.#block = source.idBlock
    if (source.idCounter !== undefined) this.#counter = new Int32Array(source.idCounter)
    // A start with neither (one made by hand) numbers from a counter of its own.
    else if (source.idBlock === undefined) this.#fallback = new RootHub(undefined)
  }

  allocate (): ThreadAllocation {
    if (this.#counter !== undefined) return { id: Atomics.add(this.#counter, 0, 1), idCounter: this.#counter.buffer as SharedArrayBuffer }
    if (this.#fallback !== undefined) return this.#fallback.allocate()
    const block = this.#block as ThreadIdBlock
    if (block.next >= block.end) throw codedError(Error, 'ERR_WORKER_INIT_FAILED', 'The Worker initialization failed: this thread has used up the thread ids it was given')
    const give = Math.floor((block.end - block.next - 1) / 2)
    this.#block = { next: block.next + 1, end: block.end - give }
    return { id: block.next, idBlock: { next: block.end - give, end: block.end } }
  }

  nextId (): number {
    return this.allocate().id
  }

  register (id: number, port: MessagePort): void {
    this.#control?.postMessage({ type: 'register', id, port } satisfies HubMessage, [port])
  }

  unregister (id: number): void {
    this.#control?.postMessage({ type: 'unregister', id } satisfies HubMessage)
  }

  portOf (): undefined {
    return undefined
  }

  onControl (): void {}

  adopt (stop: () => void): () => void {
    this.#children.add(stop)
    return () => { this.#children.delete(stop) }
  }

  /** The thread is ending: the threads it started end with it, as Node's do. */
  stopChildren (): void {
    for (const stop of [...this.#children]) stop()
    this.#children.clear()
  }
}

export type { LinkHub }

/** The hub of this realm: the root's, made on first use, unless the thread runtime set a link in its place. */
export function threadHub (): ThreadHub {
  const holder = globalThis as unknown as Record<symbol, ThreadHub | undefined>
  const hub = holder[THREAD_HUB_SYMBOL] ?? new RootHub()
  holder[THREAD_HUB_SYMBOL] = hub
  return hub
}

/** Makes the hub a thread has: called by the thread runtime before the thread's module loads. */
export function installLinkHub (scope: object, control: MessagePort | undefined, source: ThreadIdSource): LinkHub {
  const hub = new LinkHub(control, source)
  ;(scope as Record<symbol, ThreadHub>)[THREAD_HUB_SYMBOL] = hub
  return hub
}
