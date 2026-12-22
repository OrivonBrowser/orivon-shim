// dgram.Socket over orivon.net.udpBind's UdpSocket (handles.ts). Node's real
// dgram.Socket is an EventEmitter, not a stream -- one packet in, one
// 'message' event out, matching the WHATWG side's own message-oriented
// Datagram shape (one chunk is exactly one UDP packet, never split or
// coalesced).
//
// THE WORKED EXAMPLE FROM shim/README.md REQUIREMENT 1 LIVES ONE LAYER
// DOWN, IN net/isip.ts, NOT HERE: k-rpc-socket (bittorrent-dht's
// transport) calls net.isIP() before every send, and getting THIS file
// wrong in a way isIP happens to mask is exactly how that bug hid the first
// time -- see net/isip.ts.
//
// DENIAL DOES NOT REJECT A SEND, deliberately matching handle-contracts.md's
// UdpSocket section: `writable.write()` never rejects for a destination
// outside the grant, only `droppedOutbound`/`refusals` would report it, and
// the Socket does not surface either -- no real Node dgram API has a shape
// for "which past send was silently dropped", so exposing one on the Socket
// would be new, Orivon-specific surface no ported caller can use. A send's
// callback therefore fires as soon as the broker has ACCEPTED the write,
// exactly matching UDP's own fire-and-forget delivery contract. The shim's
// own clients that need to know a datagram was refused (the DNS client) read
// `refusals` through `refusalsOf` below, a function of this module that an
// app cannot reach.

import { EventEmitter } from 'events'
import type { Datagram, SendRefusal, UdpSocket } from '../../contracts/handles.js'
import { LIMITS } from '../../contracts/limits.js'
import { codedError, systemError, toNodeError } from '../node-errors.js'
import { toBytes, toBytesJoined } from '../stream-bytes.js'
import { isIP } from './isip.js'
import { validatePort } from './args.js'
import { lookup } from './dns-lookup.js'
import { installConnect } from './dgram-connect.js'
import * as options from './dgram-options.js'
import { notRunning, type SocketState } from './dgram-options.js'
import { refusedOpen } from './refused.js'
import { refuseShim } from '../errors.js'
import { openAtScope, scopeForHost } from '../bind-scope.js'
import { listenSpec } from './server-handle.js'
import { portReleased, releasingPort } from '../port-releases.js'
import type { BindScope } from '../../contracts/index.js'
import { fromEventLoop } from '../uncaught.js'
import { holdHandle } from './handle-ref.js'
import { kAdopt, kShare, registerHandleClass } from './passable.js'
// One of the eight approved core-polyfill packages (module-map.ts) --
// imported directly rather than relying on a global `Buffer`. bencode
// (underneath bittorrent-dht) calls Buffer.isBuffer() on what a 'message'
// handler receives, so handing back a plain Uint8Array would fail that
// check silently.
import { Buffer } from 'buffer'

export type UdpBindFn = (opts: { port: number, scope: BindScope }) => Promise<UdpSocket>
/** Resolves a send's hostname to an IPv4 literal; dns.lookup unless a test supplies one. */
export type UdpLookupFn = (hostname: string) => Promise<string>

export interface RemoteInfo {
  address: string
  port: number
  family: 'IPv4' | 'IPv6'
  size: number
}

type SendCallback = (error: Error | null) => void

function defaultLookup (hostname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { family: 4 }, (error, address) => { if (error !== null) reject(error); else resolve(address) })
  })
}

/** Any ArrayBufferView or string, as Node's send() accepts; toBytes itself takes Uint8Array and string only. */
function messageBytes (value: unknown): Uint8Array {
  if (ArrayBuffer.isView(value) && !(value instanceof Uint8Array)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof Uint8Array || typeof value === 'string') return toBytes(value)
  throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "buffer" argument must be of type string or an instance of Buffer, TypedArray, or DataView.')
}

/** Node's sliceBuffer: offset and length are validated against the message, and the array form refuses them outright. */
function sliceMessage (msg: unknown, offset: unknown, length: unknown): Uint8Array {
  if (Array.isArray(msg)) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'orivon-node-shim: dgram.send() does not accept offset/length with an array message')
  }
  const bytes = messageBytes(msg)
  const start = Number(offset) >>> 0
  const size = Number(length) >>> 0
  if (start > bytes.length) throw codedError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"offset" is outside of buffer bounds')
  if (start + size > bytes.length) throw codedError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"length" is outside of buffer bounds')
  return bytes.subarray(start, start + size)
}

/**
 * Node's send() argument rule, positional rather than by type: offset and
 * length are present exactly when an address, or a non-function port,
 * follows them. Port and address are validated here and throw
 * synchronously, as Node's do, so a malformed send never reaches the broker.
 */
function parseSendArgs (args: readonly unknown[]): { bytes: Uint8Array, port: number, address: string, callback: SendCallback | undefined } {
  let [msg, offset, length, port, address, callback] = args
  let bytes: Uint8Array
  if ((address !== undefined && address !== null && address !== '') || (port !== undefined && port !== null && port !== 0 && typeof port !== 'function')) {
    bytes = sliceMessage(msg, offset, length)
  } else {
    callback = port
    port = offset
    address = length
    bytes = Array.isArray(msg) ? toBytesJoined(msg.map(messageBytes)) : messageBytes(msg)
  }
  if (typeof address === 'function') { callback = address; address = undefined }
  const validatedPort = validatePort(port, 'Port', false)
  if (address !== undefined && address !== null && typeof address !== 'string') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "address" argument must be of type string. Received type ${typeof address}`)
  }
  return {
    bytes,
    port: validatedPort,
    address: typeof address === 'string' && address !== '' ? address : '127.0.0.1',
    callback: typeof callback === 'function' ? callback as SendCallback : undefined
  }
}

/**
 * What `bind` failed with, as Node words it (`toNodeError` does): with the address asked for (every interface when none
 * was) and the port. A taken port reads `bind EADDRINUSE 127.0.0.1:6881`, and a bind the browser refused is Node's
 * `EACCES` with what was asked (`refused.ts`).
 */
function bindError (error: unknown, host: string | undefined, port: number): ReturnType<typeof toNodeError> {
  const refused = refusedOpen(error, 'bind', host, port)
  if (refused !== undefined) return refused
  return toNodeError(error, { syscall: 'bind', address: host ?? '0.0.0.0', port })
}

/** A datagram socket's share with other processes (`child.send(message, socket)`). */
export interface DatagramShare {
  /** Gives a datagram to another process when its turn has come; false leaves it to this socket. */
  offer: (datagram: Datagram, socket: Socket) => boolean
  /** True while another process still receives: `handle` is then closed by the share, not by this socket. */
  keep: (handle: UdpSocket) => boolean
}

/** The bound handle of each socket, read by `refusalsOf` and by nothing an app can call. */
const handles = new WeakMap<object, UdpSocket>()

/**
 * The refusals of a bound socket's broker handle: one entry for each datagram the site's permissions kept from being
 * sent, with the address and port it was for. `undefined` before the socket is bound. The stream has one reader, so a
 * client reads it once.
 */
export function refusalsOf (socket: Socket): ReadableStream<SendRefusal> | undefined {
  return handles.get(socket)?.refusals
}

const setReceiveSize = options.setBufferSize('uv_recv_buffer_size')
const setSendSize = options.setBufferSize('uv_send_buffer_size')

export interface Socket {
  connect (port: number, address?: string, callback?: (error?: Error) => void): void
  connect (port: number, callback?: (error?: Error) => void): void
  disconnect (): void
  remoteAddress (): { address: string, family: string, port: number }
}

export class Socket extends EventEmitter {
  private readonly bindFn: UdpBindFn
  private readonly lookupFn: UdpLookupFn
  private handle: UdpSocket | null = null
  /** `null` once settled when close() came before the bind reached the broker. */
  private bindPromise: Promise<UdpSocket | null> | null = null
  private bindPort = 0
  private writer: WritableStreamDefaultWriter<{ data: Uint8Array, address: string, port: number, family: 'IPv4' | 'IPv6' }> | null = null
  private closing = false
  private refed = true
  declare [kShare]?: DatagramShare

  constructor (bindFn: UdpBindFn, lookupFn: UdpLookupFn = defaultLookup) {
    super()
    this.bindFn = bindFn
    this.lookupFn = lookupFn
  }

  address (): { address: string, port: number, family: string } {
    const handle = this.handle
    if (handle === null) {
      throw Object.assign(new Error('orivon-node-shim: dgram socket is not bound yet'), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' })
    }
    return { address: handle.localAddress, port: handle.localPort, family: isIP(handle.localAddress) === 6 ? 'IPv6' : 'IPv4' }
  }

  /** bind([port][, address][, callback]) or bind(options[, callback]) -- every real Node overload k-rpc-socket's `bind.apply` can forward. */
  bind (...args: readonly unknown[]): this {
    // Real Node throws ERR_SOCKET_ALREADY_BOUND here, and the throw is the
    // point: without it the second bind() overwrote `handle`/`writer` and the
    // FIRST UdpSocket was left open with nothing able to reach it -- measured
    // as two handles created, zero closed. That orphan still counts against
    // the simultaneous-socket allowance the app declared in its manifest and
    // the user approved (A80), so the leak is spent against a number a person
    // consented to, and surfaces later as a refusal on a socket the app did
    // ask for.
    if (this.handle !== null || this.bindPromise !== null) {
      throw Object.assign(
        new Error('orivon-node-shim: dgram socket is already bound'),
        { code: 'ERR_SOCKET_ALREADY_BOUND' }
      )
    }
    const rest = [...args]
    const callback = typeof rest[rest.length - 1] === 'function' ? rest.pop() as () => void : undefined
    const first = rest[0]
    // A handle of `dgram._createSocketHandle` names what to bind.
    const held = listenSpec(first)
    const port = held?.port ?? (typeof first === 'object' && first !== null ? (first as { port?: number }).port ?? 0 : (typeof first === 'number' ? first : 0))
    const address = held !== undefined ? held.host : typeof first === 'object' && first !== null ? (first as { address?: unknown }).address : rest[1]
    // Node reads a falsy address as "every interface".
    const host = typeof address === 'string' && address !== '' ? address : undefined
    const wanted = scopeForHost(host)
    if (wanted === undefined) {
      throw refuseShim('dgram.Socket#bind(address)', 'unimplemented',
        `orivon.net.udpBind binds loopback or every interface, never one other address, so binding '${String(address)}' ` +
        'cannot be honoured, and binding wider than asked would expose to the network a socket the app meant to ' +
        'keep narrower. Pass \'127.0.0.1\' for this device only, or omit the address or pass \'0.0.0.0\' for every interface.')
    }
    if (callback !== undefined) this.once('listening', callback)

    // A port this realm is still letting go of is asked for once the broker
    // has let it go (../port-releases.ts); a socket closed meanwhile never asks.
    // Async-IIFE-wrapped for the same reason net/socket.ts's connect()
    // is: `this.bindFn` can throw synchronously (getOrivon() does), and
    // every other failure here surfaces through 'error', never a throw.
    const before = portReleased('udp', port)
    this.bindPort = port
    const promise = (async () => {
      if (before !== undefined) await before
      if (this.closing) return null
      return await openAtScope((scope) => this.bindFn({ port, scope }), wanted)
    })()
    this.bindPromise = promise
    // Two-argument then(): a 'listening' listener that throws is the app's own
    // uncaught exception, never a failed bind.
    promise.then((handle) => {
      // Closed meanwhile: close() releases what came back.
      if (handle === null || this.closing) return
      this.handle = handle
      handles.set(this, handle)
      if (!this.refed) holdHandle(handle, false)
      this.writer = handle.writable.getWriter()
      this._pumpMessages(handle)
      fromEventLoop(() => { this.emit('listening') })
    }, (error: unknown) => {
      // A FAILED bind leaves the socket UNBOUND, so it has to stay
      // re-bindable -- real Node resets its own bind state on failure for
      // exactly that reason, and the retry-on-another-port-after-EADDRINUSE
      // pattern depends on it. Without this reset the guard above bricks the
      // Socket permanently on the commonest path there is: udpBind denied
      // because the origin holds no grant yet, the user then approves one,
      // and the app's retry throws ERR_SOCKET_ALREADY_BOUND forever.
      // Compared against `promise` rather than cleared outright so a stale
      // rejection cannot wipe out a newer bind's own in-flight promise.
      if (this.bindPromise === promise) this.bindPromise = null
      // As Node, a socket closed while it bound reports nothing more.
      if (!this.closing) fromEventLoop(() => { this.emit('error', bindError(error, host, port)) })
    })
    return this
  }

  private _pumpMessages (handle: UdpSocket): void {
    const reader = handle.readable.getReader()
    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) return
          if (this[kShare]?.offer(value, this) === true) continue
          const rinfo: RemoteInfo = { address: value.address, port: value.port, family: value.family, size: value.data.length }
          // A 'message' listener that throws stops neither this loop nor the socket, as in Node.
          fromEventLoop(() => { this.emit('message', Buffer.from(value.data), rinfo) })
        }
      } catch (error) {
        if (!this.closing) fromEventLoop(() => { this.emit('error', toNodeError(error)) })
      }
    })()
  }

  [kAdopt] (handle: UdpSocket): void {
    this.handle = handle
    this.bindPromise = Promise.resolve(handle)
    handles.set(this, handle)
    holdHandle(handle, this.refed)
    this.writer = handle.writable.getWriter()
    this._pumpMessages(handle)
  }

  send (...args: readonly unknown[]): void {
    if (this.closing) throw notRunning()
    const { bytes, port, address, callback } = parseSendArgs(args)
    // Node reports a failed send to its callback, or as 'error' when it has none.
    const report = (error: Error | null): void => {
      fromEventLoop(() => {
        if (callback !== undefined) callback(error)
        else if (error !== null && !this.closing) this.emit('error', error)
      })
    }
    const resolved = isIP(address) !== 0 ? Promise.resolve(address) : this.lookupFn(address)
    resolved.then((ip) => {
      if (bytes.length > LIMITS.maxDatagramBytes) { report(systemError('EMSGSIZE', 'send', { address: ip, port })); return }
      const family = isIP(ip) === 6 ? 'IPv6' as const : 'IPv4' as const
      const promise = this.writer !== null ? Promise.resolve(this.writer) : this.writerOnceBound()
      return promise.then((writer) => writer.write({ data: bytes, address: ip, port, family }))
        .then(() => report(null), (error: unknown) => report(toNodeError(error, { syscall: 'send', address: ip, port })))
    }, (error: unknown) => report(toNodeError(error, { syscall: 'getaddrinfo', hostname: address })))
  }

  /** send() before bind() binds implicitly, as Node's does. */
  private async writerOnceBound (): Promise<WritableStreamDefaultWriter<{ data: Uint8Array, address: string, port: number, family: 'IPv4' | 'IPv6' }>> {
    const handle = await (this.bindPromise ?? this.bind().bindPromise)
    if (handle === null) throw notRunning()
    return this.writer ?? handle.writable.getWriter()
  }

  close (callback?: () => void): this {
    // Node emits 'close' exactly once and throws ERR_SOCKET_DGRAM_NOT_RUNNING
    // on a second call. Emitting it twice made a caller that releases
    // resources in its own 'close' handler release them twice -- measured.
    if (this.closing) throw notRunning()
    if (callback !== undefined) this.once('close', callback)
    this.closing = true
    const handle = this.handle
    const pending = handle !== null
      ? (this[kShare]?.keep(handle) === true ? Promise.resolve() : handle.close())
      : (this.bindPromise?.then(async (bound) => { await bound?.close() }) ?? Promise.resolve())
    const released = pending.catch(() => {})
    // A bind on this port in this realm waits until the broker has let it go.
    if (handle !== null || this.bindPromise !== null) releasingPort('udp', handle?.localPort ?? this.bindPort, released)
    void released.then(() => { fromEventLoop(() => { this.emit('close') }) })
    return this
  }

  // A135: named by presence, not by absence -- real methods (not a
  // module-level refusingProxy wrap) for the same duck-typing reason
  // net/socket.ts's own ref/unref/setTimeout methods give: this is a
  // stateful, feature-detected EventEmitter instance, and a throw-on-read
  // proxy would make a defensive `typeof socket.setBroadcast === 'function'`
  // check itself throw.

  /** Whether the socket keeps a forked child or a thread running (handle-ref.ts), asked before or after it binds. */
  ref (): this { return this.holds(true) }
  unref (): this { return this.holds(false) }

  private holds (held: boolean): this {
    this.refed = held
    if (this.handle !== null) holdHandle(this.handle, held)
    return this
  }

  // The options (dgram-options.ts): those that only tune delivery do nothing and answer as Node does, the
  // memberships of a multicast group refuse as a call the caller has no right to make.

  private optionState (): SocketState {
    if (this.closing) return 'closed'
    return this.handle === null ? 'unbound' : 'bound'
  }

  setTTL (ttl: number): number { return options.setTTL(this.optionState(), ttl) }
  setMulticastTTL (ttl: number): number { return options.setMulticastTTL(this.optionState(), ttl) }
  setMulticastLoopback<T> (flag: T): T { return options.setMulticastLoopback(this.optionState(), flag) }
  setBroadcast (_flag: boolean): void { options.setBroadcast(this.optionState()) }
  setMulticastInterface (interfaceAddress: string): void { options.setMulticastInterface(this.optionState(), interfaceAddress) }
  setRecvBufferSize (size: number): void { setReceiveSize(this.optionState(), size) }
  setSendBufferSize (size: number): void { setSendSize(this.optionState(), size) }
  addMembership (multicastAddress: string, _multicastInterface?: string): void { options.addMembership(this.optionState(), multicastAddress) }
  dropMembership (multicastAddress: string, _multicastInterface?: string): void { options.dropMembership(this.optionState(), multicastAddress) }
  addSourceSpecificMembership (sourceAddress: string, groupAddress: string, _multicastInterface?: string): void {
    options.addSourceSpecificMembership(this.optionState(), sourceAddress, groupAddress)
  }
  dropSourceSpecificMembership (sourceAddress: string, groupAddress: string, _multicastInterface?: string): void {
    options.dropSourceSpecificMembership(this.optionState(), sourceAddress, groupAddress)
  }
}

installConnect(Socket)
// Node's name, whatever a bundler calls the class beside `net`'s.
Object.defineProperty(Socket, 'name', { value: 'Socket' })
registerHandleClass('dgram.Socket', Socket)
