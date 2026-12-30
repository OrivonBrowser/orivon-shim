// The page's end of a Worker's orivon.* calls. A Worker has no window.orivon
// (contextBridge reaches documents only), so each call arrives here over a
// MessagePort and is made on the page's own orivon. The Worker is the app's
// own code: it reaches exactly what the page already could.
//
// A handle a call returns stays here, named by a number; the Worker calls
// its methods by that number. Its byte streams are transferred to the
// Worker whole, a writable one through relayed-writable.ts. A stream whose
// chunks are themselves handles (TcpServer.connections) is pumped instead,
// one handle per chunk. A call marked `sync` is answered through
// sync-channel.ts instead of a message.

import type { SyncOrivonFs } from '../fs/sync-orivon.js'
import { holdsNamedFiles } from './named-files.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'
import { childIsOver, forChild } from './child-over.js'
import { pageFs, type PageMail, whileWaiting } from './page-wait.js'
import { decode, Mailbox } from './port-mailbox.js'
import { type WireError, toWireError } from './protocol.js'
import { servePicked } from './served-picks.js'
import { serveFarLocks, type FarLocks } from './far-locks.js'
import type { PickCalls } from './symbols.js'
import { isWritableDescriptor, relayWritable, type Relayed, type WritableDescriptor, type Written } from './relayed-writable.js'
import { pageLane } from './datagram-lane.js'
import { NAMES_OF, nameClock, nameClockIfAny, pathsChanged } from './name-clock.js'
import type { UdpSocket } from '../../contracts/handles.js'
import { CALL_BY, LATE, NOTICES, ReplyWriter, STORE_CHANGE, STORE_SHARED, type SharesNames, type StoreChanger, encodeReply } from './sync-channel.js'

/** The `orivon.fs` calls the page's blocking twin has a form of. */
const BLOCKING_FS = new Set(['stat', 'readFile', 'writeFile', 'mkdir', 'readdir', 'rmdir', 'utimes', 'chmod', 'rm', 'rename', 'open'])
/** What a file the page's blocking side holds open answers, under the names of `FileHandle`. */
const BLOCKING_HANDLE = ['read', 'write', 'stat', 'truncate', 'sync', 'close']

/** Streams whose chunks are handles, which structured clone cannot carry. */
const HANDLE_STREAMS = new Set(['connections'])

export type CallBody =
  | { readonly path: readonly string[], readonly args: readonly unknown[] }
  /** `sent`, on `close`: the chunks the Worker posted to each of the handle's writable streams before it, by stream number. */
  | { readonly handle: number, readonly method: string, readonly args: readonly unknown[], readonly sent?: ReadonlyArray<readonly [number, number]> }
  /** What the page's promise on a handle came to (HandleDescriptor.awaited): one call that settles when it does. */
  | { readonly handle: number, readonly awaited: string }
  /**
   * child_process's spawnSync/execSync/execFileSync (SPAWN_SYNC,
   * sync-channel.ts): not an orivon.* call, so it carries its own opaque
   * payload rather than a `path` -- worker/ must never import
   * child-process/ (which already imports worker/, and the reverse would
   * cycle), so child-process/spawn-sync.ts casts both ends of this.
   * Always answered through the sync reply channel: the point of the call
   * is a Worker blocked on its grandchild, never a postMessage.
   */
  | { readonly spawnSync: unknown }
  /** A change to the store of links, made by this realm's own `fs` (STORE_CHANGE, sync-channel.ts). */
  | { readonly storeChange: unknown }

/** `abandonable`: the Worker's call carried an AbortSignal, which cannot cross the port; a later `{ abandon: id }` stands for its abort (ADR-0071). */
export type CallRequest = CallBody & { readonly id: number, readonly sync?: true, readonly abandonable?: true, /** Not to be made after this time (CALL_BY). */ readonly by?: number, /** The realm whose memory of names follows this call by itself (NAMES_OF). */ readonly namesOf?: string, /** STORE_SHARED, as the Worker knows it. */ readonly shared?: true, /** The file opened keeps its name while it is used (by-name.ts). */ readonly byName?: true }

/** Everything call() dispatches through target() -- CallRequest minus the variants that are no orivon.* call, and the awaited one, which it answers from `awaiting`. */
type OrivonCallRequest = Exclude<CallRequest, { readonly spawnSync: unknown } | { readonly storeChange: unknown } | { readonly awaited: string }>

/**
 * child_process's spawnSync/execSync/execFileSync, served where a Worker's
 * orivon.* already is (child-process/spawn.ts's launch()). Payload and
 * result are opaque -- see CallBody's own spawnSync doc comment.
 * `registerChild`, called synchronously once the grandchild itself exists,
 * hands this server a way to kill it -- a Worker killed (or a page tab
 * closed) while blocked in spawnSync must not leave its own grandchild
 * running forever on the serving side (dispose()'s own doc comment).
 */
export type RunSpawnSync = (payload: unknown, registerChild: (kill: () => void) => void) => Promise<unknown>

export type Request =
  | CallRequest
  | { readonly pull: number }
  | { readonly cancel: number }
  | { readonly abandon: number }
  | { readonly syncBuffer: SharedArrayBuffer }
  | { readonly syncMore: true }
  /** The cells of a realm that remembers names of files (name-clock.ts). */
  | { readonly names: { readonly id: string, readonly cells: Int32Array } }
  /** The next request is in the thread's memory (`PageMail`), where a page that is waiting reads it too. */
  | { readonly 'orivon.req': true }

export interface HandleDescriptor {
  readonly __orivonHandle: number
  readonly methods: readonly string[]
  readonly data: Readonly<Record<string, unknown>>
  /** Property name to pumped-stream number. */
  readonly pumped: Readonly<Record<string, number>>
  /** A code handle (`orivon.use`'s): it never closes and has no `closed`, and the Worker builds it frozen with no prototype. */
  readonly code?: true
  /** A UDP socket's `readable` and `writable`, on a port of their own (datagram-lane.ts); `writable` is the number `written` names. */
  readonly datagrams?: { readonly port: MessagePort, readonly writable: number }
  /** It has no `closed` in the page, as a file has none: it is over once a `close` was answered, and no message says so. */
  readonly untold?: true
  /** Names of the handle's Promise-valued properties (a payment's `done`): not in `data`, each rebuilt in the Worker as one call that settles when the page's promise does. */
  readonly awaited?: readonly string[]
}

export type ServerMessage =
  /** `shared`: STORE_SHARED (sync-channel.ts). */
  | { readonly id: number, readonly ok: true, readonly value: unknown, readonly shared?: true }
  | { readonly id: number, readonly ok: false, readonly error: WireError & { readonly platformCode?: string }, readonly shared?: true }
  | { readonly closed: number, readonly error?: WireError & { readonly platformCode?: string } }
  /** A transferred writable is over: closed or aborted as the Worker asked, or failed. */
  | { readonly written: number, readonly error?: WireError & { readonly platformCode?: string } }
  | { readonly stream: number, readonly chunk?: unknown, readonly done?: true, readonly error?: WireError & { readonly platformCode?: string } }

interface LiveHandle {
  readonly handle: Record<string, unknown>
  /** A code handle: nothing to close; it lasts as long as the port. */
  readonly code?: true
  /** Its writable streams. */
  readonly writing?: readonly Written[]
  /** What a page that waits opens in the handle's place (by-name.ts). */
  named?: { readonly path: string, readonly flags: string }
  /** Closes the file until the next call opens it again (named-files.ts). */
  readonly giveBack?: () => Promise<void>
}

export interface OrivonServer {
  /** Closes every handle the Worker still holds: a Worker that ends leaves nothing open in the broker. */
  dispose (): Promise<void>
}

type BlockingFile = Record<string, ((...args: unknown[]) => unknown) | undefined>

/**
 * A call on a file that other realms write too, which sees what they wrote before it and is seen by them once it returns:
 * the page's blocking files keep the bytes they read and post what they write.
 */
function exactly (file: BlockingFile, method: string, args: unknown[]): unknown {
  if (method === 'read' || method === 'stat') file.invalidate?.()
  const value = file[method]!(...args)
  if (method === 'write' || method === 'truncate') file.sync!()
  return value
}

/** The page's blocking files have no room for this one: only the helper has, or a handle. */
const isTooLarge = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ERR_ORIVON_FS_SYNC_UNSUPPORTED'

/** Whether a call only reads, so that it can be made twice. */
function onlyLooks (request: CallRequest): boolean {
  if ('method' in request) return request.method === 'read' || request.method === 'stat'
  return 'path' in request && request.path[0] === 'fs' && ['stat', 'readFile', 'readdir'].includes(request.path[1] ?? '')
}

function isHandle (value: unknown): value is Record<string, unknown> & { close: () => Promise<void> } {
  return typeof value === 'object' && value !== null &&
    typeof (value as { id?: unknown }).id === 'string' && typeof (value as { close?: unknown }).close === 'function'
}

/** A handle whose streams carry datagrams: the only kind that says which it could not send. */
function isUdpSocket (handle: object): handle is UdpSocket {
  const { readable, writable, refusals } = handle as Partial<UdpSocket>
  return refusals instanceof ReadableStream && readable instanceof ReadableStream && writable instanceof WritableStream
}

/** What `orivon.use` hands out: frozen, no prototype, a string `code` and functions, nothing else (no getter, no symbol). */
function isCodeHandle (value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== null || !Object.isFrozen(value)) return false
  let named = false
  for (const key of Reflect.ownKeys(value)) {
    const member = Object.getOwnPropertyDescriptor(value, key)?.value as unknown
    if (key === 'code') named = typeof member === 'string'
    else if (typeof key !== 'string' || typeof member !== 'function') return false
  }
  return named
}

/** What a code handle's function that streams its result gives: frozen, no prototype, `cancel`, and an async iterator a Worker's port cannot carry. */
function isCodeStream (value: unknown): value is { cancel: () => void } {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === null && Object.isFrozen(value) &&
    typeof (value as { cancel?: unknown }).cancel === 'function' && typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === 'function'
}

/** The names a code handle's functions go by, in a fixed order. */
function codeHandleMethods (handle: Record<string, unknown>): string[] {
  return Object.keys(handle).filter((name) => name !== 'code').sort()
}

function isStream (value: unknown): value is ReadableStream | WritableStream {
  return value instanceof ReadableStream || value instanceof WritableStream
}

/** Own and inherited property names, since a handle may be a class instance. */
function propertyNames (value: object): string[] {
  const names = new Set<string>()
  for (let object: object | null = value; object !== null && object !== Object.prototype; object = Object.getPrototypeOf(object)) {
    for (const name of Object.getOwnPropertyNames(object)) if (name !== 'constructor') names.add(name)
  }
  return [...names]
}

function wireErrorOf (error: unknown): WireError & { platformCode?: string } {
  const platformCode = (error as { platformCode?: unknown } | null)?.platformCode
  return { ...toWireError(error), ...(typeof platformCode === 'string' ? { platformCode } : {}) }
}

/**
 * What a Worker sees when its reply could not be written at all: fixed and
 * short, never the failed write's own error text, which may be exactly what
 * made it too large to write in the first place. `'limit'`, not
 * `'unavailable'`: errors.ts documents `'unavailable'` as a call the SAME
 * grant may still succeed on later, but a reply this large crosses
 * ReplyWriter's fixed MAX_REPLY_LENGTH header on every retry, not just this one.
 */
const FALLBACK_REPLY_ERROR: WireError = { name: 'OrivonShimError', message: 'the reply to this call was too large to deliver', code: 'limit' }

function notSynchronous (): Error {
  return Object.assign(new Error('a stream, a code handle or a handle holding a promise cannot be returned by a synchronous call'), { name: 'OrivonShimError', reason: 'not-applicable' })
}

/** The one of fs/notices.ts's messages this file reads: a change to the link store. */
interface StoreNotice { readonly t: string, readonly change?: { readonly kind: string, readonly hard?: boolean } }

/**
 * Set by a Worker that made the site's first hard link by itself, which it does where the page has no `fs` to ask, and by the
 * notice of another tab's, posted before that tab moves a byte: the Workers served here are told from here.
 */
let heard = false
let listening: OriginChannel<StoreNotice> | undefined

function hear (): void {
  heard = true
  ;(globalThis as SharesNames)[STORE_SHARED]?.(true)
  listening?.close()
}

function listen (): void {
  if (heard || listening !== undefined || typeof BroadcastChannel === 'undefined') return
  listening = originChannel<StoreNotice>(NOTICES)
  listening.onmessage = ({ data }) => {
    if (data.t === 'store' && data.change?.kind === 'links' && data.change.hard === true) hear()
  }
}

const sharing = (): { shared?: true } => heard || (globalThis as SharesNames)[STORE_SHARED]?.() === true ? { shared: true } : {}

function isPlainData (value: unknown): boolean {
  return typeof value !== 'object' || value === null || ArrayBuffer.isView(value) || value instanceof ArrayBuffer
}

/** Whether a synchronous reply can carry `value`: no stream, no promise (which would arrive as `{}`), and no handle whose streams are pumped. */
function crossesSynchronously (value: unknown): boolean {
  if (isStream(value) || isCodeHandle(value) || value instanceof Promise) return false
  if (isHandle(value)) {
    return propertyNames(value).every((name) => !HANDLE_STREAMS.has(name) &&
      (name === 'closed' || typeof value[name] === 'function' || crossesSynchronously(value[name])))
  }
  if (Array.isArray(value)) return value.every(crossesSynchronously)
  return isPlainData(value) || Object.values(value as object).every(crossesSynchronously)
}

/** Closes what a refused synchronous reply would have carried, so the page keeps nothing open for it. */
function release (value: unknown): void {
  if (value instanceof ReadableStream) void value.cancel().catch(() => {})
  else if (value instanceof WritableStream) void value.abort().catch(() => {})
  else if (isCodeHandle(value)) return
  else if (isHandle(value)) void value.close().catch(() => {})
  else if (Array.isArray(value)) value.forEach(release)
  else if (!isPlainData(value)) Object.values(value as object).forEach(release)
}

/** A Worker's reply channel; one the page cannot write into is ignored, and that Worker's synchronous calls go unanswered. */
function channelOf (buffer: unknown): ReplyWriter | undefined {
  try {
    return new ReplyWriter(buffer)
  } catch {
    return undefined
  }
}

export function serveOrivon (port: MessagePort, orivon: object, runSpawnSync?: RunSpawnSync, mail?: PageMail, picks?: PickCalls, locks?: FarLocks): OrivonServer {
  const handles = new Map<number, LiveHandle>()
  /** The number a code handle was given, by its code and function names: a handle's functions only ask the page for that code's function, so one stands for every later handle that looks the same, and a Worker that asks again and again adds nothing. */
  const codeHandles = new Map<string, number>()
  /** The promises on handles this server described, by handle number and property name: all a Worker's `awaited` call can reach, each served once. Kept apart from `handles` so a handle that closes before the Worker's call arrives still answers it. */
  const awaiting = new Map<number, Map<string, Promise<unknown>>>()
  const readers = new Map<number, ReadableStreamDefaultReader<unknown>>()
  /** The writable streams a Worker holds, until each is over. */
  const writables = new Map<number, Written>()
  /** Every spawnSync grandchild currently running on this server's behalf -- killed by dispose(), never otherwise (each entry removes itself once its own call finishes, win or lose). */
  const liveSpawnSync = new Set<() => void>()
  /** The calls a Worker may still abandon, by call id. */
  const abandoning = new Map<number, AbortController>()
  let replies: ReplyWriter | undefined
  let nextId = 1
  let disposed = false
  const clocks = new Set<string>()

  const post = (message: ServerMessage, transfer: Transferable[] = []): void => { port.postMessage(message, transfer) }
  listen()

  const encode = (value: unknown, transfer: Transferable[]): unknown => {
    if (value instanceof WritableStream) return relay(value, transfer)
    if (isStream(value)) { transfer.push(value as unknown as Transferable); return value }
    if (isCodeHandle(value)) return describeCode(value)
    if (isHandle(value)) return describe(value, transfer)
    if (Array.isArray(value)) return value.map((item) => encode(item, transfer))
    if (isPlainData(value)) return value
    return Object.fromEntries(Object.entries(value as object).map(([key, item]) => [key, encode(item, transfer)]))
  }

  const writableOver = (id: number) => (error?: unknown): void => {
    writables.delete(id)
    if (!disposed) post({ written: id, ...(error === undefined ? {} : { error: wireErrorOf(error) }) })
  }

  const relay = (stream: WritableStream<unknown>, transfer: Transferable[]): WritableDescriptor => {
    const id = nextId++
    const relayed = relayWritable(stream, writableOver(id))
    writables.set(id, relayed.written)
    transfer.push(relayed.stream as unknown as Transferable)
    return { __orivonWritable: id, stream: relayed.stream }
  }

  const laneFor = (socket: UdpSocket, writing: Written[], transfer: Transferable[]): NonNullable<HandleDescriptor['datagrams']> => {
    const id = nextId++
    const { port, written } = pageLane(socket.readable, socket.writable, wireErrorOf, writableOver(id))
    writables.set(id, written)
    writing.push(written)
    transfer.push(port)
    return { port, writable: id }
  }

  const describe = (handle: Record<string, unknown>, transfer: Transferable[]): HandleDescriptor => {
    const id = nextId++
    const writing: Written[] = []
    handles.set(id, { handle, writing })
    const methods: string[] = []
    const data: Record<string, unknown> = {}
    const pumped: Record<string, number> = {}
    const promises = new Map<string, Promise<unknown>>()
    const datagrams = isUdpSocket(handle) ? laneFor(handle, writing, transfer) : undefined
    for (const name of propertyNames(handle)) {
      if (name === 'closed' || (datagrams !== undefined && (name === 'readable' || name === 'writable'))) continue
      const value = handle[name]
      if (typeof value === 'function') methods.push(name)
      else if (value instanceof Promise) promises.set(name, value)
      else if (value instanceof ReadableStream && HANDLE_STREAMS.has(name)) pumped[name] = pump(value)
      else {
        const encoded = data[name] = encode(value, transfer)
        const relayed = isWritableDescriptor(encoded) ? writables.get(encoded.__orivonWritable) : undefined
        if (relayed !== undefined) writing.push(relayed)
      }
    }
    if (promises.size > 0) awaiting.set(id, promises)
    const closed = handle.closed as Promise<void> | undefined
    void closed?.then(
      () => { handles.delete(id); post({ closed: id }) },
      (error: unknown) => { handles.delete(id); post({ closed: id, error: wireErrorOf(error) }) }
    )
    return { __orivonHandle: id, methods, data, pumped, ...(closed === undefined ? { untold: true } : {}), ...(datagrams === undefined ? {} : { datagrams }), ...(promises.size === 0 ? {} : { awaited: [...promises.keys()] }) }
  }

  const describeCode = (handle: Record<string, unknown>): HandleDescriptor => {
    const methods = codeHandleMethods(handle)
    const key = `${handle.code as string}\n${methods.join(',')}`
    let id = codeHandles.get(key)
    if (id === undefined) {
      id = nextId++
      codeHandles.set(key, id)
      handles.set(id, { handle, code: true })
    }
    return { __orivonHandle: id, methods, data: { code: handle.code }, pumped: {}, code: true }
  }

  const pump = (stream: ReadableStream<unknown>): number => {
    const id = nextId++
    readers.set(id, stream.getReader())
    return id
  }

  const pull = async (id: number): Promise<void> => {
    const reader = readers.get(id)
    if (reader === undefined) return
    try {
      const { done, value } = await reader.read()
      if (done) { readers.delete(id); post({ stream: id, done: true }); return }
      const transfer: Transferable[] = []
      post({ stream: id, chunk: encode(value, transfer) }, transfer)
    } catch (error) {
      readers.delete(id)
      post({ stream: id, error: wireErrorOf(error) })
    }
  }

  /** A closed handle that has no `closed` to say so, as a file's: one Worker may open and close millions before it ends. */
  const forget = (id: number): void => {
    const live = handles.get(id)
    if (live === undefined || live.code === true || live.handle.closed !== undefined) return
    handles.delete(id)
    awaiting.delete(id)
    blockingFiles.delete(id)
  }

  /** What a Worker's `awaited` call waits on: a promise recorded when its handle was described, taken once, and nothing it merely names. */
  const awaitedOf = (handle: number, name: string): Promise<unknown> => {
    const promises = typeof handle === 'number' ? awaiting.get(handle) : undefined
    const promise = promises?.get(name)
    if (promises === undefined || promise === undefined) throw Object.assign(new Error(`handle ${String(handle)} has no awaited value ${String(name)}`), { name: 'OrivonError', code: 'closed' })
    promises.delete(name)
    if (promises.size === 0) awaiting.delete(handle)
    return promise
  }

  const target = (request: OrivonCallRequest): { fn: unknown, self: unknown } => {
    if ('handle' in request) {
      const live = handles.get(request.handle)
      if (live === undefined) throw Object.assign(new Error('handle is closed'), { name: 'OrivonError', code: 'closed' })
      return { fn: live.handle[request.method], self: live.handle }
    }
    let self: unknown = orivon
    let fn: unknown = orivon
    for (const key of request.path) {
      self = fn
      fn = typeof fn === 'object' && fn !== null && Object.hasOwn(fn, key) ? (fn as Record<string, unknown>)[key] : undefined
    }
    return { fn, self }
  }

  /**
   * A synchronous reply that fails to encode becomes an error reply, never
   * silence: the Worker is waiting on it. `onEncodeFailure`, when given,
   * runs before that substitution -- the only place a SUCCESSFUL reply's own
   * encode failure (a BigInt property, say: crossesSynchronously accepts it,
   * encodeReply's JSON.stringify does not) is ever visible, since this
   * function recovers from it internally and the bytes it returns instead
   * normally reach `replies.send` and succeed.
   */
  const encodeSync = (reply: ServerMessage, onEncodeFailure?: () => void): Uint8Array => {
    try {
      return encodeReply(reply)
    } catch (error) {
      onEncodeFailure?.()
      return encodeReply({ id: 'id' in reply ? reply.id : 0, ok: false, error: wireErrorOf(error) })
    }
  }

  /** `run`, unless the time its call had is over. A serving Worker's own call to its page has the same time. */
  const inTime = (by: number | undefined, run: () => unknown): unknown => {
    if (by === undefined) return run()
    if (Date.now() > by) throw Object.assign(new Error('the call came too late to be made'), { name: 'OrivonShimError', code: LATE })
    const further = (orivon as { [CALL_BY]?: (by: number, run: () => unknown) => unknown })[CALL_BY]
    return further === undefined ? run() : further(by, run)
  }

  /** `run`, a call of the Worker's or of one it serves, made for that one: whoever counts the changes to names leaves it out. */
  const forWhom = (request: CallRequest, run: () => unknown): unknown => {
    const further = request.namesOf === undefined ? undefined : (orivon as { [NAMES_OF]?: (id: string | undefined, run: () => unknown) => unknown })[NAMES_OF]
    return further === undefined ? run() : further(request.namesOf, run)
  }
  /** What the other realms remember of the names this call changed is old. */
  const countNames = (request: CallRequest, failed: boolean): void => {
    const clock = 'path' in request && request.path[0] === 'fs' ? nameClockIfAny() : undefined
    if (clock === undefined || clock.served || !('path' in request)) return
    // A tree may be gone in part.
    if (failed && request.path[1] !== 'rm') return
    const paths = pathsChanged(request.path[1], request.args)
    if (paths.length > 0) clock.changed(paths, request.namesOf)
  }

  const call = async (request: CallRequest): Promise<void> => {
    const sync = request.sync === true
    if (request.shared === true && !heard) hear()
    if (sync && queue !== undefined && onlyLooks(request)) looking.set(request.id, request)
    const transfer: Transferable[] = []
    let reply: ServerMessage
    // What a SUCCESSFUL reply's `value` encodes, kept so a refused reply can release it --
    // encode() has already run by then (describe() registers a handle the moment it is seen,
    // never when the Worker actually receives its number), so this is the only reference left.
    let carried: unknown
    try {
      let value: unknown
      if ('spawnSync' in request) {
        if (runSpawnSync === undefined) throw new Error('orivon has no method child_process.spawnSync')
        let kill: (() => void) | undefined
        try {
          value = await runSpawnSync(request.spawnSync, (childKill) => { kill = childKill; liveSpawnSync.add(childKill) })
        } finally {
          if (kill !== undefined) liveSpawnSync.delete(kill)
        }
      } else if ('awaited' in request) {
        if (sync) throw notSynchronous()
        value = await awaitedOf(request.handle, request.awaited)
      } else if ('method' in request && request.method === 'close' && !handles.has(request.handle)) {
        // Closed already: a second close does nothing.
        value = undefined
      } else if ('storeChange' in request) {
        // This realm's own `fs` tells it on, and keeps its table of links by it; that of a child that is over is asked for nothing.
        const further = childIsOver() ? (orivon as { [STORE_CHANGE]?: StoreChanger })[STORE_CHANGE] : undefined
        value = await forChild(() => further === undefined ? (globalThis as { [STORE_CHANGE]?: (order: unknown) => Promise<unknown> })[STORE_CHANGE]?.(request.storeChange) : further.ask(request.storeChange))
      } else {
        // Opened while the page waited, a file others write too is held as any other from here on.
        if ('handle' in request && !waiting && blockingFiles.get(request.handle)?.named === true) handleFor(request.handle)
        const before = 'sent' in request ? request.sent?.flatMap(([id, count]) => writables.get(id)?.written(count) ?? []) ?? [] : []
        if (before.length > 0) await Promise.all(before)
        const { fn, self } = 'path' in request && request.path[0] === 'picked'
          ? { fn: async (...args: unknown[]) => await servePicked(orivon, request.path[1] ?? '', args, picks), self: undefined }
          : 'path' in request && request.path[0] === 'locks'
            ? { fn: async (...args: unknown[]) => await serveFarLocks(orivon, request.path[1] ?? '', args, locks), self: undefined }
            : target(request)
        // The one member of orivon that is a value: a Worker reads it by calling it.
        const held = 'path' in request && request.path.join('.') === 'app.undeclaredResources' && typeof fn === 'object' && fn !== null
        if (!held && typeof fn !== 'function') throw new TypeError(`orivon has no method ${'path' in request ? request.path.join('.') : request.method}`)
        // Its Worker is gone, and another realm may already have what it held.
        if (disposed) throw new Error('the Worker that asked has gone')
        const args = [...request.args]
        if (request.abandonable === true && 'path' in request && request.path[0] === 'net' && (request.path[1] === 'connect' || request.path[1] === 'connectSecure') &&
          typeof args[0] === 'object' && args[0] !== null) {
          const controller = new AbortController()
          abandoning.set(request.id, controller)
          args[0] = { ...args[0], signal: controller.signal }
        }
        try {
          value = held ? fn : await inTime(request.by, () => forWhom(request, () => forChild(() => (fn as (...args: unknown[]) => unknown).apply(self, args))))
        } catch (error) {
          if (!('method' in request) || !outgrown(request.handle, error)) throw error
          value = await inTime(request.by, () => forChild(() => (target(request).fn as (...args: unknown[]) => unknown)(...args)))
        } finally {
          abandoning.delete(request.id)
        }
        countNames(request, false)
        if ('method' in request && request.method === 'close') forget(request.handle)
      }
      // A Worker's port carries no async iterator: the stream is ended at once, so the page that answers it is not left waiting for reads.
      if (isCodeStream(value)) {
        value.cancel()
        throw Object.assign(new Error('a function of a code that streams its result cannot be called from a Worker'), { name: 'OrivonError', code: 'unavailable' })
      }
      // dispose() ran while this call was still pending: no Worker is left to receive what it returned, so a handle
      // is closed here rather than kept open in the broker for nobody.
      if (disposed) {
        release(value)
        if (!sync) return
        throw new Error('the Worker that asked has gone')
      }
      if (sync && !crossesSynchronously(value)) {
        release(value)
        throw notSynchronous()
      }
      carried = value
      const encoded = encode(value, transfer)
      if ('path' in request && request.byName === true) {
        const live = handles.get((encoded as HandleDescriptor).__orivonHandle)
        if (live !== undefined) live.named = { path: String(request.args[0]), flags: request.args[1] === 'r' ? 'r' : 'r+' }
      }
      reply = { id: request.id, ok: true, value: encoded, ...sharing() }
    } catch (error) {
      countNames(request, true)
      reply = { id: request.id, ok: false, error: wireErrorOf(error), ...sharing() }
    }
    looking.delete(request.id)
    // Answered by a page that waited: this answer is late.
    if (answered.delete(request.id)) return
    if (sync) {
      // Released at most once, and only for a SUCCESSFUL reply: whichever of encodeSync's own
      // catch (an encode failure of this reply, invisible to everything below it) or the send
      // catch just below (a write ReplyWriter refused) finds this reply cannot reach the Worker
      // as built releases what it carried, the same way notSynchronous's own refusal already
      // does for a value that never got this far -- the Worker never receives the handle
      // numbers this reply's encode() already registered, so nothing else will ever close them.
      let released = false
      const releaseCarriedOnce = (): void => {
        if (reply.ok && !released) { released = true; release(carried) }
      }
      try {
        replies?.send(encodeSync(reply, releaseCarriedOnce))
      } catch {
        // The writer refused this reply (too large for the length header, most often): a fixed,
        // short fallback replaces it -- never one built from the refusal's own error, which may
        // be exactly as large as what was refused.
        releaseCarriedOnce()
        try {
          replies?.send(encodeSync({ id: request.id, ok: false, error: FALLBACK_REPLY_ERROR }))
        } catch (error) {
          // ReplyWriter exposes no way to release a waiting Worker without writing it a reply,
          // so if even this cannot be written, the Worker stays blocked in Atomics.wait -- this
          // is the last thing that can be done.
          console.error('[orivon] a synchronous reply could not be delivered to its Worker:', error)
        }
      }
    } else post(reply, transfer)
  }

  const dispatch = (request: Request): void => {
    if ('orivon.req' in request) drain(dispatch)
    else if ('pull' in request) void pull(request.pull)
    else if ('cancel' in request) { void readers.get(request.cancel)?.cancel(); readers.delete(request.cancel) }
    else if ('abandon' in request) abandoning.get(request.abandon)?.abort()
    else if ('syncBuffer' in request) replies = channelOf(request.syncBuffer)
    else if ('syncMore' in request) replies?.more()
    else if ('names' in request) {
      nameClock().hold(request.names.id, request.names.cells)
      clocks.add(request.names.id)
    }
    // A thread's file is opened through the page's blocking `fs` where the page may wait on the thread: a file opened
    // the other way needs the event loop for every later write and close, which a waiting page holds (`thread-stream`
    // ends its thread from the program's `exit`, and waits for the file to close). One of a known name is not: a page that waits makes the
    // call on its name, and with no helper the page's own files are written whole, which a program or a child would read half of.
    else if (!(queue !== undefined && request.byName !== true && 'path' in request && request.path[0] === 'fs' && request.path[1] === 'open' && answerNow(request))) void call(request)
  }

  // ---- while the page waits (page-wait.ts) ----------------------------

  const queue = mail === undefined ? undefined : new Mailbox(mail.requests)
  queue?.attach()
  if (mail !== undefined) replies = channelOf(mail.replies)
  /** Files opened where the page may wait, and as what: their methods are called at once, with no turn of the event loop. */
  const blockingFiles = new Map<number, { readonly path: string, readonly flags: string, readonly named: boolean }>()
  /** The page waits now, so that nothing that needs its event loop is answered. */
  let waiting = false

  /**
   * A handle in the place of a blocking file that has grown past what the page's channel carries. Every call from here on
   * is made on it, in the order they come. False for any other handle, and while the page waits.
   */
  const outgrown = (id: number, error: unknown): boolean => isTooLarge(error) && !waiting && handleFor(id)

  /** A handle in the place of a blocking file, for every call from here on. */
  const handleFor = (id: number): boolean => {
    const opened = blockingFiles.get(id)
    if (opened === undefined) return false
    blockingFiles.delete(id)
    // Writes back what it holds.
    ;(handles.get(id)?.handle as BlockingFile).close!()
    const { path, flags, named } = opened
    // Neither cut short again nor refused for being there.
    openAgain(id, path, flags.includes('w') ? 'r+' : flags.replace('x', ''), named)()
    return true
  }

  /** Puts in the place of handle `id` one of the file at `path`, opened by the first call on it, or by calling what this answers. */
  const openAgain = (id: number, path: string, flags: string, named: boolean): () => void => {
    const { fs } = orivon as { fs: { open: (path: string, flags: string) => Promise<Record<string, (...args: unknown[]) => unknown>> } }
    let handle: ReturnType<typeof fs.open> | undefined
    /** What `handle` came to. */
    let opened: Awaited<ReturnType<typeof fs.open>> | undefined
    const open = (): ReturnType<typeof fs.open> => {
      if (handle === undefined) {
        const asked = handle = fs.open(path, flags)
        asked.then((file) => { if (handle === asked) opened = file }, () => {})
      }
      return handle
    }
    const members = Object.fromEntries(BLOCKING_HANDLE.map((method) => [method, async (...args: unknown[]) => await (await open())[method]!(...args)]))
    members.close = async () => {
      try {
        if (handle !== undefined) await (await handle)['close']!()
      } finally {
        handles.delete(id)
        post({ closed: id })
      }
    }
    // Given back again, it is opened again by the call after that. Whoever asks may not return before it needs the file closed, so the
    // close is asked for at once; one still being opened is closed as soon as it is there.
    const giveBack = async (): Promise<void> => {
      const [was, file] = [handle, opened]
      handle = opened = undefined
      await (file ?? await was)?.['close']!()
    }
    handles.set(id, { handle: members, giveBack, ...(named ? { named: { path, flags: flags === 'r' ? 'r' : 'r+' } } : {}) })
    return () => { void open() }
  }

  const holdsNoMore = holdsNamedFiles((is) => {
    let any = false
    for (const [id, { handle, named, giveBack }] of handles) {
      if (named === undefined || blockingFiles.has(id) || !is(named.path)) continue
      any = true
      if (giveBack !== undefined) { void giveBack().catch(() => {}); continue }
      void (handle.close as () => Promise<void>)().catch(() => {})
      openAgain(id, named.path, named.flags, true)
    }
    return any
  })

  /** Synchronous calls that change nothing, asked before the page waited and not answered yet: a wait makes them again. */
  const looking = new Map<number, CallRequest>()
  /** Those a wait answered. */
  const answered = new Set<number>()

  /** A call on a file opened before the page waited, made on the file of its name; the next may be made on the handle again, so this one is waited for. */
  const callByName = (fs: SyncOrivonFs, live: LiveHandle, method: string, args: unknown[]): unknown => {
    if (method === 'close') {
      void (live.handle.close as () => Promise<void>)().catch(() => {})
      return undefined
    }
    const file = fs.open!(live.named!.path, live.named!.flags) as unknown as BlockingFile
    try {
      return exactly(file, method, args)
    } finally {
      file.close!()
    }
  }

  const drain = (each: (request: Request) => void): void => {
    for (let record = queue?.peek(); record !== undefined; record = queue?.peek()) {
      queue?.shift()
      each(decode(record.bytes) as Request)
    }
  }

  /** `request` answered now from the page's blocking `fs`, or false where that has no form of it. */
  const answerNow = (request: CallRequest): boolean => {
    const blocking = pageFs()
    if (blocking === undefined || 'spawnSync' in request || 'storeChange' in request || 'awaited' in request) return false
    let run: (...args: unknown[]) => unknown
    let opens = false
    if ('handle' in request) {
      const live = handles.get(request.handle)
      if (blockingFiles.has(request.handle)) run = (...args) => (live?.handle[request.method] as (...all: unknown[]) => unknown)(...args)
      else if (live?.named !== undefined && BLOCKING_HANDLE.includes(request.method) && blocking.fs() !== undefined) run = (...args) => callByName(blocking.forFiles(), live, request.method, args)
      else return false
    } else {
      const [name, member] = request.path
      if (name !== 'fs' || member === undefined || !BLOCKING_FS.has(member) || blocking.fs() === undefined) return false
      // A browser without the member answers through the call's own route, which says so.
      if (member !== 'open' && typeof (blocking.fs() as unknown as Record<string, unknown>)[member] !== 'function') return false
      opens = member === 'open'
      const fs = (opens ? blocking.forFiles() : blocking.fs()) as unknown as Record<string, (...all: unknown[]) => unknown>
      run = (...args) => fs[member]!(...args)
    }
    let reply: ServerMessage
    try {
      let value = blocking.retried(() => inTime(request.by, () => run(...request.args)))
      if (opens) {
        const id = nextId++
        const file = value as BlockingFile
        const make = 'path' in request && request.byName === true ? exactly : (each: BlockingFile, method: string, args: unknown[]) => each[method]!(...args)
        handles.set(id, { handle: Object.fromEntries(BLOCKING_HANDLE.map((method) => [method, (...args: unknown[]) => make(file, method, args)])) })
        blockingFiles.set(id, { path: String(request.args[0]), flags: String(request.args[1] ?? 'r'), named: 'path' in request && request.byName === true })
        value = { __orivonHandle: id, methods: BLOCKING_HANDLE, data: {}, pumped: {} } satisfies HandleDescriptor
      }
      reply = { id: request.id, ok: true, value }
    } catch (error) {
      // Too large for a page with no helper: the handle answers it once the page has returned.
      if (isTooLarge(error)) return false
      reply = { id: request.id, ok: false, error: wireErrorOf(error) }
    }
    countNames(request, !reply.ok)
    if (request.sync === true) replies?.send(encodeSync(reply))
    else post(reply)
    if ('handle' in request && request.method === 'close') {
      handles.delete(request.handle)
      blockingFiles.delete(request.handle)
      post({ closed: request.handle })
    }
    return true
  }

  const stopWaiting = queue === undefined
    ? undefined
    : whileWaiting(() => {
      waiting = true
      try {
        for (const [id, request] of looking) {
          looking.delete(id)
          if (answerNow(request)) answered.add(id)
        }
        drain((request) => { if (!('id' in request) || !answerNow(request)) dispatch(request) })
      } finally {
        waiting = false
      }
    })

  port.onmessage = (event: MessageEvent<Request>) => { dispatch(event.data) }

  return {
    dispose: async () => {
      disposed = true
      for (const id of clocks) nameClockIfAny()?.drop(id)
      stopWaiting?.()
      holdsNoMore()
      port.onmessage = null
      port.close()
      for (const reader of readers.values()) void reader.cancel().catch(() => {})
      readers.clear()
      // A spawnSync grandchild does not belong to any handle above (its own
      // ChildProcess is never exposed to the Worker that asked -- only the
      // wire result is): without this, a Worker killed mid-spawnSync leaves
      // it running forever on this side (finding 20).
      for (const controller of abandoning.values()) controller.abort()
      for (const kill of liveSpawnSync) kill()
      liveSpawnSync.clear()
      const open = [...handles.values()].filter((live) => live.code !== true)
      handles.clear()
      codeHandles.clear()
      awaiting.clear()
      await Promise.allSettled(open.map(async ({ handle, writing = [] }) => {
        // In this turn unless something the Worker wrote is still being written: what it held may be asked for at once.
        const before = writing.flatMap((relayed) => relayed.written(relayed.arrived) ?? [])
        if (before.length > 0) await Promise.all(before)
        await forChild(() => (handle.close as () => Promise<void>)())
      }))
    }
  }
}
