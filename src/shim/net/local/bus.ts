// The wire of local sockets: how one part of an app (the page, a Worker, a forked child) reaches a server another part
// holds, over the app's channels (../../origin-channel.ts). A server registers its key; a connect asks on one channel
// every part hears, and the connection that follows has a channel of its own, which carries the bytes, the half-close
// and the credit that keeps a fast writer behind a slow reader. Web Locks, where the platform has them, say whether a
// key has a live server and whether the other end of a connection is still there, so a Worker that is ended is noticed
// as a process that exits is. A page and its forked child see none of each other's locks: between them a server is
// there while its own channel is open, and an end while the connection's is.

import type { TcpSocket } from '../../../contracts/handles.js'
import { codedError } from '../../node-errors.js'
import { arrived } from '../../fs/outside.js'
import { originChannel, originHub, type OriginChannel } from '../../origin-channel.js'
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

const wireOf = (id: string): OriginChannel<Message> => originChannel<Message>(`${REGISTRY}.${id}`, 'pair')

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

/** Whether a part this one shares no lock manager with serves `key`. */
const servedAcross = async (key: string): Promise<boolean> => await originHub().askAcross(serverLock(key))

/** A systemError-shaped failure a write on a socket whose peer is gone gets. */
function brokenPipe (): Error {
  return Object.assign(codedError(Error, 'EPIPE', 'write EPIPE'), { errno: -32, syscall: 'write' })
}

/** One end of a connection. */
export interface LocalConnection extends TcpSocket {
  /** Settles once the other end has closed or its realm is over: nobody reads what is written from then on. */
  readonly left: Promise<void>
}

/** One end of a connection, as the `TcpSocket` a `net.Socket` reads and writes. `across`: the other end is in the other partition. */
function endpoint (id: string, wire: OriginChannel<Message>, side: 'a' | 'b', release: () => void, across: boolean): LocalConnection {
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
  let resolveLeft!: () => void
  const left = new Promise<void>((resolve) => { resolveLeft = resolve })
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
    resolveLeft()
    for (const waiting of drain) waiting.reject(brokenPipe())
    drain = []
    serve()
  }

  wire.onmessage = ({ data: message }) => {
    arrived()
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

  const lost = (): void => { setTimeout(() => { if (!closed && !peerGone) peerLeft() }, LAST_WORDS_MS) }
  if (across) {
    wire.onaway = lost
    if (!wire.across) lost()
  } else locks()?.request(endLock(id, side === 'a' ? 'b' : 'a'), { signal: watch.signal }, lost).catch(() => {})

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
    left,
    close: async () => { finish() },
    readable,
    writable,
    remoteAddress: undefined as unknown as string,
    remotePort: undefined as unknown as number,
    localAddress: undefined as unknown as string,
    localPort: undefined as unknown as number,
    setNoDelay: async () => {},
    setKeepAlive: async () => {}
  } as LocalConnection
}

export interface LocalRegistration {
  readonly connections: ReadableStream<TcpSocket>
  close: () => Promise<void>
}

/** This realm's servers by key: what an ask on the registry channel is answered from. */
const owned = new Map<string, (id: string, across: boolean) => void>()
let registry: OriginChannel<Ask> | undefined

function registryChannel (): OriginChannel<Ask> {
  if (registry === undefined) {
    registry = originChannel<Ask>(REGISTRY)
    registry.onmessage = ({ data: ask, across }) => { arrived(); if (ask.t === 'connect') owned.get(ask.key)?.(ask.id, across) }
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
  // Nothing is posted on it: that it is open is what the other partition reads.
  const served = originChannel(serverLock(key))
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
  owned.set(key, (id, across) => {
    const wire = wireOf(id)
    void hold(endLock(id, 'b')).then((releaseEnd) => {
      if (!open || releaseEnd === null) { wire.close(); releaseEnd?.(); return }
      waiting.push(endpoint(id, wire, 'b', releaseEnd, across))
      wire.postMessage({ t: 'accept' })
      serve()
    })
  })
  const close = async (): Promise<void> => {
    if (!open) return
    open = false
    owned.delete(key)
    served.close()
    release()
    for (const socket of waiting.splice(0)) await socket.close()
    controller.close()
  }
  // Asked last: a connect made in the turn of the listen finds the server, as it does in Node.
  if (await servedAcross(key)) { await close(); return null }
  return { connections, close }
}

let counter = 0

/** A connection to the server of `key`, or `null` when this app has none. */
export async function connectTo (key: string, signal: AbortSignal): Promise<LocalConnection | null> {
  const isServed = async (): Promise<boolean> => owned.has(key) || await isHeld(serverLock(key)) || await servedAcross(key)
  if (!await isServed()) return null
  const id = `${Math.random().toString(36).slice(2)}-${String(counter++)}`
  const release = await hold(endLock(id, 'a'))
  if (release === null) return null
  const wire = wireOf(id)
  let across = false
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
      void isServed().then((served) => {
        if (served) timer = setTimeout(check, CHECK_MS)
        else settle(false)
      })
    }
    wire.onmessage = (message) => {
      arrived()
      if (message.data.t !== 'accept') return
      across = message.across
      settle(true)
    }
    signal.addEventListener('abort', abandon, { once: true })
    timer = setTimeout(check, locks() === undefined ? ANSWER_WAIT_MS : CHECK_MS)
    const here = owned.get(key)
    if (here !== undefined) here(id, false)
    else registryChannel().postMessage({ t: 'connect', key, id })
  })
  if (!found) {
    wire.postMessage({ t: 'gone' })
    wire.close()
    release()
    return null
  }
  return endpoint(id, wire, 'a', release, across)
}
