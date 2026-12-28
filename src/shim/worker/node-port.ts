// Node's MessagePort shape over a web MessagePort: an `on('message', ...)`
// listener gets the value, not the event; `addEventListener('message', ...)`
// and the `onmessage`/`onmessageerror` attributes get a real `MessageEvent`,
// as Node's own does (measured); either form starts the port, matching
// MessagePort.start()'s own note that assigning `onmessage` does the same.
// The underlying port's own native 'close' -- which fires for either twin
// when the other one closes, not only the one `.close()` was called on
// (measured) -- says the other end is gone: the wrapper keeps what reached it,
// stays open while any of it is unread, and emits 'close' once it is not, as
// Node's does (the native event itself comes only once the port is started and
// has dispatched its last message). A port arriving in a
// message, or passed in a transfer list, is wrapped or unwrapped wherever a
// structured clone finds it (deep-map.ts: plain objects, arrays, Maps and Sets
// are entered), as Node hands a MessagePort at any depth.
// Never patch MessagePort.prototype: every other module here keeps using
// the real one, and a wrapped port is a distinct object holding one.
//
// A thread's runtime bundle and the app's bundle each hold a copy of this file. The copies share one registry of
// wrappers (a web port has one wrapper whichever copy asks) and of the ports that stand for one, and `instanceof` of
// the class answers for a port of any copy, so `receiveMessageOnPort`, a transfer list and `instanceof MessagePort` agree between them; the ports of a
// thread are in any case all made by the one copy its own `worker_threads` runs on (symbols.ts's `ThreadPorts`).
//
// A wrapper owns the queue of what has reached it and nobody has read: a started port delivers from it, one message
// to a task, and `receiveMessageOnPort` takes from it synchronously. A web port delivers only by event, so a wrapper
// reads its own port into the queue once it is started or asked for a message, and not before: what reaches a port that
// nobody listens to stays in the platform's queue, which travels with the port when it is handed on. A pair made by
// `createMessageChannel` has no web channel while both ends
// stay in this realm: `postMessage` clones into the other end's queue at once, which is what lets the other end read it
// the same turn, as Node's does. The first time either end is handed to the platform (`rawPort`, for a transfer) a web
// channel opens, and the messages the leaving end had not read travel through it first.
//
// A port that has read messages and not delivered them (started, or asked for one, with its other end in another
// thread) cannot give them back to the platform's queue, where they would travel with it. It hands on a fresh channel's
// end instead: the messages go into that channel first, and the realm that handed it on keeps relaying, in both
// directions, between that channel and the port it still holds (`#relay`).

import { EventEmitter } from 'events'
import { refuseUncloneable } from '../uncloneable.js'
import { refuseUntransferable } from '../untransferable.js'
import { codedError } from '../node-errors.js'
import { handleFrame } from '../async-context/handle-frame.js'
import { asWire, escaped, mapDeep, unescaped } from './deep-map.js'
import { Fifo } from './fifo.js'
import { decode, encode, INLINE, Mailbox, PLATFORM, type MailRecord } from './port-mailbox.js'
import type { Liveness } from './liveness.js'
import { FORK_LIVENESS_SYMBOL } from './symbols.js'
import { carrySignals, receivedSignal } from './signal-transfer.js'
import { carriedKey, receivedKey } from './key-transfer.js'

const INTERNAL = Symbol('orivon.node-message-port')
/** The method a transfer calls on the wrapper it took the port from: a symbol every copy of this module shares, as the wrapper may be another copy's. */
const LEFT = Symbol.for('orivon.node-message-port.left')

/**
 * What every copy of this module in a realm shares: the wrapper of each web port, the set of wrappers, and the ports
 * that stand for one. The runtime's bundle and an app's bundle each hold a copy of this file, so a port one copy wrapped
 * (or filed as a stand-in) must be one the other copy reads, transfers and recognises, and a web port must have one
 * wrapper, not one per copy. `transferred` holds the wrappers whose web port has left in a transfer list.
 */
interface PortRegistry {
  readonly wrappers: WeakMap<MessagePort, NodeMessagePort>
  readonly ports: WeakSet<object>
  readonly standIns: WeakMap<object, NodeMessagePort>
  readonly transferred: WeakSet<object>
  /** The memory beside a web port that has it (port-mailbox.ts): what the port's holder reads, and what it writes. */
  boxes?: WeakMap<MessagePort, PortBox>
  /** Whether a module of this realm can ask for a message while its thread is blocked: ports that leave it then take memory with them. */
  synchronous?: boolean
}

/** The two directions of a port's memory: `in` is read by whoever holds the port, `out` is written by it. */
export interface PortMail {
  readonly in: SharedArrayBuffer
  readonly out: SharedArrayBuffer
}
interface PortBox { readonly in: Mailbox, readonly out: Mailbox }
const REGISTRY_SYMBOL = Symbol.for('orivon.node-message-port.registry')
const registry = ((globalThis as Record<symbol, PortRegistry | undefined>)[REGISTRY_SYMBOL] ??= { wrappers: new WeakMap(), ports: new WeakSet(), standIns: new WeakMap(), transferred: new WeakSet() }) as PortRegistry
const wrappers = registry.wrappers
const boxes = (registry.boxes ??= new WeakMap())

/** The key of a web message that names a record, and the one of a port that arrives with its memory. */
const MAIL = 'orivon.mail'
const MAIL_PORT = 'orivon.mail.port'

/** `worker_threads` is loaded: from here on a port that leaves this realm carries memory, where the site can make it. */
export function enableSynchronousPorts (): void {
  registry.synchronous = true
}

/** The two ends' memory for one web channel, or none: a page that is not cross-origin isolated has no shared memory. */
export function createPortMail (): [PortMail, PortMail] | undefined {
  if (registry.synchronous !== true || typeof SharedArrayBuffer !== 'function') return undefined
  try {
    const first = new Mailbox()
    const second = new Mailbox()
    return [{ in: first.buffer, out: second.buffer }, { in: second.buffer, out: first.buffer }]
  } catch {
    // No room to reserve it: the ports work as they do without it.
    return undefined
  }
}

/** Records the memory of `port`, for the wrapper that comes to hold it. */
export function setPortMail (port: MessagePort, mail: PortMail): void {
  boxes.set(port, { in: new Mailbox(mail.in), out: new Mailbox(mail.out) })
}

/** The record a web message names, where it is such a message. */
function mailed (data: unknown): { seq: number, value: unknown } | undefined {
  if (typeof data !== 'object' || data === null || !Object.hasOwn(data, MAIL)) return undefined
  return { seq: (data as Record<string, number>)[MAIL] as number, value: (data as { v?: unknown }).v }
}

/** Whether every entry of a transfer list is an ArrayBuffer: a copy of the bytes then carries what the transfer would. */
const onlyBuffers = (transfer: readonly Transferable[]): boolean => transfer.every((item) => Object.prototype.toString.call(item) === '[object ArrayBuffer]')

/** Posts `value` on `port`, filing it in `out` first where the port has memory, so a blocked reader has it. */
function post (port: MessagePort, out: Mailbox | undefined, value: unknown, transfer: Transferable[]): void {
  if (out === undefined || out.closed) { port.postMessage(value, transfer); return }
  const bytes = onlyBuffers(transfer) ? encode(value) : undefined
  let kind = bytes === undefined ? PLATFORM : INLINE
  let filed = out.write(kind, bytes ?? new Uint8Array(0))
  if (filed === undefined && kind === INLINE) { kind = PLATFORM; filed = out.write(kind, new Uint8Array(0)) }
  if (filed === undefined) { port.postMessage(value, transfer); return }
  try {
    const bell = kind === INLINE ? { [MAIL]: filed.seq } : { [MAIL]: filed.seq, v: value }
    port.postMessage(filed.raw ? value : bell, transfer)
  } catch (error) {
    out.retract(filed.seq)
    throw error
  }
}
type DomListener = (event: Event | MessageEvent) => void

/** A `{}`-literal-shaped object, never a Date, Map, RegExp, port or other class instance: those clone (or transfer) as themselves, not as a record of ports to unwrap or wrap. */
function isPlainObject (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
}

/** Applies `convert` to `value` itself, then (only if unchanged) to an array or plain object's own top-level values: one level, for a caller that needs exactly that (a message's ports are converted at any depth, by `mapDeep`). */
export function mapOneLevel (value: unknown, convert: (item: unknown) => unknown): unknown {
  const converted = convert(value)
  if (converted !== value) return converted
  if (Array.isArray(value)) return value.map(convert)
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item)]))
  return value
}

/** Records that `port` is the stand-in of `wrapper` (what `vm.moveMessagePortToContext` returns holds the wrapper of the channel it took over), so `receiveMessageOnPort` reads its queue and a transfer list carries its channel, whichever copy of this module asks. */
export function standInFor (port: object, wrapper: NodeMessagePort): void {
  registry.standIns.set(port, wrapper)
}

/** The wrapper `port` is, or stands for; `undefined` for a value that is neither. */
export function wrapperOf (port: unknown): NodeMessagePort | undefined {
  if (port instanceof NodeMessagePort) return port
  return typeof port === 'object' && port !== null ? registry.standIns.get(port) : undefined
}

/** Records that every port named in `list` has left in it, once the post, the thread's start or the message carrying it is past the point it can be refused: a port that left is closed, as Node's is, so its channel cannot be handed on. */
export function transferredAway (list: readonly unknown[]): void {
  for (const item of list) {
    // A web port in the list that has a wrapper is that wrapper's port leaving.
    const wrapper = wrapperOf(item) ?? (typeof item === 'object' && item !== null ? wrappers.get(item as MessagePort) : undefined)
    if (wrapper !== undefined) {
      registry.transferred.add(wrapper)
      wrapper[LEFT]()
    }
  }
}

/** The web port under a wrapper, for a transfer list. */
function toRawPort (item: unknown): unknown {
  const wrapper = wrapperOf(item)
  return wrapper === undefined ? carriedKey(item) : wrapper.rawPort()
}

/** The same for a port inside a message, which takes its memory along. */
function toRaw (item: unknown): unknown {
  const port = toRawPort(item)
  if (port === item) return item
  const box = boxes.get(port as MessagePort)
  return box === undefined ? port : asWire({ [MAIL_PORT]: port, in: box.in.buffer, out: box.out.buffer })
}

/** The tasks waiting for the bell, and the platform channel that rings it once for each: made on the first delivery, and kept. */
const tasks: Array<() => void> = []
let bell: MessageChannel | undefined

/** Holds a Node process open while a task waits and not otherwise (the platform's own ports have no `ref`). */
function holdBell (held: boolean): void {
  const port = bell?.port1 as { ref?: () => void, unref?: () => void } | undefined
  if (held) port?.ref?.()
  else port?.unref?.()
}

/**
 * Runs `task` in a task of its own, after the microtasks and the timers already due: a delivery is never synchronous
 * with the post that caused it. Every task of the realm rings one platform channel, which makes a task cost one
 * message instead of a channel; a task is taken off the list before it runs, so one that throws does not stop the rest.
 */
function nextTask (task: () => void): void {
  if (bell === undefined) {
    bell = new MessageChannel()
    bell.port1.onmessage = () => {
      const next = tasks.shift()
      if (tasks.length === 0) holdBell(false)
      next?.()
    }
    holdBell(false)
  }
  if (tasks.push(task) === 1) holdBell(true)
  bell.port2.postMessage(null)
}

/** What can travel only in a transfer list, so a clone that holds one is posted again only when it is named there. */
function onlyTransfers (value: object): boolean {
  return value instanceof MessagePort ||
    (typeof ReadableStream === 'function' && value instanceof ReadableStream) ||
    (typeof WritableStream === 'function' && value instanceof WritableStream) ||
    (typeof TransformStream === 'function' && value instanceof TransformStream) ||
    (typeof OffscreenCanvas === 'function' && value instanceof OffscreenCanvas)
}

/** Every such value in a cloned message, at any depth. Bytes are copied, not entered: a typed array has an entry for each element. */
function transferablesIn (value: unknown, found: Set<Transferable> = new Set(), seen: Set<object> = new Set()): Transferable[] {
  if (typeof value !== 'object' || value === null || seen.has(value) || ArrayBuffer.isView(value)) return [...found]
  seen.add(value)
  if (onlyTransfers(value)) { found.add(value as Transferable); return [...found] }
  if (value instanceof Map) for (const [key, item] of value) { transferablesIn(key, found, seen); transferablesIn(item, found, seen) }
  else if (value instanceof Set) for (const item of value) transferablesIn(item, found, seen)
  else for (const item of Object.values(value)) transferablesIn(item, found, seen)
  return [...found]
}

/** Posts on `port` a message that is a clone already (one from a queue, or one read off another port), as it was. */
function forward (port: MessagePort, data: unknown, out?: Mailbox): void {
  post(port, out, data, transferablesIn(data))
}

/** Whether `item` is what `toRaw` sends a port with memory as: data from elsewhere may have the same keys and is only data. */
function isPortWithMail (item: object): item is { [MAIL_PORT]: MessagePort } & PortMail {
  const { [MAIL_PORT]: port, in: read, out: written } = item as { [MAIL_PORT]?: unknown, in?: unknown, out?: unknown }
  return typeof SharedArrayBuffer === 'function' && port instanceof MessagePort && read instanceof SharedArrayBuffer && written instanceof SharedArrayBuffer
}

/** A message that reached a port and cannot be read, in its place in the queue. */
class Unreadable {
  constructor (readonly error: unknown) {}
}

/** A record's value, read here: one nested deeper than this thread's stack is unreadable, and ends nothing. */
function readRecord (bytes: Uint8Array): unknown {
  try {
    return decode(bytes)
  } catch (error) {
    return new Unreadable(error)
  }
}

function wrapReceived (item: unknown): unknown {
  if (item instanceof MessagePort) return wrapPort(item)
  if (typeof item !== 'object' || item === null || !isPortWithMail(item)) return receivedKey(receivedSignal(item))
  const { [MAIL_PORT]: port, in: read, out: written } = item
  setPortMail(port, { in: read, out: written })
  return wrapPort(port)
}

/**
 * How a referenced port holds what it is in: a thread or a forked child stays running while one of its ports is, however
 * the port reached it, as in Node; a page has nothing to keep. The count taken is the one given back.
 */
function realmHold (): (active: boolean) => void {
  let held: Liveness | undefined
  return (active) => {
    if (active) {
      held = (globalThis as unknown as Record<symbol, Liveness | undefined>)[FORK_LIVENESS_SYMBOL]
      held?.ref()
    } else {
      held?.unref()
      held = undefined
    }
  }
}

let linkPair: (first: NodeMessagePort, second: NodeMessagePort) => void

/** Node's MessagePort/MessageChannel shape (module-map.ts's worker_threads target re-exports this as both). */
export class NodeMessagePort extends EventEmitter {
  /** The web port under this one; none while a pair made by `createMessageChannel` has not left this realm. */
  #port: MessagePort | undefined
  readonly #frame = handleFrame('MESSAGEPORT', this)
  readonly #onActive?: ((active: boolean) => void) | undefined
  readonly #domListeners = new Map<string, Map<DomListener, (...args: any[]) => void>>()
  /** What has reached this port and no one has read, as `event.data` carries it (ports in it are still web ports). */
  readonly #queue = new Fifo<unknown>()
  /** The other end of a pair that has not left this realm, and for life the end it was made with. */
  #peer: NodeMessagePort | undefined
  #twin: NodeMessagePort | undefined
  #peerGone = false
  /** The memory beside the web port, where it has it. */
  #box: PortBox | undefined
  #drainPending = false
  #started = false
  /** Whether the web port is read into the queue: from the first `start()` or `takeMessage()`, never before. */
  #reading = false
  /** Node's `hasRef()`: a new port is not referenced until it has a 'message' listener or `ref()` is called. */
  #refd = false
  #closed = false
  /** Set once `detach()` has handed the channel on: this wrapper then sends and delivers nothing. */
  #detached = false
  #active = false
  #onmessageAttr: DomListener | null = null
  #onmessageerrorAttr: DomListener | null = null

  static {
    linkPair = (first, second) => {
      first.#peer = first.#twin = second
      second.#peer = second.#twin = first
    }
  }

  /** A port of any copy of this module is a `MessagePort` to every copy, as one class would make it. */
  static override [Symbol.hasInstance] (value: unknown): value is NodeMessagePort {
    return typeof value === 'object' && value !== null && registry.ports.has(value)
  }

  constructor (port: MessagePort | undefined, internal: symbol, onActive?: (active: boolean) => void) {
    if (internal !== INTERNAL) throw new TypeError('Illegal constructor')
    super()
    registry.ports.add(this)
    this.#onActive = onActive ?? realmHold()
    if (port !== undefined) this.#adopt(port)
  }

  /**
   * Makes `port` this wrapper's own. It is read only once the wrapper is started or asked for a message: a port nobody
   * listens to leaves what reaches it in the platform's queue, which travels with the port when it is handed on (Node's own
   * port holds a message until someone reads it, and hands it on with it).
   */
  #adopt (port: MessagePort): void {
    this.#port = port
    this.#peer = undefined
    this.#box = boxes.get(port)
    this.#box?.in.attach()
    wrappers.set(port, this)
    // A port that a relay took the place of (`#relay`) no longer speaks for this wrapper.
    port.addEventListener('close', () => { if (this.#port === port) this.#peerClosed() })
    if (this.#reading) this.#attach(port)
    // A started port holds a Node process open as Node's own does; one nobody listens on does not.
    else (port as { unref?: () => void }).unref?.()
    if (this.#closed) port.close()
  }

  /** Starts taking `port`'s messages into the queue. */
  #attach (port: MessagePort): void {
    port.onmessage = (event: MessageEvent) => {
      if (this.#closed) return
      this.#arrive(event.data)
      if (this.#started && !this.#drainPending && this.#queue.length > 0) this.#deliverOne()
    }
    port.onmessageerror = (event: MessageEvent) => { if (this.#started) this.#frame.call(() => { this.emit('messageerror', event.data) }) }
    if (this.#started) (port as { ref?: () => void }).ref?.()
    else (port as { unref?: () => void }).unref?.()
  }

  /** From here on the web port is read into the queue (once; a port that is already read is left alone). */
  #read (): void {
    if (this.#reading) return
    this.#reading = true
    if (this.#port !== undefined) this.#attach(this.#port)
  }

  get onmessage (): DomListener | null { return this.#onmessageAttr }
  set onmessage (handler: DomListener | null) {
    if (this.#onmessageAttr !== null) this.removeEventListener('message', this.#onmessageAttr)
    this.#onmessageAttr = handler
    if (handler !== null) this.addEventListener('message', handler)
  }

  get onmessageerror (): DomListener | null { return this.#onmessageerrorAttr }
  set onmessageerror (handler: DomListener | null) {
    if (this.#onmessageerrorAttr !== null) this.removeEventListener('messageerror', this.#onmessageerrorAttr)
    this.#onmessageerrorAttr = handler
    if (handler !== null) this.addEventListener('messageerror', handler)
  }

  /** DOM-style listener, called with a real `Event`/`MessageEvent` (`.data` for 'message'/'messageerror'), as Node's own does; `on()` and its raw value are the other, EventEmitter-style form of the same events. */
  addEventListener (type: string, listener: DomListener): void {
    let byListener = this.#domListeners.get(type)
    if (byListener === undefined) { byListener = new Map(); this.#domListeners.set(type, byListener) }
    if (byListener.has(listener)) return
    const wrapped = type === 'message' || type === 'messageerror'
      ? (value: unknown) => { listener(new MessageEvent(type, { data: value })) }
      : () => { listener(new Event(type)) }
    byListener.set(listener, wrapped)
    this.on(type, wrapped)
  }

  removeEventListener (type: string, listener: DomListener): void {
    const wrapped = this.#domListeners.get(type)?.get(listener)
    if (wrapped === undefined) return
    this.#domListeners.get(type)?.delete(listener)
    this.removeListener(type, wrapped)
  }

  override on (event: string | symbol, listener: (...args: any[]) => void): this {
    // super.on() first: start()'s activity check counts listeners, and this one isn't added yet until it runs.
    super.on(event, listener)
    this.#listened(event)
    if (event === 'message' || event === 'messageerror') this.start()
    this.#syncActive()
    return this
  }

  override once (event: string | symbol, listener: (...args: any[]) => void): this {
    super.once(event, listener)
    this.#listened(event)
    if (event === 'message' || event === 'messageerror') this.start()
    this.#syncActive()
    return this
  }

  override addListener (event: string | symbol, listener: (...args: any[]) => void): this {
    return this.on(event, listener)
  }

  override removeListener (event: string | symbol, listener: (...args: any[]) => void): this {
    const before = this.listenerCount('message')
    super.removeListener(event, listener)
    // Taking the last 'message' listener away unreferences the port; `removeAllListeners` does not, as in Node.
    if (event === 'message' && before > 0 && this.listenerCount('message') === 0) this.#refd = false
    this.#syncActive()
    return this
  }

  override off (event: string | symbol, listener: (...args: any[]) => void): this {
    return this.removeListener(event, listener)
  }

  override removeAllListeners (event?: string | symbol): this {
    super.removeAllListeners(event)
    this.#syncActive()
    return this
  }

  override prependListener (event: string | symbol, listener: (...args: any[]) => void): this {
    super.prependListener(event, listener)
    this.#listened(event)
    if (event === 'message' || event === 'messageerror') this.start()
    this.#syncActive()
    return this
  }

  override prependOnceListener (event: string | symbol, listener: (...args: any[]) => void): this {
    super.prependOnceListener(event, listener)
    this.#listened(event)
    if (event === 'message' || event === 'messageerror') this.start()
    this.#syncActive()
    return this
  }

  /** The first 'message' listener references the port, as in Node. */
  #listened (event: string | symbol): void {
    if (event === 'message' && this.listenerCount('message') === 1) this.#refd = true
  }

  /** Starts delivery: automatic on the first 'message'/'messageerror' listener: also callable directly, as Node's does. */
  start (): void {
    if (this.#started) return
    this.#started = true
    this.#read()
    ;(this.#port as { ref?: () => void } | undefined)?.ref?.()
    this.#syncActive()
    if (this.#queue.length > 0 || this.#peerGone) this.#scheduleDrain()
  }

  /** `transferList` also takes Node's `{ transfer: [...] }` form (measured), not only a bare array. */
  postMessage (value: unknown, transferListOrOptions: readonly unknown[] | { readonly transfer?: readonly unknown[] } = []): void {
    const list = (Array.isArray(transferListOrOptions) ? transferListOrOptions : (transferListOrOptions as { readonly transfer?: readonly unknown[] }).transfer) ?? []
    if (this.#detached) return
    refuseUntransferable(list)
    // Before the one-level unwrapping below, which copies a plain object and with it forgets its mark.
    refuseUncloneable(value)
    const signals = carrySignals(value, list)
    const raw = mapDeep(signals.value, toRaw, escaped)
    this.#send(raw, signals.list.map(toRawPort) as Transferable[])
    signals.commit()
    transferredAway(list)
  }

  /** The one place a message leaves this port: the other end's queue, or the web port. */
  #send (value: unknown, transfer: Transferable[]): void {
    const peer = this.#peer
    // Both ends still in this realm: the other end has the clone before this returns.
    if (peer !== undefined) {
      const clone = structuredClone(value, transfer.length > 0 ? { transfer } : undefined)
      if (!this.#closed) peer.#receive(clone)
      return
    }
    const port = this.#channel()
    post(port, this.#box?.out, value, transfer)
  }

  /** The oldest message no one has read, in Node's `{ message }` shape, or `undefined`: it is not delivered to a listener afterwards. The one reader of the queue. */
  takeMessage (): { message: unknown } | undefined {
    this.#read()
    if (this.#queue.length === 0) this.#pull(1)
    if (this.#queue.length === 0) return undefined
    const message = this.#next()
    // The last unread message of a port whose other end is gone: the port closes behind it.
    if (this.#peerGone && this.#queue.length === 0) this.#scheduleDrain()
    return { message }
  }

  /**
   * Hands the channel (what has reached this port and no one read, the end it is paired with, the web port under it) to a
   * new wrapper that is not started, and leaves this one detached: it delivers and sends nothing, holds no reference and
   * closes nothing the other end can see. `undefined` for a port that was closed or has left in a transfer list; a port
   * detached already gives an inert wrapper, as Node's own port does when it is moved a second time.
   */
  detach (): NodeMessagePort | undefined {
    if (registry.transferred.has(this)) return undefined
    if (this.#detached) {
      const inert = new NodeMessagePort(undefined, INTERNAL)
      inert.#detached = inert.#closed = true
      return inert
    }
    if (this.#closed) return undefined
    const moved = new NodeMessagePort(undefined, INTERNAL, this.#onActive)
    const peer = this.#peer
    const twin = this.#twin
    if (peer !== undefined) linkPair(moved, peer)
    else if (twin !== undefined) { moved.#twin = twin; twin.#twin = moved }
    for (const entry of this.#queue.drain()) moved.#queue.push(entry)
    moved.#peerGone = this.#peerGone
    // The port of a context is a bare handle, which is referenced from the start (measured), unlike a `MessagePort`.
    moved.#refd = true
    // A port this one was reading goes on being read, into the moved wrapper's queue and not this one's.
    moved.#reading = this.#reading
    const port = this.#port
    this.#port = this.#peer = this.#twin = this.#box = undefined
    this.#detached = this.#closed = true
    this.#refd = false
    if (this.#active) { this.#active = false; this.#onActive?.(false) }
    if (port !== undefined) moved.#adopt(port)
    return moved
  }

  ref (): this { if (!this.#closed) this.#refd = true; this.#syncActive(); return this }
  unref (): this { this.#refd = false; this.#syncActive(); return this }
  hasRef (): boolean { return this.#refd }

  /** Delivers and reads nothing from here on; `'close'` comes in a later task, this end's ahead of the other's, as Node's do. */
  close (): void {
    if (this.#closed) return
    this.#closed = true
    nextTask(() => { this.#finish() })
    this.#port?.close()
    const peer = this.#peer
    if (peer !== undefined) peer.#peerClosed()
  }

  /** The port left in a transfer list: this holder hears `'close'`, as Node's does (a browser fires no event for it). */
  [LEFT] (): void {
    if (this.#closed) return
    this.#closed = true
    // This wrapper no longer speaks for the web port: whoever is handed that object next gets a wrapper of its own.
    if (this.#port !== undefined) wrappers.delete(this.#port)
    this.#box = undefined
    nextTask(() => { this.#finish() })
    // The handle is gone with the port, at once; `'close'` still comes in its own task.
    if (this.#active) { this.#active = false; this.#onActive?.(false) }
  }

  /** What follows a close, once: `'close'`, then nothing holds the process or says it is referenced. */
  #finish (): void {
    // What was not read by now is gone: until this task, `receiveMessageOnPort` still answers it, as in Node.
    this.#queue.drain()
    this.#box?.in.close()
    this.#box = undefined
    this.#frame.call(() => { this.emit('close') })
    this.#frame.end()
    this.#refd = false
    if (this.#active) { this.#active = false; this.#onActive?.(false) }
  }

  /** The web port this wraps, unwrapped for a real postMessage's value or transfer list: asking for it is what lets a pair leave this realm. */
  rawPort (): MessagePort {
    if (this.#detached) throw new DOMException('A detached MessagePort cannot be transferred.', 'DataCloneError')
    const peer = this.#peer
    if (this.#port === undefined && peer !== undefined) {
      const channel = new MessageChannel()
      const mail = createPortMail()
      this.#adopt(channel.port1)
      // Recorded after this wrapper took the port, which is on its way out: the memory is for whoever receives it.
      if (mail !== undefined) {
        setPortMail(channel.port1, mail[0])
        setPortMail(channel.port2, mail[1])
      }
      // Before the other end adopts its half: a closed one closes it, and what this port holds must have been posted by then.
      this.#replay(channel.port2, boxes.get(channel.port2)?.out)
      peer.#adopt(channel.port2)
    }
    this.#replay()
    return this.#port as MessagePort
  }

  /**
   * What this port had not delivered goes ahead of everything the other end sends from now on, through `channel` or else
   * the other end's own web port. A port with no such end to post through (one that came from another thread, or whose
   * pair left or closed) hands a channel of its own on instead.
   */
  #replay (channel?: MessagePort, channelOut?: Mailbox): void {
    // What is filed and has not arrived here yet goes with what has, ahead of anything posted from now on.
    this.#pull(Infinity)
    if (this.#queue.length === 0) return
    const twin = this.#twin
    const through = channel ?? (twin === undefined || twin.#closed || this.#peerGone || registry.transferred.has(twin) ? undefined : twin.#port)
    if (through === undefined) {
      if (this.#port !== undefined && !this.#closed) this.#relay()
      return
    }
    const out = channel !== undefined ? channelOut : twin === undefined ? undefined : twin.#box?.out
    for (const entry of this.#queue.drain()) {
      if (entry instanceof Unreadable) continue
      try { forward(through, entry, out) } catch { /* the twin has left already: nothing can carry it */ }
    }
  }

  /**
   * Puts a fresh channel's end where this port's web port was, and keeps the web port in the realm as the other half of
   * a relay. The platform keeps what a port has not dispatched when the port is handed on, but what this wrapper has read
   * is out of the platform's reach, so it goes into the channel first, then the relay passes on, in order, whatever the
   * old port still receives, and passes back what the new end posts, and each side's close. The wrapper goes on with the
   * new end, so a transfer that fails afterwards loses nothing. A thread that holds such a relay stays alive until it ends,
   * because the relay is the only path the port has left.
   */
  #relay (): void {
    const old = this.#port as MessagePort
    const { port1: near, port2: far } = new MessageChannel()
    const box = this.#box
    const carried = [...this.#queue.drain()].filter((entry) => !(entry instanceof Unreadable))
    box?.in.announce(carried.length)
    for (const entry of carried) forward(near, entry)
    if (box !== undefined) boxes.set(far, box)
    if (this.#peerGone) {
      // The other end closed already: nothing more will come, and the port closes behind what was posted.
      near.close()
      this.#adopt(far)
      return
    }
    const liveness = (globalThis as unknown as Record<symbol, { ref: () => void, unref: () => void } | undefined>)[FORK_LIVENESS_SYMBOL]
    liveness?.ref()
    let held = true
    const release = (): void => {
      if (!held) return
      held = false
      liveness?.unref()
    }
    old.onmessage = (event: MessageEvent) => { forward(near, event.data) }
    old.onmessageerror = null
    near.onmessage = (event: MessageEvent) => { forward(old, event.data) }
    old.addEventListener('close', () => { release(); near.close() })
    near.addEventListener('close', () => { release(); old.close() })
    // A relay is not a handle that holds a process open (the platform's own ports have no `ref`).
    for (const port of [old, near]) (port as { unref?: () => void }).unref?.()
    this.#adopt(far)
  }

  #channel (): MessagePort {
    return this.#port ?? this.rawPort()
  }

  /** A clone from the other end of a pair in this realm. */
  #receive (data: unknown): void {
    if (this.#closed) return
    this.#arrive(data)
    if (this.#started && !this.#closed) this.#scheduleDrain()
  }

  /** The other end is gone (it closed, or the platform's own `close` says so, which comes only after the last message). What reached this port stays and the port stays open while any of it is unread, started or not; it closes when the queue is empty, as in Node. */
  #peerClosed (): void {
    if (this.#closed) return
    this.#peerGone = true
    this.#scheduleDrain()
  }

  /** Where every message that reaches this port lands, unread. */
  #arrive (data: unknown): void {
    const box = this.#box?.in
    if (box === undefined) { this.#queue.push(data); return }
    const mail = mailed(data)
    if (mail !== undefined) { this.#collect(box, mail.seq, mail.value); return }
    const seq = box.bare()
    if (seq === undefined) this.#queue.push(data)
    else this.#collect(box, seq, data)
  }

  /** The web message for record `seq` came: the record is queued, unless a blocked reader has taken it already. */
  #collect (box: Mailbox, seq: number, value: unknown): void {
    for (let head = box.peek(); head !== undefined && head.seq <= seq; head = box.peek()) {
      box.shift()
      if (head.seq === seq) this.#queue.push(this.#valueOf(head, value))
    }
  }

  #valueOf (record: MailRecord, posted: unknown): unknown {
    return record.kind === INLINE ? readRecord(record.bytes) : posted
  }

  /** Queues up to `count` records whose web message has not come: those the memory holds whole, and no further. */
  #pull (count: number): void {
    const box = this.#box?.in
    if (box === undefined || box.ahead > 0) return
    for (let taken = 0; taken < count; taken++) {
      const head = box.peek()
      if (head === undefined || head.kind !== INLINE) return
      box.shift()
      this.#queue.push(readRecord(head.bytes))
    }
  }

  /** The one place a message is read, its ports in Node's shape: only when one is waiting. Throws for one that cannot be. */
  #next (): unknown {
    const entry = this.#queue.shift()
    if (entry instanceof Unreadable) throw entry.error
    return mapDeep(entry, wrapReceived, unescaped)
  }

  #deliverOne (): void {
    let message: unknown
    try {
      message = this.#next()
    } catch (error) {
      this.#frame.call(() => { this.emit('messageerror', error) })
      return
    }
    this.#frame.call(() => { this.emit('message', message) })
  }

  /** One message to a task, the rest after it, so what a listener awaits has run before the next one is called, as in Node. */
  #scheduleDrain (): void {
    if (this.#drainPending) return
    this.#drainPending = true
    nextTask(() => {
      this.#drainPending = false
      const more = (): boolean => this.#started && !this.#closed && this.#queue.length > 0
      try {
        if (more()) this.#deliverOne()
      } finally {
        if (more()) this.#scheduleDrain()
        else if (this.#peerGone && this.#queue.length === 0 && !this.#closed) { this.#closed = true; this.#finish() }
      }
    })
  }

  // Edge-triggered: on() calls this once directly and once through start(), and a caller's own
  // ref()/onActive is often a plain counter (runtime-thread.ts's liveness.ref()/unref()), which a
  // repeated call with the same value would double-count.
  #syncActive (): void {
    if (this.#closed) return
    const active = this.#refd
    if (active === this.#active) return
    this.#active = active
    this.#onActive?.(active)
  }
}

// Node's name for the class, which a bundle would otherwise rename (`NodeMessagePort` here, a collision suffix elsewhere).
Object.defineProperty(NodeMessagePort, 'name', { value: 'MessagePort', configurable: true })

/** The same wrapper every time for the same web port, so `postMessage`'s receiver sees identity-stable ports. */
export function wrapPort (port: MessagePort, onActive?: (active: boolean) => void): NodeMessagePort {
  let wrapper = wrappers.get(port)
  if (wrapper === undefined) {
    wrapper = new NodeMessagePort(port, INTERNAL, onActive)
  }
  return wrapper
}

/** Two ends that read each other's messages the turn they are posted, with no web channel until one of them leaves this realm. */
export function createMessageChannel (): { port1: NodeMessagePort, port2: NodeMessagePort } {
  const port1 = new NodeMessagePort(undefined, INTERNAL)
  const port2 = new NodeMessagePort(undefined, INTERNAL)
  linkPair(port1, port2)
  return { port1, port2 }
}

/** `worker_threads.receiveMessageOnPort`: what has already reached `port` and no listener has taken; the next message, never one another thread posts while this one waits. */
export function receiveMessageOnPort (port: unknown): { message: unknown } | undefined {
  const wrapper = wrapperOf(port)
  if (wrapper === undefined) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "port" argument must be a MessagePort instance')
  }
  return wrapper.takeMessage()
}

/** What a raw `postMessage` needs instead of a wrapped port found in a value, at any depth: a message, `workerData`, a `Worker`'s own transferList and a `postMessageToThread` each cross this way. */
export function unwrapPorts (value: unknown): unknown {
  return mapDeep(value, toRaw, escaped)
}

/** What a transfer list needs instead of a wrapped port: the web port alone. */
export function unwrapTransferred (item: unknown): unknown {
  return toRawPort(item)
}

/** The other direction: every raw web `MessagePort` found in `value`, at any depth, in Node's shape. */
export function wrapPorts (value: unknown): unknown {
  return mapDeep(value, wrapReceived, unescaped)
}
