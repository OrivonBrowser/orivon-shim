// dgram.Socket over orivon.net.udpBind's UdpSocket (handles.ts), following the states and argument rules of Node 24's
// `lib/dgram.js` (MIT). Node's dgram.Socket is an EventEmitter, not a stream: one packet in, one 'message' event out.
//
// A connected socket keeps its peer here: `send` goes to it, and only a datagram from it is delivered, as the system
// does for a connected UDP socket. Where the browser's socket can be connected it is too, and a closed port is then the
// socket's `error`, as on Linux (`dgram-peer.ts`).
//
// DENIAL DOES NOT REJECT A SEND, matching handle-contracts.md's UdpSocket section: `writable.write()` never rejects for
// a destination outside the grant, only `droppedOutbound`/`refusals` report it, and the Socket surfaces neither: no
// Node dgram API has a shape for "which past send was dropped". A send's callback therefore fires as soon as the
// broker has ACCEPTED the write, matching UDP's fire-and-forget delivery. The shim's own clients that need to know a
// datagram was refused (the DNS client) read `refusals` through `refusalsOf`, which an app cannot reach.

import { EventEmitter } from 'events'
import type { Datagram, SendRefusal, UdpSocket } from '../../contracts/handles.js'
import { LIMITS } from '../../contracts/limits.js'
import { abortSignalListener } from './dgram-signal.js'
import { invalidArgType, invalidProperty } from '../arg-errors.js'
import { codedError, systemError, toNodeError } from '../node-errors.js'
import { isIP } from './isip.js'
import { formatAddress, parseIPv6 } from './ip-address.js'
import { BlockList } from './block-list.js'
import { peerPort, readSend, validateNumber, validateString, validateUint32, type SendCall } from './dgram-args.js'
import { lookup } from './dns-lookup.js'
import * as options from './dgram-options.js'
import { notRunning, type SocketState } from './dgram-options.js'
import { Peering } from './dgram-peer.js'
import { DISCOVERY_PORTS, Multicast, discoveryOf, multicastHops } from './dgram-multicast.js'
import { refusedOpen } from './refused.js'
import { bindTarget, chosenEndpoints, ipFamilies, mappedIpv4, openBound, type BindTarget } from '../bind-scope.js'
import { listenSpec } from './server-handle.js'
import { portReleased, releasingPort } from '../port-releases.js'
import type { BindScope, IpFamily } from '../../contracts/index.js'
import { frameHere, fromEventLoop } from '../uncaught.js'
import { holdHandle } from './handle-ref.js'
import { born, callIn, gone } from './frames.js'
import { kAdopt, kShare, registerHandleClass } from './passable.js'
// One of the eight approved core-polyfill packages (module-map.ts) --
// imported directly rather than relying on a global `Buffer`. bencode
// (underneath bittorrent-dht) calls Buffer.isBuffer() on what a 'message'
// handler receives, so handing back a plain Uint8Array would fail that
// check silently.
import { Buffer } from 'buffer'
import { adoptable } from '../callable-class.js'

export type UdpBindFn = (opts: { port: number, scope: BindScope, family?: IpFamily, address?: string, reuseAddress?: true }) => Promise<UdpSocket>
/** Resolves a send's hostname to a literal of the socket's family (4 unless named); dns.lookup unless a test supplies one. */
export type UdpLookupFn = (hostname: string, family?: 4 | 6) => Promise<string>

export interface RemoteInfo {
  address: string
  port: number
  family: 'IPv4' | 'IPv6'
  size: number
}

/** The `lookup` option: Node calls it for the address of a `bind`, a `connect` and each `send` of an unconnected socket. */
type CustomLookup = (address: string, family: number, callback: (error: Error | null, ip?: string) => void) => void

export interface SocketOptions {
  type: 'udp4' | 'udp6'
  lookup?: CustomLookup
  /** A `udp6` socket takes IPv6 alone; without it, both versions on one port, as Node's does. */
  ipv6Only?: boolean
  /** Either one shares a discovery port with the programs that already hold it, where the browser can. */
  reuseAddr?: boolean
  reusePort?: boolean
  recvBufferSize?: number
  sendBufferSize?: number
  receiveBlockList?: BlockList
  sendBlockList?: BlockList
  signal?: AbortSignal
}

type Peer = { address: string, port: number, family: 'IPv4' | 'IPv6' }
type Writer = WritableStreamDefaultWriter<Datagram>

/** Linux's time to live for a datagram that names none. */
const DEFAULT_TTL = 64

/** What a buffer size reads before the app sets one: Linux's default. */
const DEFAULT_BUFFER_SIZE = 212992

/** `address` as the system writes it, a zone kept: a peer is told from others by its address, not by how it was written. */
function canonical (address: string): string {
  const parsed = parseIPv6(address)
  if (parsed === undefined) return address
  const zone = address.indexOf('%')
  return formatAddress(parsed) + (zone === -1 ? '' : address.slice(zone))
}

function familyOf (address: string): 'IPv4' | 'IPv6' {
  return isIP(address) === 6 ? 'IPv6' : 'IPv4'
}

function isLoopback (address: string): boolean {
  return address.startsWith('127.') || address.startsWith('::ffff:127.') || address === '::1'
}

function blocks (list: BlockList | undefined, address: string): boolean {
  return list?.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4') === true
}

function ipBlocked (ip: string): Error {
  return codedError(Error, 'ERR_IP_BLOCKED', `IP(${ip}) is blocked by net.BlockList`)
}

function defaultLookup (hostname: string, family: 4 | 6 = 4): Promise<string> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { family }, (error, address) => { if (error !== null) reject(error); else resolve(address) })
  })
}

/**
 * What `bind` failed with, as Node words it (`toNodeError` does): with the address asked for (every interface when none
 * was) and the port. A taken port reads `bind EADDRINUSE 127.0.0.1:6881`, and a bind the browser refused is Node's
 * `EACCES` with what was asked (`refused.ts`).
 */
function bindError (error: unknown, host: string | undefined, port: number): ReturnType<typeof toNodeError> {
  const refused = refusedOpen(error, 'bind', host, port)
  if (refused !== undefined) return refused
  return toNodeError(error, { syscall: 'bind', address: host ?? '0.0.0.0', ...(port > 0 ? { port } : {}) })
}

/** The error of a bind or a connect to an address of the other family, which the system refuses as an argument. */
function wrongFamily (syscall: string, address: string, port: number): Error {
  return systemError('EINVAL', syscall, { address, ...(port !== 0 ? { port } : {}) })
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

export class Socket extends adoptable(EventEmitter) {
  private readonly bindFn: UdpBindFn
  private readonly lookupFn: UdpLookupFn
  private readonly settings: Partial<SocketOptions>
  private handle: UdpSocket | null = null
  private bindState: 'unbound' | 'binding' | 'bound' = 'unbound'
  /** `null` once settled when close() came before the bind reached the broker. */
  private bindPromise: Promise<UdpSocket | null> | null = null
  private bindPort = 0
  private connectState: 'disconnected' | 'connecting' | 'connected' = 'disconnected'
  private peer: Peer | null = null
  private readonly peering = new Peering(() => { this.peerRefused() })
  private writer: Writer | null = null
  /** The calls waiting for the bind to finish, in order. */
  private queue: Array<() => void> | undefined
  private closing = false
  private receiveSize = 0
  private sendSize = 0
  private queuedBytes = 0
  private queuedSends = 0
  /** What `setTTL` set. */
  private ttl: number | undefined
  private readonly multicast: Multicast
  /** The context the socket was made in, which its messages and errors are told in. */
  private readonly made = born('UDPWRAP', this) ?? frameHere()
  private refed = true
  readonly type: string
  declare [kShare]?: DatagramShare

  constructor (bindFn: UdpBindFn, lookupFn: UdpLookupFn = defaultLookup, settings: Partial<SocketOptions> = {}, messageListener?: (msg: Buffer, rinfo: unknown) => void) {
    super()
    this.bindFn = bindFn
    this.lookupFn = lookupFn
    if (typeof messageListener === 'function') this.on('message', messageListener)
    this.settings = settings
    this.type = settings.type ?? 'udp4'
    this.multicast = new Multicast({
      udp4: this.type === 'udp4',
      handle: () => this.closing ? null : this.handle,
      whenBound: (call) => {
        if (this.bindState === 'unbound') this.bind({ port: 0 })
        if (this.bindState !== 'bound') this.enqueue(call)
        else call()
      },
      report: (error) => { if (!this.closing && this.listenerCount('error') > 0) callIn(this.made, () => { this.emit('error', error) }) }
    })
    const { lookup: custom, recvBufferSize, sendBufferSize, receiveBlockList, sendBlockList, signal } = settings
    if (custom !== undefined && typeof custom !== 'function') throw invalidArgType('lookup', 'of type function', custom)
    if (recvBufferSize) validateUint32('options.recvBufferSize', recvBufferSize)
    if (sendBufferSize) validateUint32('options.sendBufferSize', sendBufferSize)
    for (const [name, list] of [['receiveBlockList', receiveBlockList], ['sendBlockList', sendBlockList]] as const) {
      if (list && !BlockList.isBlockList(list)) throw invalidProperty(`options.${name}`, 'an instance of net.BlockList', list)
    }
    if (signal !== undefined) abortSignalListener(this, signal)
  }

  private healthCheck (): void {
    if (this.closing) throw notRunning()
  }

  private resolveAddress (address: string, callback: (error: Error | null, ip: string) => void): void {
    const custom = this.settings.lookup
    if (custom !== undefined) { custom(address, this.type === 'udp6' ? 6 : 4, (error, ip) => { callback(error, ip as string) }); return }
    if (isIP(address) !== 0) { queueMicrotask(() => { fromEventLoop(() => { callback(null, address) }) }); return }
    this.lookupFn(address, this.type === 'udp6' && ipFamilies() ? 6 : 4).then(
      (ip) => { fromEventLoop(() => { callback(null, ip) }) },
      (error: unknown) => { fromEventLoop(() => { callback(toNodeError(error, { syscall: 'getaddrinfo', hostname: address }), '') }) })
  }

  address (): { address: string, family: string, port: number } {
    this.healthCheck()
    const handle = this.handle
    if (handle === null) throw systemError('EBADF', 'getsockname')
    // A socket connected over loopback reads the loopback address, as the system gives it.
    let address = handle.localAddress
    if (this.peer !== null && isLoopback(this.peer.address)) {
      if (address === '0.0.0.0') address = '127.0.0.1'
      else if (address === '::') address = this.peer.address.startsWith('::ffff:') ? '::ffff:127.0.0.1' : '::1'
    }
    return { address, family: familyOf(address), port: handle.localPort }
  }

  remoteAddress (): Peer {
    this.healthCheck()
    if (this.peer === null) throw codedError(Error, 'ERR_SOCKET_DGRAM_NOT_CONNECTED', 'Not connected')
    return { address: this.peer.address, family: this.peer.family, port: this.peer.port }
  }

  /** bind([port][, address][, callback]) or bind(options[, callback]) -- every real Node overload k-rpc-socket's `bind.apply` can forward. */
  bind (...args: readonly unknown[]): this {
    this.healthCheck()
    // A second bind would overwrite the first UdpSocket, left open and counted against the site's declared sockets.
    if (this.bindState !== 'unbound') throw codedError(Error, 'ERR_SOCKET_ALREADY_BOUND', 'Socket is already bound')
    this.bindState = 'binding'
    const callback = args.length > 0 && typeof args[args.length - 1] === 'function' ? args[args.length - 1] as () => void : undefined
    if (callback !== undefined) {
      const listening = (): void => { remove(); callback.call(this) }
      const remove = (): void => { this.removeListener('error', remove); this.removeListener('listening', listening) }
      this.on('error', remove)
      this.on('listening', listening)
    }

    const first = typeof args[0] === 'function' ? undefined : args[0]
    const object = typeof first === 'object' && first !== null ? first as { port?: unknown, address?: unknown, fd?: unknown } : undefined
    // A handle of `dgram._createSocketHandle` names what to bind.
    const held = listenSpec(first)
    if (held === undefined && object !== undefined && typeof object.fd === 'number' && object.fd > 0) {
      // A page holds no descriptor a socket could be opened on.
      throw codedError(TypeError, 'ERR_INVALID_FD_TYPE', 'Unsupported fd type: UNKNOWN')
    }
    const asked = held !== undefined ? held.port : object !== undefined ? object.port : first
    const port = Number(asked) || 0
    const given = held !== undefined ? held.host : object !== undefined ? object.address : args[1]
    // Node reads a falsy address as "every interface".
    const address = typeof given === 'string' && given !== '' ? given : (this.type === 'udp6' ? '::' : '0.0.0.0')

    this.resolveAddress(address, (error, ip) => {
      if (this.closing) return
      if (error !== null) { this.bindFailed(error); return }
      const target = bindTarget(ip)
      // An address the browser cannot open is one this computer does not give.
      if (target === undefined) { this.bindFailed(systemError('EADDRNOTAVAIL', 'bind', { address: ip, ...(port !== 0 ? { port } : {}) })); return }
      if (ipFamilies() && isIP(ip) !== (this.type === 'udp6' ? 6 : 4)) { this.bindFailed(wrongFamily('bind', ip, port)); return }
      this.open(port, ip, target)
    })
    return this
  }

  private bindFailed (error: Error): void {
    this.bindState = 'unbound'
    this.queue = undefined
    if (this.connectState === 'connecting') this.connectState = 'disconnected'
    this.emit('error', error)
  }

  private open (port: number, host: string, target: BindTarget): void {
    // A port this realm is still letting go of is asked for once the broker
    // has let it go (../port-releases.ts); a socket closed meanwhile never asks.
    // `this.bindFn` can throw synchronously (getOrivon() does), and every
    // failure here surfaces through 'error', never a throw.
    const before = portReleased('udp', port)
    this.bindPort = port
    const family: { family?: IpFamily } = this.type === 'udp6' && target.address === undefined && ipFamilies()
      ? { family: host === '::1' || this.settings.ipv6Only === true ? 'ipv6' : 'both' }
      : {}
    const promise = (async () => {
      if (before !== undefined) await before
      if (this.closing) return null
      const shares = (this.settings.reuseAddr === true || this.settings.reusePort === true) && DISCOVERY_PORTS.has(port) && chosenEndpoints()
      const handle = await openBound(async (scope, chosen) => {
        // Sharing needs the permission and every interface: refused, the port is bound as before.
        if (shares && scope === 'network') {
          try {
            return await this.bindFn({ port, scope, reuseAddress: true, ...family, ...chosen })
          } catch (error) {
            if ((error as { code?: unknown } | null)?.code !== 'denied') throw error
          }
        }
        return await this.bindFn({ port, scope, ...family, ...chosen })
      }, target)
      if (typeof handle.joinGroup === 'function') this.multicast.found = await discoveryOf(handle)
      return handle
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
      fromEventLoop(() => { this.startListening() })
    }, (error: unknown) => {
      // A FAILED bind leaves the socket UNBOUND, so it can be bound again, as
      // Node's: an app retries after EADDRINUSE, or after the site is granted
      // what it lacked. Compared against `promise` so a stale rejection cannot
      // wipe out a newer bind.
      if (this.bindPromise === promise) this.bindPromise = null
      // As Node, a socket closed while it bound reports nothing more.
      if (!this.closing) fromEventLoop(() => { this.bindFailed(bindError(error, host, port)) })
    })
  }

  private startListening (): void {
    this.bindState = 'bound'
    if (this.settings.recvBufferSize) this.receiveSize = this.settings.recvBufferSize
    if (this.settings.sendBufferSize) this.sendSize = this.settings.sendBufferSize
    const queued = this.queue
    this.queue = undefined
    this.emit('listening')
    if (queued !== undefined) for (const call of queued) call()
  }

  /** Runs `call` once the socket is bound, after the calls already waiting. */
  private enqueue (call: () => void): void {
    (this.queue ??= []).push(call)
  }

  connect (port: unknown, address?: unknown, callback?: unknown): void {
    const to = peerPort(port)
    if (typeof address === 'function') { callback = address; address = '' } else if (address === undefined) address = ''
    validateString('address', address)
    if (this.connectState !== 'disconnected') throw codedError(Error, 'ERR_SOCKET_DGRAM_IS_CONNECTED', 'Already connected')
    this.connectState = 'connecting'
    if (this.bindState === 'unbound') this.bind({ port: 0 })
    const run = (): void => { this.connectTo(to, address as string, callback as ((error?: Error) => void) | undefined) }
    if (this.bindState !== 'bound') this.enqueue(run)
    else run()
  }

  private connectTo (port: number, address: string, callback: ((error?: Error) => void) | undefined): void {
    if (callback) this.once('connect', callback)
    this.resolveAddress(address || (this.type === 'udp6' ? '::1' : '127.0.0.1'), (lookupError, ip) => {
      if (this.closing) return
      const to = lookupError === null ? this.destination(ip) : ip
      const failure = lookupError ?? (blocks(this.settings.sendBlockList, ip) ? ipBlocked(ip) : typeof to === 'string' ? null : systemError(to.code, 'connect', { address: ip, port }))
      if (failure !== null) {
        this.connectState = 'disconnected'
        queueMicrotask(() => {
          fromEventLoop(() => {
            if (callback) { this.removeListener('connect', callback); callback(failure) } else this.emit('error', failure)
          })
        })
        return
      }
      this.connectState = 'connected'
      this.peer = { address: canonical(ip), port, family: familyOf(ip) }
      if (this.handle !== null) this.peering.connect(this.handle, { address: to as string, port })
      queueMicrotask(() => { fromEventLoop(() => { this.emit('connect') }) })
    })
  }

  /** Node's word for a datagram that met a closed port: the next receive of the connected socket fails with it. */
  private peerRefused (): void {
    if (this.closing || this.connectState !== 'connected') return
    callIn(this.made, () => { this.emit('error', systemError('ECONNREFUSED', 'recvmsg')) })
  }

  /**
   * The address the browser is given for a datagram to `ip`, or the code Node's socket fails with: a `udp4` socket
   * reaches IPv4 alone, and a `udp6` one IPv6 and, unless it takes IPv6 alone, the IPv4 addresses written `::ffff:`.
   */
  private destination (ip: string): string | { code: 'EINVAL' | 'ENETUNREACH' } {
    if (!ipFamilies()) return ip
    if (this.type !== 'udp6') return isIP(ip) === 6 ? { code: 'EINVAL' } : ip
    if (isIP(ip) === 4) return { code: 'EINVAL' }
    const plain = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
    if (plain === undefined) return ip
    return this.settings.ipv6Only === true || this.handle?.localAddress === '::1' ? { code: 'ENETUNREACH' } : plain
  }

  disconnect (): void {
    if (this.connectState !== 'connected') throw codedError(Error, 'ERR_SOCKET_DGRAM_NOT_CONNECTED', 'Not connected')
    this.connectState = 'disconnected'
    this.peer = null
    if (this.handle !== null) this.peering.disconnect(this.handle)
  }

  private _pumpMessages (handle: UdpSocket): void {
    const reader = handle.readable.getReader()
    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) return
          // On an IPv6 socket an IPv4 sender is written as Node writes it.
          const datagram: Datagram = handle.localAddress.includes(':') && value.family === 'IPv4'
            ? { ...value, address: mappedIpv4(value.address), family: 'IPv6' }
            : value
          // A connected socket hears its peer only.
          if (this.peer !== null && (canonical(datagram.address) !== this.peer.address || datagram.port !== this.peer.port)) continue
          if (blocks(this.settings.receiveBlockList, datagram.address)) continue
          if (this[kShare]?.offer(datagram, this) === true) continue
          const rinfo: RemoteInfo = { address: datagram.address, family: datagram.family, port: datagram.port, size: datagram.data.length }
          // A 'message' listener that throws stops neither this loop nor the socket, as in Node.
          callIn(this.made, () => { this.emit('message', Buffer.from(datagram.data), rinfo) })
        }
      } catch (error) {
        if (!this.closing) callIn(this.made, () => { this.emit('error', toNodeError(error)) })
      }
    })()
  }

  [kAdopt] (handle: UdpSocket): void {
    this.bindState = 'bound'
    this.handle = handle
    this.bindPromise = Promise.resolve(handle)
    handles.set(this, handle)
    holdHandle(handle, this.refed)
    this.writer = handle.writable.getWriter()
    this._pumpMessages(handle)
  }

  /** Node's `send`, in the forms `dgram-args.ts` reads. A send before the bind binds, and waits for it. */
  send (...args: readonly unknown[]): void {
    const call = readSend(args, this.connectState === 'connected')
    this.healthCheck()
    if (this.bindState === 'unbound') this.bind({ port: 0 })
    if (this.bindState !== 'bound') this.enqueue(() => { this.transmit(call) })
    else this.transmit(call)
  }

  private transmit (call: SendCall): void {
    const { list, callback } = call
    // A call made for a peer the socket no longer has is dropped.
    const peer = call.port === undefined ? this.peer : null
    const port = peer?.port ?? call.port
    if (port === undefined) return
    const size = list.reduce((total, part) => total + part.length, 0)
    // Queued from the call until the broker has taken the datagram or it failed.
    this.queuedBytes += size
    this.queuedSends += 1
    const report = (error: Error | null): void => {
      this.queuedBytes -= size
      this.queuedSends -= 1
      // Node tells a failed send to its callback, and drops it when there is none.
      if (callback !== undefined) queueMicrotask(() => { fromEventLoop(() => { if (error === null) callback(null, size); else callback(error) }) })
    }
    const put = (ip: string): void => {
      if (this.closing) return
      if (peer === null && blocks(this.settings.sendBlockList, ip)) { report(ipBlocked(ip)); return }
      const context = { syscall: 'send', address: call.address ?? ip, port }
      if (size > LIMITS.maxDatagramBytes) { report(systemError('EMSGSIZE', 'send', context)); return }
      const to = this.destination(ip)
      if (typeof to !== 'string') { report(systemError(to.code, 'send', context)); return }
      // Node's sockets send to the limited broadcast address only after setBroadcast(true).
      if (to === '255.255.255.255' && this.multicast.bound && !this.multicast.broadcast) { report(systemError('EACCES', 'send', context)); return }
      // A group has its own time to live. For another address, a limit at or above the system's own cuts no path
      // short, and a datagram that names one is not sent through a proxy or a tunnel, so only a lower one is named.
      const ttl = options.isGroup(to) ? multicastHops(to, this.multicast.ttl) : this.ttl !== undefined && this.ttl < DEFAULT_TTL ? this.ttl : undefined
      const hops = ttl !== undefined && this.handle?.datagramTtl === true ? { ttl } : {}
      const data = Buffer.concat(list)
      // Behind the browser's connect or disconnect, so that what it hears is set before the datagram leaves.
      this.peering.after(() => {
        this.multicast.after(() => {
          ;(this.writer as Writer).write({ data, address: to, port, family: familyOf(to), ...hops })
            .then(() => { report(null) }, (error: unknown) => { report(toNodeError(error, context)) })
        })
      })
    }
    if (peer !== null) { put(peer.address); return }
    this.resolveAddress(call.address ?? (this.type === 'udp6' && (this.settings.lookup !== undefined || ipFamilies()) ? '::1' : '127.0.0.1'), (error, ip) => {
      if (error === null) { put(ip); return }
      if (callback !== undefined) report(error)
      else if (!this.closing) this.emit('error', error)
    })
  }

  sendto (buffer: unknown, offset: unknown, length: unknown, port: unknown, address: unknown, callback?: unknown): void {
    validateNumber('offset', offset)
    validateNumber('length', length)
    validateNumber('port', port)
    validateString('address', address)
    this.send(buffer, offset, length, port, address, callback)
  }

  getSendQueueSize (): number { this.healthCheck(); return this.queuedBytes }
  getSendQueueCount (): number { this.healthCheck(); return this.queuedSends }

  close (callback?: () => void): this {
    if (typeof callback === 'function') this.on('close', callback)
    // Behind the sends and the connect still waiting for the bind, as in Node.
    if (this.queue !== undefined && !this.closing) { this.queue.push(() => { this.close() }); return this }
    // Node emits 'close' exactly once and throws ERR_SOCKET_DGRAM_NOT_RUNNING on a second call.
    this.healthCheck()
    this.closing = true
    this.peering.close()
    const handle = this.handle
    // Behind a datagram still waiting for a multicast call, or for the browser's connect, to be answered.
    const shut = async (bound: UdpSocket): Promise<void> => await (this.multicast.pending?.then(async () => { await bound.close() }) ?? bound.close())
    const pending = handle !== null
      ? (this[kShare]?.keep(handle) === true ? Promise.resolve() : this.peering.pending?.then(async () => { await shut(handle) }) ?? shut(handle))
      : (this.bindPromise?.then(async (bound) => { await bound?.close() }) ?? Promise.resolve())
    const released = pending.catch(() => {})
    // A bind on this port in this realm waits until the broker has let it go.
    if (handle !== null || this.bindPromise !== null) releasingPort('udp', handle?.localPort ?? this.bindPort, released)
    void released.then(() => { fromEventLoop(() => { this.emit('close') }); gone(this.made) })
    return this
  }

  async [Symbol.asyncDispose] (): Promise<void> {
    if (this.closing) return
    await new Promise<void>((resolve) => { this.close(resolve) })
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

  setTTL (ttl: number): number { const set = options.setTTL(this.optionState(), ttl); this.ttl = ttl | 0; return set }
  setMulticastTTL (ttl: number): number { const set = options.setMulticastTTL(this.optionState(), ttl); this.multicast.ttl = ttl | 0; return set }
  setMulticastLoopback<T> (flag: T): T {
    const set = options.setMulticastLoopback(this.optionState(), flag)
    if (this.multicast.bound) this.multicast.loopback(Boolean(flag))
    return set
  }

  setBroadcast (flag: boolean): void { options.setBroadcast(this.optionState()); this.multicast.broadcast = Boolean(flag) }
  setMulticastInterface (interfaceAddress: string): void {
    options.setMulticastInterface(this.optionState(), interfaceAddress)
    if (this.multicast.bound) this.multicast.useInterface(interfaceAddress)
  }

  setRecvBufferSize (size: number): void { setReceiveSize(this.optionState(), size); if (size !== 0) this.receiveSize = size }
  setSendBufferSize (size: number): void { setSendSize(this.optionState(), size); if (size !== 0) this.sendSize = size }
  getRecvBufferSize (): number { setReceiveSize(this.optionState(), 0); return this.receiveSize || DEFAULT_BUFFER_SIZE }
  getSendBufferSize (): number { setSendSize(this.optionState(), 0); return this.sendSize || DEFAULT_BUFFER_SIZE }
  addMembership (multicastAddress: string, multicastInterface?: string): void {
    if (!this.takesGroups()) options.addMembership(this.optionState(), multicastAddress)
    options.needsGroup(multicastAddress)
    this.healthCheck()
    this.multicast.join('addMembership', String(multicastAddress), undefined, multicastInterface)
  }

  dropMembership (multicastAddress: string, multicastInterface?: string): void {
    if (!this.takesGroups()) options.dropMembership(this.optionState(), multicastAddress)
    options.needsGroup(multicastAddress)
    this.healthCheck()
    this.multicast.leave('dropMembership', String(multicastAddress), undefined, multicastInterface)
  }

  addSourceSpecificMembership (sourceAddress: string, groupAddress: string, multicastInterface?: string): void {
    if (!this.takesGroups()) options.addSourceSpecificMembership(this.optionState(), sourceAddress, groupAddress)
    options.sourceAndGroup(this.optionState(), sourceAddress, groupAddress)
    this.multicast.join('addSourceSpecificMembership', groupAddress, sourceAddress, multicastInterface)
  }

  dropSourceSpecificMembership (sourceAddress: string, groupAddress: string, multicastInterface?: string): void {
    if (!this.takesGroups()) options.dropSourceSpecificMembership(this.optionState(), sourceAddress, groupAddress)
    options.sourceAndGroup(this.optionState(), sourceAddress, groupAddress)
    this.multicast.leave('dropSourceSpecificMembership', groupAddress, sourceAddress, multicastInterface)
  }

  /** Whether group calls go to the browser: a bound socket that has them, or one not bound yet in a browser that may. */
  private takesGroups (): boolean {
    return this.multicast.bound || (this.handle === null && !this.closing && chosenEndpoints())
  }
}

// Node's name, whatever a bundler calls the class beside `net`'s.
Object.defineProperty(Socket, 'name', { value: 'Socket' })
registerHandleClass('dgram.Socket', Socket)
