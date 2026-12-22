// The wire of local sockets: how one part of an app (the page, a Worker, a forked child) reaches a server another part
// holds, over `BroadcastChannel`, which is scoped to the app's origin. A server registers its key; a connect asks on
// one channel every part hears, and the connection that follows has a channel of its own, which carries the bytes, the
// half-close and the credit that keeps a fast writer behind a slow reader. Web Locks, where the platform has them,
// say whether a key has a live server and whether the other end of a connection is still there, so a Worker that is
// ended is noticed as a process that exits is.

import type { TcpSocket } from '../../../contracts/handles.js'
import { codedError } from '../../node-errors.js'
import { kHandleRef, ownLiveness, trackHandle } from '../handle-ref.js'

const REGISTRY = 'orivon.net.local'
/** What a writer may have sent and not yet read before its write waits, as a pipe's kernel buffer does. */
const WINDOW = 256 * 1024
const PIECE = 64 * 1024
/** Without Web Locks, how long a connect waits for a server to answer before it finds none. */
const ANSWER_WAIT_MS = 1000
/** With Web Locks, how often a connect still unanswered asks whether the server is still there. */
const CHECK_MS = 200
/** After the peer's lock is free, how long its last messages have to arrive. */
const LAST_WORDS_MS = 100

type Message =
  | { readonly t: 'accept' }
  | { readonly t: 'data', readonly b: Uint8Array }
  | { readonly t: 'credit', readonly n: number }
  | { readonly t: 'end' }
  | { readonly t: 'gone' }

interface Ask { readonly t: 'connect', readonly key: string, readonly id: string }

interface Locks {
  request: (name: string, options: { mode?: 'shared', ifAvailable?: boolean, signal?: AbortSignal }, callback: (lock: unknown) => unknown) => Promise<unknown>
}

const locks = (): Locks | undefined => (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks

function channel (name: string): BroadcastChannel {
  const opened = new BroadcastChannel(name)
  // Node's channel keeps its process alive; a page's has no such method.
  ;(opened as { unref?: () => void }).unref?.()
  return opened
}

/** Holds `name` until the returned function is called, or `null` when another part holds it. Without locks: a no-op. */
async function hold (name: string): Promise<(() => void) | null> {
  const all = locks()
  if (all === undefined) return () => {}
  return await new Promise<(() => void) | null>((resolve) => {
    all.request(name, { ifAvailable: true }, async (lock) => {
      if (lock === null) { resolve(null); return }
      await new Promise<void>((release) => { resolve(() => release()) })
    }).catch(() => { resolve(null) })
  })
}

/** Whether a part holds `name`: a shared ask is refused exactly while it is held, on every platform. */
async function isHeld (name: string): Promise<boolean> {
  const all = locks()
  if (all === undefined) return true
  let held = false
  await all.request(name, { mode: 'shared', ifAvailable: true }, (lock) => { held = lock === null })
  return held
}

/** `hold`, asked once more when refused: a connect's `isHeld` may have had the name for an instant. */
async function claim (name: string): Promise<(() => void) | null> {
  const release = await hold(name)
  if (release !== null) return release
  await new Promise((resolve) => setTimeout(resolve, 20))
  return await hold(name)
}

const serverLock = (key: string): string => `${REGISTRY}:server:${key}`
const endLock = (id: string, side: 'a' | 'b'): string => `${REGISTRY}:end:${id}:${side}`

/** A systemError-shaped failure a write on a socket whose peer is gone gets. */
function brokenPipe (): Error {
  return Object.assign(codedError(Error, 'EPIPE', 'write EPIPE'), { errno: -32, syscall: 'write' })
}

/** One end of a connection, as the `TcpSocket` a `net.Socket` reads and writes. */
function endpoint (id: string, wire: BroadcastChannel, side: 'a' | 'b', release: () => void): TcpSocket {
  const queue: Uint8Array[] = []
  let wanted = false
  let peerEnded = false
  let peerGone = false
  let ended = false
  let closed = false
  let outstanding = 0
  let drain: Array<{ resolve: () => void, reject: (error: Error) => void }> = []
  let readController!: ReadableStreamDefaultController<Uint8Array>
  let readDone = false
  let resolveClosed!: () => void
  const closedPromise = new Promise<void>((resolve) => { resolveClosed = resolve })
  const watch = new AbortController()
  // An open connection keeps a thread or a forked child running, as Node's handle does, until it is closed or unref'd.
  const reference = trackHandle(ownLiveness())

  const send = (message: Message): void => { if (!closed) wire.postMessage(message) }

  const serve = (): void => {
    if (!wanted || readDone) return
    const chunk = queue.shift()
    if (chunk !== undefined) {
      wanted = false
      send({ t: 'credit', n: chunk.byteLength })
      readController.enqueue(chunk)
      return
    }
    if (peerEnded) {
      wanted = false
      readDone = true
      readController.close()
    }
  }

  const peerLeft = (): void => {
    peerEnded = true
    peerGone = true
    for (const waiting of drain) waiting.reject(brokenPipe())
    drain = []
    serve()
  }

  wire.onmessage = (event: MessageEvent) => {
    const message = event.data as Message
    if (message.t === 'data') {
      queue.push(message.b)
      serve()
    } else if (message.t === 'credit') {
      outstanding -= message.n
      if (outstanding <= WINDOW) {
        for (const waiting of drain) waiting.resolve()
        drain = []
      }
    } else if (message.t === 'end') {
      peerEnded = true
      serve()
    } else if (message.t === 'gone') {
      peerLeft()
    }
  }

  const all = locks()
  all?.request(endLock(id, side === 'a' ? 'b' : 'a'), { signal: watch.signal }, () => {
    setTimeout(() => { if (!closed && !peerGone) peerLeft() }, LAST_WORDS_MS)
  }).catch(() => {})

  const finish = (): void => {
    if (closed) return
    if (!ended) { ended = true; send({ t: 'end' }) }
    send({ t: 'gone' })
    closed = true
    watch.abort()
    release()
    wire.close()
    reference.release()
    for (const waiting of drain) waiting.reject(brokenPipe())
    drain = []
    if (!readDone) { readDone = true; readController.close() }
    resolveClosed()
  }

  const readable = new ReadableStream<Uint8Array>({
    start (controller) { readController = controller },
    pull () { wanted = true; serve() },
    cancel () { readDone = true }
  }, new CountQueuingStrategy({ highWaterMark: 0 }))

  const writable = new WritableStream<Uint8Array>({
    async write (chunk) {
      if (closed || peerGone) throw brokenPipe()
      // In pieces, so a reader that stops holds the writer at the window whatever size it wrote.
      for (let at = 0; at < chunk.byteLength; at += PIECE) {
        // A copy, as a `Buffer`'s slice is a view: posting one clones the whole buffer behind it, for every piece.
        const piece = Uint8Array.prototype.slice.call(chunk, at, at + PIECE)
        outstanding += piece.byteLength
        send({ t: 'data', b: piece })
        if (outstanding > WINDOW) await new Promise<void>((resolve, reject) => { drain.push({ resolve, reject }) })
      }
    },
    close () { ended = true; send({ t: 'end' }) },
    abort () { finish() }
  })

  return {
    [kHandleRef]: reference.set,
    id,
    closed: closedPromise,
    close: async () => { finish() },
    readable,
    writable,
    remoteAddress: undefined as unknown as string,
    remotePort: undefined as unknown as number,
    localAddress: undefined as unknown as string,
    localPort: undefined as unknown as number,
    setNoDelay: async () => {},
    setKeepAlive: async () => {}
  } as TcpSocket
}

export interface LocalRegistration {
  readonly connections: ReadableStream<TcpSocket>
  close: () => Promise<void>
}

/** This realm's servers by key: what an ask on the registry channel is answered from. */
const owned = new Map<string, (id: string) => void>()
let registry: BroadcastChannel | undefined

function registryChannel (): BroadcastChannel {
  if (registry === undefined) {
    registry = channel(REGISTRY)
    registry.onmessage = (event: MessageEvent) => {
      const ask = event.data as Ask
      if (ask.t === 'connect') owned.get(ask.key)?.(ask.id)
    }
  }
  return registry
}

/** Takes `key` as a server, or `null` when a server of this app holds it. */
export async function register (key: string): Promise<LocalRegistration | null> {
  if (owned.has(key)) return null
  const release = await claim(serverLock(key))
  if (release === null) return null
  if (owned.has(key)) { release(); return null }
  registryChannel()
  const waiting: TcpSocket[] = []
  let controller!: ReadableStreamDefaultController<TcpSocket>
  let wanted = false
  let open = true
  const serve = (): void => {
    const next = wanted ? waiting.shift() : undefined
    if (next === undefined) return
    wanted = false
    controller.enqueue(next)
  }
  const connections = new ReadableStream<TcpSocket>({
    start (c) { controller = c },
    pull () { wanted = true; serve() }
  }, new CountQueuingStrategy({ highWaterMark: 0 }))
  owned.set(key, (id) => {
    const wire = channel(`${REGISTRY}.${id}`)
    void hold(endLock(id, 'b')).then((releaseEnd) => {
      if (!open || releaseEnd === null) { wire.close(); releaseEnd?.(); return }
      waiting.push(endpoint(id, wire, 'b', releaseEnd))
      wire.postMessage({ t: 'accept' } satisfies Message)
      serve()
    })
  })
  return {
    connections,
    close: async () => {
      if (!open) return
      open = false
      owned.delete(key)
      release()
      for (const socket of waiting.splice(0)) await socket.close()
      controller.close()
    }
  }
}

let counter = 0

/** A connection to the server of `key`, or `null` when this app has none. */
export async function connectTo (key: string, signal: AbortSignal): Promise<TcpSocket | null> {
  if (!owned.has(key) && !await isHeld(serverLock(key))) return null
  const id = `${Math.random().toString(36).slice(2)}-${String(counter++)}`
  const release = await hold(endLock(id, 'a'))
  if (release === null) return null
  const wire = channel(`${REGISTRY}.${id}`)
  const found = await new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const settle = (value: boolean): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abandon)
      resolve(value)
    }
    const abandon = (): void => { settle(false) }
    const check = (): void => {
      if (locks() === undefined) { settle(false); return }
      void isHeld(serverLock(key)).then((held) => {
        if (held) timer = setTimeout(check, CHECK_MS)
        else settle(false)
      })
    }
    wire.onmessage = (event: MessageEvent) => { if ((event.data as Message).t === 'accept') settle(true) }
    signal.addEventListener('abort', abandon, { once: true })
    timer = setTimeout(check, locks() === undefined ? ANSWER_WAIT_MS : CHECK_MS)
    const here = owned.get(key)
    if (here !== undefined) here(id)
    else registryChannel().postMessage({ t: 'connect', key, id } satisfies Ask)
  })
  if (!found) {
    wire.postMessage({ t: 'gone' } satisfies Message)
    wire.close()
    release()
    return null
  }
  return endpoint(id, wire, 'a', release)
}
