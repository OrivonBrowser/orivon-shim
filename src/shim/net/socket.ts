// net.Socket, presented as a real `stream.Duplex` over the WHATWG streams
// orivon.net.connect/connectSecure return (ADR-0008).
//
// BACKPRESSURE IS REAL HERE: `_read` only pulls from the underlying reader
// when Node's stream machinery asks for more, and stops the instant `push()`
// reports the internal buffer is full. This class backs `.pipe()` chains
// carrying torrent piece data, where an eager pull would defeat the
// credit-window design handle-contracts.md's Backpressure section specifies.
//
// CONNECT HAS NO EVENT TO WAIT FOR (handles.ts rule 4): orivon.net.connect's
// Promise resolving IS the connect event. Every method that needs the
// handle queues behind `connectPromise` or a pending field rather than
// assuming `this.handle` is already set.
//
// autoDestroy and emitClose are passed explicitly, so the lifecycle holds under
// whichever `stream` a socket is built on (the page's, or Node's in a test): a
// socket whose both sides ended emits 'close' and releases its broker handle.

import '../child-signals-install.js'
import { Duplex } from 'stream'
import type { ConnectOptions } from '../../contracts/capability-api.js'
import type { TcpSocket } from '../../contracts/handles.js'
import { abortError, codedError, systemError, toNodeError } from '../node-errors.js'
import { toBytes } from '../stream-bytes.js'
import { refuseShim } from '../errors.js'
import { invalidArgType } from '../arg-errors.js'
import { dialQueue, dialWatches, retryLimitedDial } from '../limit-retry.js'
import { dialFrom, localEnd, type LocalEnd } from './local-end.js'
import { getOrivon } from '../orivon-global.js'
import { isIP } from './isip.js'
import { addressesMatch, parseIPv4, parseIPv6 } from './ip-address.js'
import { blockListOption, ipBlocked, isBlocked, screens, type AddressScreen } from './block-list-option.js'
import { refusedConnect } from './refused.js'
import { mappedIpv4 } from '../bind-scope.js'
import { lookup as shimLookup } from './dns-lookup.js'
import { connectPort, normalizeConnectArgs, type ConnectTarget } from './args.js'
import { ConnectAbandoned, ConnectFailure, dialResolved, planConnect, type ConnectContext, type LookupPlan } from './connect-lookup.js'
import { frameHere, fromEventLoop } from '../uncaught.js'
import { connectLocal } from './local/endpoints.js'
import { adoptable, callable } from '../callable-class.js'
import { born, callIn, gone, inFrame, inThisFrame, rootFrame } from './frames.js'
import { holdHandle, ownLiveness, trackHandle } from './handle-ref.js'
import { OnRead, onReadOption } from './onread.js'
import { kFailed, registerHandleClass } from './passable.js'

export type NetDialFn = (opts: ConnectOptions) => Promise<TcpSocket>

/** How a socket dials. Absent, it is orivon.net.connect, looked up when connect() runs, never at construction. */
export const kDial: unique symbol = Symbol('orivon-node-shim.dial')
/** Node's `asyncReset` of a pooled handle: what the socket reads from here on runs in the caller's context. */
export const kAsyncReset: unique symbol = Symbol('orivon-node-shim.asyncReset')

/** Set on an accepted socket whose listener is IPv6: its IPv4 addresses read `::ffff:a.b.c.d`. */
export const kMapped: unique symbol = Symbol('orivon-node-shim.mapped-ipv4')

export interface SocketOptions {
  [kMapped]?: boolean
  /** Default false, matching real Node: when the peer's FIN arrives, this side's writable auto-ends too, unless this is true. */
  allowHalfOpen?: boolean
  signal?: AbortSignal
  noDelay?: boolean
  keepAlive?: boolean
  keepAliveInitialDelay?: number
  /** A `net.BlockList` the socket checks addresses against, before it dials them and once connected (`net.connect`, `new net.Socket`, the http client); a TLS socket takes none. */
  blockList?: unknown
  /** Node's `onread`: what is read goes to a callback and buffer of the program's (onread.ts). */
  onread?: unknown
  /** stream.Duplex's own: `highWaterMark` sets both sides and wins over the other two. */
  highWaterMark?: number
  readableHighWaterMark?: number
  writableHighWaterMark?: number
  /** A server's `pauseOnConnect`, for the socket it accepts. */
  pauseOnCreate?: boolean
  [kDial]?: NetDialFn
}

const MARKS = ['highWaterMark', 'readableHighWaterMark', 'writableHighWaterMark'] as const

function marksOf (options: object): Pick<SocketOptions, typeof MARKS[number]> {
  const given = options as Record<string, unknown>
  return Object.fromEntries(MARKS.flatMap((name) => typeof given[name] === 'number' ? [[name, given[name]]] : []))
}

/** How long a destroyed socket waits for the handle to take what was written before it. */
const ACCEPTED_WAIT_MS = 500
/** How long after a reset the handle is closed. */
const RESET_CLOSE_MS = 500

function familyOf (address: string | undefined): 'IPv4' | 'IPv6' | undefined {
  if (address === undefined) return undefined
  return isIP(address) === 6 ? 'IPv6' : 'IPv4'
}

/** The writes a stream holds behind the one under way. */
function bufferedWrites (socket: unknown): Array<{ chunk: unknown, callback: (error?: Error | null) => void }> {
  return (socket as { _writableState: { getBuffer: () => Array<{ chunk: unknown, callback: (error?: Error | null) => void }> } })._writableState.getBuffer()
}

function socketClosedError (): Error & { code: string } {
  return codedError(Error, 'ERR_SOCKET_CLOSED', 'Socket is closed')
}

class NetSocket extends adoptable(Duplex) {
  remoteAddress: string | undefined
  remotePort: number | undefined
  localAddress: string | undefined
  localPort: number | undefined
  connecting = false
  bytesRead = 0
  private observed: { connected: () => void, closed: (error: unknown, received: number, sent: number) => void } | undefined
  /** Node's `socket.timeout`: the idle timeout last set with setTimeout(), undefined until one is. */
  timeout: number | undefined
  /** The `address:port` of every address a connect that resolved its host tried, once it tried several; absent otherwise, as in Node. */
  declare autoSelectFamilyAttemptedAddresses?: string[]
  /** The list a connect screens its addresses with: the option, or whatever the app assigns, read at each connect; absent until one is given, as in Node. */
  declare blockList?: AddressScreen

  protected readonly dial: NetDialFn
  private handle: TcpSocket | null = null
  /** The context the handle was made in: what the socket reads runs there, whoever asked for it. */
  made: object | undefined
  /** The resources this socket is, for `destroy` at its close. */
  protected readonly wraps: (object | undefined)[] = []
  /** The context of 'close': the handle's, but the root's for a socket the browser accepted. */
  protected closedIn: object | undefined
  /** The context destroy() was first called in: the server the socket was accepted by closes in it. */
  destroyedIn: object | undefined
  private timeoutIn: object | undefined
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private connectPromise: Promise<TcpSocket> | null = null
  /** Aborts the dial in flight when the socket is destroyed before it connects, as Node closes a connecting socket's attempt (ADR-0071). */
  private dialAbort: AbortController | undefined
  /** Which connect the socket is on: one more for each time it starts over, so a late answer is known for an old one. */
  private life = 0
  /** Answers for what waits for the connection, given at once when the socket is destroyed before it. */
  private readonly unconnected = new Set<() => void>()
  private wantsRead = false
  private pumping = false
  private written = 0
  /** Writes the handle has not answered. */
  private writing = 0
  /** The last write given to the open handle. */
  private lastWrite: Promise<void> | undefined
  /** How many writes wait behind the connection while its own events run: a listener of those may turn the peer away. */
  private heldBack = 0
  private idleTimer: ReturnType<typeof globalThis.setTimeout> | undefined
  private hadError = false
  private resetOnDestroy = false
  /** Connected by a local path: no address at either end, and no reset. */
  private isLocal = false
  private refed = true
  /** The end of its own the connect under way asked for (local-end.ts). */
  protected leaving: LocalEnd | undefined
  /** `ref`/`unref` of a connect by path still on its way: what holds a thread until it answers. */
  private holdPending: ((held: boolean) => void) | undefined
  private pendingNoDelay: boolean | undefined
  /** Node's `_host`: the name last connected to, `null` for an address. */
  _host: string | null = null
  /** The addresses 'lookup' announced before this connect dialled. */
  private announced: string[] = []
  private pendingKeepAlive: { enable: boolean, initialDelay: number } | undefined
  private readonly onRead: OnRead | undefined

  constructor (options: SocketOptions & { fd?: unknown } = {}) {
    // `writable: false` and `readable: false` are stream.Duplex's own: a side ended from the start.
    const { writable, readable } = options as { writable?: boolean, readable?: boolean }
    super({ allowHalfOpen: options.allowHalfOpen ?? false, autoDestroy: true, emitClose: true, ...marksOf(options), ...(writable === false ? { writable } : {}), ...(readable === false ? { readable } : {}) })
    // A pipe past stderr is the one descriptor a socket can be made over (../child-process/extra-pipe.ts).
    const pipe = typeof options.fd === 'number'
      ? (globalThis as unknown as Record<symbol, Map<number, { socketHandle: () => TcpSocket }> | undefined>)[Symbol.for('orivon.process.pipes')]?.get(options.fd)
      : undefined
    if (options.fd !== undefined && pipe === undefined) {
      throw refuseShim('net.Socket({ fd })', 'not-applicable',
        'wrapping an existing file descriptor is not available: a renderer holds no OS descriptors, only orivon.net handles.')
    }
    this.dial = options[kDial] ?? (async (opts) => await retryLimitedDial(opts.signal, async () => await getOrivon().net.connect(opts)))
    if (options.noDelay === true) this.setNoDelay(true)
    if (options.keepAlive === true) this.setKeepAlive(true, options.keepAliveInitialDelay)
    const signal = options.signal
    if (signal !== undefined) {
      if (signal.aborted) process.nextTick(() => this.destroy(abortError(signal.reason)))
      else signal.addEventListener('abort', () => this.destroy(abortError(signal.reason)), { once: true })
    }
    const onread = onReadOption(options.onread)
    if (onread !== undefined) this.onRead = new OnRead(onread)
    const blockList = blockListOption(options)
    if (blockList !== undefined) this.blockList = blockList
    if (pipe !== undefined) {
      this.isLocal = true
      this.attachHandle(pipe.socketHandle())
    }
  }

  /** `connect(options[, cb])`, `connect(path[, cb])`, `connect(port[, host][, cb])` -- Node's own overloads and argument errors. */
  connect (...args: readonly unknown[]): this {
    const { options, callback } = normalizeConnectArgs(args)
    if (this.destroyed) this.reopen()
    // Node takes any truthy `path` as a local endpoint.
    if (options.path !== undefined && options.path !== null && options.path !== '') {
      if (typeof options.path !== 'string') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.path" property must be of type string. Received type ${typeof options.path} (${String(options.path)})`)
      return this.connectPath(options.path, callback)
    }
    const port = connectPort(options)
    const host = typeof options.host === 'string' && options.host !== '' ? options.host : 'localhost'
    if (this.connecting || this.handle !== null) {
      this.destroy(systemError('EISCONN', 'connect', { address: host, port }))
      return this
    }
    // The list as it is now: a name the browser dials is checked against it once connected.
    const screen = this.blockList ?? undefined
    const plan = this.resolvePlan(options, host, screen)
    this.leaving = localEnd(options)
    this.announced = []
    // Node keeps the name it dials here, and TLS over this socket checks the certificate for it.
    this._host = isIP(host) === 0 ? host : null
    if (callback !== undefined) this.once('connect', callback)
    this.connecting = true
    this.handleBorn()
    const attempt = born('TCPCONNECTWRAP', { address: host, port }, this.made)
    this.refreshIdleTimer()
    // An async IIFE, never a bare call: `dial` can throw synchronously
    // (getOrivon() does before the preload has run), and that must still
    // arrive as an 'error' event, never a throw out of connect().
    // Queued (limit-retry.ts's dialQueue); a socket destroyed while it waited is never dialled.
    const abandon = new AbortController()
    this.dialAbort = abandon
    // Node asks its resolver for a name from the socket; the browser resolves it inside the dial here.
    const resolving = plan === undefined && isIP(host) === 0 ? born('GETADDRINFOREQWRAP', { hostname: host }, this.made) : undefined
    const promise = plan === undefined
      ? this.dialHost(host, port, abandon.signal, screen)
      : dialResolved(this.connectContext(host, port, options.port, abandon.signal, screen), plan)
    this.settle(promise, host, port, attempt, resolving, plan === undefined && isIP(host) === 0)
    return this
  }

  /** A destroyed socket that is connected again starts over, as Node's does: a reconnect on the same object. */
  private reopen (): void {
    const sawEnd = (this as unknown as { _readableState?: { endEmitted?: boolean } })._readableState?.endEmitted === true
    this.life++
    this.handle = null
    this.reader = null
    this.writer = null
    this.connectPromise = null
    this.dialAbort = undefined
    this.holdPending = undefined
    this._host = null
    this.destroyedIn = undefined
    this.hadError = false
    this.resetOnDestroy = false
    this.isLocal = false
    this.wantsRead = false
    this.pumping = false
    this.writing = 0
    this.lastWrite = undefined
    this.written = 0
    this.bytesRead = 0
    this.connecting = false
    this.remoteAddress = this.localAddress = undefined
    this.remotePort = this.localPort = undefined
    ;(this as unknown as { _undestroy: () => void })._undestroy()
    // The stream ends its own side on the peer's end once; the next connection needs that again.
    if (sawEnd && !this.allowHalfOpen) this.once('end', () => { if (!this.writableEnded) this.end() })
  }

  /** Dials by `start` alone, for a socket whose connection is not a `host` and `port` to dial. */
  protected dialThrough (start: (signal: AbortSignal) => Promise<TcpSocket>, host: string, port: number): void {
    this.connecting = true
    this.refreshIdleTimer()
    const abandon = new AbortController()
    this.dialAbort = abandon
    this.settle(start(abandon.signal), host, port)
  }

  /** What happens to the socket when the dial in `promise` answers. */
  private settle (promise: Promise<TcpSocket>, host: string, port: number, attempt?: object, resolving?: object, named = false): void {
    const resolved = (): void => {
      inFrame(resolving, () => {})
      gone(resolving)
    }
    this.connectPromise = promise
    const life = this.life
    // Told to `netLog` where one is logging (`src/shim-electron/net-observer.ts`).
    this.observed = (globalThis as { [key: symbol]: { socket?: (host: string, port: number) => Socket['observed'] } | undefined })[Symbol.for('orivon.net.observer')]?.socket?.(host, port)
    // Two-argument then(): a throw from a 'connect' listener is the app's own
    // uncaught exception (../uncaught.ts), never caught here to destroy the socket.
    promise.then((handle) => {
      resolved()
      if (life !== this.life) { handle.close().catch(() => {}); gone(attempt); return }
      this.dialAbort = undefined
      if (this.destroyed) { handle.close().catch(() => {}); return }
      this.attachHandle(handle)
      this.observed?.connected()
      this.connecting = false
      this.refreshIdleTimer()
      callIn(attempt ?? frameHere(), () => {
        // Node's 'lookup' of a name the browser resolved: the address it dialled is known once connected.
        const address: unknown = handle.remoteAddress
        if (named && typeof address === 'string' && isIP(address) !== 0 && !this.wasAnnounced(address)) this.emit('lookup', null, address, isIP(address), host)
        if (!this.destroyed && life === this.life) this.admit()
      })
      gone(attempt)
    }, (error: unknown) => {
      resolved()
      if (life !== this.life) { gone(attempt); return }
      this.dialAbort = undefined
      this.connecting = false
      callIn(attempt ?? frameHere(), () => {
        if (error instanceof ConnectFailure) this.destroy(error.error)
        else if (error instanceof ConnectAbandoned) this.destroy()
        else if (named) void this.failNamed(error, host, port)
        else this.failDial(error, host, port)
      })
      gone(attempt)
    })
  }

  /**
   * A dial by name that failed, with Node's 'lookup' first: a name that did not resolve is `getaddrinfo`'s error, and
   * any other failure follows the address the name has, asked for only when someone listens.
   */
  private async failNamed (error: unknown, host: string, port: number): Promise<void> {
    const life = this.life
    const code: unknown = (error as { platformCode?: unknown } | null | undefined)?.platformCode
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      const failure = Object.assign(systemError(code, 'getaddrinfo'), { message: `getaddrinfo ${code} ${host}`, hostname: host })
      this.emit('lookup', failure, undefined, undefined, host)
      this.destroy(failure)
      return
    }
    if (this.listenerCount('lookup') > 0 && this.announced.length === 0) {
      await new Promise<void>((resolve) => {
        shimLookup(host, {}, (failed, address, family) => {
          if (!this.destroyed && life === this.life && failed === null) this.emit('lookup', null, address, family, host)
          resolve()
        })
      })
    }
    if (!this.destroyed && life === this.life) this.failDial(error, host, port)
  }

  /**
   * How a connect to `host` finds the address it dials (`connect-lookup.ts`), or `undefined` to hand the name to the
   * browser. A TLS socket never resolves: the browser verifies the certificate for the name it is given.
   */
  protected resolvePlan (options: ConnectTarget, host: string, screen: AddressScreen | undefined): LookupPlan | undefined {
    return planConnect(options, host, screen)
  }

  /** A host that is an IP address, dialled as it stands unless the list holds it: that ends the connect with `ERR_IP_BLOCKED`, as in Node. */
  private async dialHost (host: string, port: number, signal: AbortSignal, screen: AddressScreen | undefined): Promise<TcpSocket> {
    const version = isIP(host)
    if (version !== 0 && isBlocked(screen, host, version)) throw new ConnectFailure(ipBlocked(host))
    if (version === 0) await this.announceName(host, signal)
    return await this.dialByName(host, port, signal, screen)
  }

  /**
   * Node resolves before it connects: where someone listens for 'lookup', the name's addresses are announced first, so
   * a listener that destroys the socket stops the dial. A name that does not resolve here is dialled all the same.
   */
  private async announceName (host: string, signal: AbortSignal): Promise<void> {
    // Two ticks: a listener added right after connect(), or on an http request's 'socket', is there.
    await new Promise<void>((resolve) => { process.nextTick(() => { process.nextTick(resolve) }) })
    if (signal.aborted || this.listenerCount('lookup') === 0) return
    const asked = frameHere()
    await new Promise<void>((resolve) => {
      shimLookup(host, { all: true }, (error, answers) => {
        if (error === null) {
          for (const { address, family } of answers) {
            if (signal.aborted) break
            this.announced.push(address)
            fromEventLoop(() => { this.emit('lookup', null, address, family, host) }, asked)
          }
        }
        resolve()
      })
    })
    if (signal.aborted) throw new ConnectAbandoned()
  }

  private wasAnnounced (address: string): boolean {
    const reached = isIP(address) === 4 ? parseIPv4(address) : parseIPv6(address)
    return reached !== undefined && this.announced.some((one) => {
      const other = isIP(one) === 4 ? parseIPv4(one) : parseIPv6(one)
      return other !== undefined && addressesMatch(reached, other)
    })
  }

  /**
   * One dial of the host by its name, waiting its turn in the realm's dial queue; a socket destroyed while it waited is
   * never dialled. The address the browser picked for a name is one the shim never saw, so under a list it is checked
   * once connected: a listed one is closed and ends the connect with `ERR_IP_BLOCKED` before the app sees `connect`
   * (the TCP handshake did happen).
   */
  private async dialByName (host: string, port: number, signal: AbortSignal, screen: AddressScreen | undefined): Promise<TcpSocket> {
    const handle = await dialQueue(async () => {
      if (this.destroyed || signal.aborted) throw socketClosedError()
      return await dialFrom(this.dial, { host, port, signal }, this.leaving)
    })
    const address: unknown = handle.remoteAddress
    const version = typeof address === 'string' ? isIP(address) : 0
    // A name whose reached address the browser cannot say, as through a proxy or a tunnel, cannot be checked at all.
    const unknown = version === 0 && isIP(host) === 0 && screens(screen)
    if (unknown || (version !== 0 && isBlocked(screen, address as string, version))) {
      handle.close().catch(() => {})
      throw new ConnectFailure(ipBlocked(unknown ? host : address as string))
    }
    return handle
  }

  /** What a connect that resolves its host does with this socket: its events, its dial queue and its errors. */
  private connectContext (host: string, port: number, askedPort: unknown, signal: AbortSignal, screen: AddressScreen | undefined): ConnectContext {
    const asked = frameHere()
    return {
      host,
      port,
      askedPort,
      signal,
      emit: (event, ...args) => { fromEventLoop(() => { this.emit(event, ...args) }, asked) },
      dialAddress: async (address, attempt) => await dialQueue(async () => {
        if (this.destroyed || attempt.aborted) throw socketClosedError()
        dialWatches.get(attempt)?.asked()
        return await dialFrom(this.dial, { host: address, port, signal: attempt }, this.leaving)
      }),
      dialName: async () => await this.dialByName(host, port, signal, screen),
      failure: (error, address) => this.connectFailure(error, address, port),
      attempted: (list) => { this.autoSelectFamilyAttemptedAddresses = list }
    }
  }

  /** Tells the app its socket is connected; what waited for that goes out once no listener has destroyed it. */
  private admit (): void {
    try {
      this.onConnected()
    } finally {
      // A listener's throw is the app's uncaught exception and leaves the socket open.
      if (!this.destroyed) this.heldBack = 0
    }
  }

  /** What a subclass announces once connected; a TLS socket adds 'secureConnect'. */
  protected onConnected (): void {
    this.emit('connect')
    this.emit('ready')
  }

  /** What a dial that failed does to the socket: destroys it with the error `connectFailure` reads it as. */
  protected failDial (error: unknown, host: string, port: number): void {
    this.destroy(this.connectFailure(error, host, port))
  }

  /**
   * How a failed dial reads to the app: a dial the browser refused is Node's `EACCES` with what was asked
   * (`refused.ts`). A TLS socket names its own permission there, and adds what its options could not change.
   */
  protected connectFailure (error: unknown, host: string, port: number): Error {
    return refusedConnect(error, host, port, false) ?? toNodeError(error, { syscall: 'connect', address: host, port })
  }

  /** A Unix socket or pipe name: a server this app holds (local/endpoints.ts). A TLS socket refuses it. */
  protected connectPath (path: string, callback: (() => void) | undefined): this {
    if (this.connecting || this.handle !== null) {
      this.destroy(systemError('EISCONN', 'connect', { address: path }))
      return this
    }
    if (callback !== undefined) this.once('connect', callback)
    this.connecting = true
    this.isLocal = true
    this.made = born('PIPEWRAP', this)
    this.wraps.push(this.made)
    this.refreshIdleTimer()
    const abandon = new AbortController()
    this.dialAbort = abandon
    const pending = trackHandle(ownLiveness())
    pending.set(this.refed)
    this.holdPending = pending.set
    // A socket destroyed while it connects holds nothing.
    abandon.signal.addEventListener('abort', pending.release, { once: true })
    const promise = connectLocal(path, abandon.signal, pending)
    this.connectPromise = promise
    const life = this.life
    promise.then((handle) => {
      if (life !== this.life) { handle.close().catch(() => {}); return }
      this.dialAbort = undefined
      if (this.destroyed) { handle.close().catch(() => {}); return }
      this.attachHandle(handle)
      this.connecting = false
      this.refreshIdleTimer()
      fromEventLoop(() => { this.admit() })
    }, (error: unknown) => {
      if (life !== this.life) return
      this.dialAbort = undefined
      this.connecting = false
      fromEventLoop(() => { this.destroy(error as Error) })
    })
    return this
  }

  [kAsyncReset] (): void {
    this.endWraps()
    this.handleBorn()
    this.closedIn = this.made
  }

  /** The resource the handle connect() makes is: what Node's `new TCP` is to it. */
  protected handleBorn (): void {
    this.made = born('TCPWRAP', this)
    this.wraps.push(this.made)
  }

  private endWraps (): void {
    for (const wrap of this.wraps.splice(0)) gone(wrap)
  }

  /** The one place a resolved TcpSocket becomes this instance's live handle, for connect() and fromAccepted() alike. */
  protected attachHandle (handle: TcpSocket): void {
    this.handle = handle
    // connect() set it when it made the handle; a socket handed an open one takes the running context.
    this.made ??= frameHere()
    this.closedIn = this.made
    this.remoteAddress = handle.remoteAddress
    this.remotePort = handle.remotePort
    this.localAddress = handle.localAddress
    this.localPort = handle.localPort
    this.reader = handle.readable.getReader()
    this.writer = handle.writable.getWriter()
    this.heldBack = this.connecting ? bufferedWrites(this).length : 0
    this.connectPromise = Promise.resolve(handle)
    // A reset or revocation rejects `closed` as well as the streams; the
    // streams are what report it, so this copy must not go unhandled.
    handle.closed.catch(() => {})
    if (!this.refed) holdHandle(handle, false)
    if (this.pendingNoDelay !== undefined) this.setNoDelay(this.pendingNoDelay)
    if (this.pendingKeepAlive !== undefined) this.setKeepAlive(this.pendingKeepAlive.enable, this.pendingKeepAlive.initialDelay)
    // Node starts reading a connected socket whether or not anything consumes it, so a peer that ends one with
    // nothing sent ends and closes it.
    if (!this.isPaused()) this.read(0)
    this.maybePump()
  }

  /**
   * Wraps an ALREADY-CONNECTED handle -- net.createServer's accepted
   * connections (net/server.ts) -- without connect()'s dial or its
   * 'connect' event: real Node's server-side sockets never fire 'connect'.
   */
  static fromAccepted (handle: TcpSocket, opts: SocketOptions = {}): Socket {
    const socket = new Socket(opts)
    socket.isLocal = handle.remoteAddress === undefined
    const server = frameHere()
    if (opts.pauseOnCreate === true) socket.pause()
    socket.attachHandle(handle)
    if (opts[kMapped] === true) {
      if (socket.remoteAddress !== undefined) socket.remoteAddress = mappedIpv4(socket.remoteAddress)
      if (socket.localAddress !== undefined) socket.localAddress = mappedIpv4(socket.localAddress)
    }
    // libuv accepts from no code's context, and the server's handle is what made this one.
    const root = rootFrame()
    socket.made = born('TCPWRAP', socket, server, root) ?? root
    socket.wraps.push(socket.made)
    socket.closedIn = socket.made
    return socket
  }

  override _read (): void {
    this.wantsRead = true
    this.maybePump()
  }

  private maybePump (): void {
    const reader = this.reader
    if (reader === null || !this.wantsRead || this.pumping || this.onRead?.stopped === true) return
    this.wantsRead = false
    this.pumping = true
    reader.read().then(({ done, value }) => {
      // The connection this read was of has been replaced by a reconnect.
      if (this.reader !== reader) return
      this.pumping = false
      // As Node, the end is read at once when nothing is buffered, so it is seen by a socket nothing consumes.
      if (done) { callIn(this.made, () => { this.push(null); if (this.readableLength === 0) this.read(0) }); return }
      this.bytesRead += value.length
      this.refreshIdleTimer()
      // true: still below the high-water mark, pull the next chunk now.
      // false: wait for _read(), which fires once a consumer drains.
      // A 'data' listener that threw had the chunk: Node goes on reading, and so does this.
      let more = true
      const onRead = this.onRead
      callIn(this.made, () => { more = onRead === undefined ? this.push(value) : onRead.deliver(this, value) })
      // A callback that threw had its piece: the reading goes on unless it answered `false`.
      if (more) {
        this.wantsRead = true
        this.maybePump()
      }
    }, (error: unknown) => {
      if (this.reader !== reader) return
      this.pumping = false
      callIn(this.made, () => { this[kFailed](toNodeError(error, { syscall: 'read' })) })
    })
  }

  [kFailed] (error: Error): void { this.destroy(error) }

  override pause (): this {
    if (this.onRead !== undefined) this.onRead.stopped = true
    return super.pause()
  }

  override resume (): this {
    const onRead = this.onRead
    if (onRead?.stopped === true) {
      onRead.stopped = false
      if (onRead.waiting) fromEventLoop(() => { onRead.deliver(this) }, this.made)
      this.wantsRead = true
      this.maybePump()
    }
    return super.resume()
  }

  override _write (chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    let bytes: Uint8Array
    try {
      bytes = toBytes(chunk)
    } catch (error) {
      callback(error as Error)
      return
    }
    const promise = this.connectPromise
    if (promise === null) { callback(socketClosedError()); return }
    this.refreshIdleTimer()
    // Node makes a request of its own only for a write the kernel does not take at once, so one past its buffer here.
    const request = bytes.length > this.writableHighWaterMark ? born('WRITEWRAP', {}, this.made) : undefined
    let answered = false
    const answer = (error?: Error): void => {
      if (answered) return
      answered = true
      this.unconnected.delete(abandon)
      callIn(request ?? frameHere(), () => { callback(error) })
      gone(request)
    }
    const neverSent = (): Error => codedError(Error, 'ERR_SOCKET_CLOSED_BEFORE_CONNECTION', 'Socket closed before the connection was established')
    const abandon = (): void => { this.writing--; answer(neverSent()) }
    this.writing++
    const early = this.handle === null
    if (early) this.unconnected.add(abandon)
    // To an open handle at once, as Node's write reaches the kernel in the call: a destroy() that follows keeps it.
    const sent = this.handle !== null && this.writer !== null
      ? this.writer.write(bytes)
      : promise.then(async (handle) => {
        // Answered already: the socket was destroyed before the dial answered.
        if (answered) return
        // Destroyed by a listener of 'connect' or 'secureConnect': nothing leaves.
        if (this.destroyed) throw socketClosedError()
        await (this.writer ?? handle.writable.getWriter()).write(bytes)
      })
    if (this.handle !== null) this.lastWrite = sent
    sent.finally(() => { if (!answered) this.writing-- }).then(() => {
      if (answered) return
      this.written += bytes.length
      this.refreshIdleTimer()
      answer()
    }, (error: unknown) => {
      // Written while connecting, and the connection never came: Node says that, and the socket's 'error' says why.
      answer(early && this.handle === null ? neverSent() : toNodeError(error, { syscall: 'write' }))
    })
  }

  override _final (callback: (error?: Error | null) => void): void {
    const promise = this.connectPromise
    if (promise === null) { callback(); return }
    // A failed connect already destroyed this socket with the real error;
    // _final has nothing to add to it.
    const request = born('SHUTDOWNWRAP', {}, this.made)
    let answered = false
    const answer = (error?: Error): void => {
      if (answered) return
      answered = true
      this.unconnected.delete(abandon)
      callIn(request ?? frameHere(), () => { callback(error) })
      gone(request)
    }
    const abandon = (): void => { answer() }
    if (this.handle === null) this.unconnected.add(abandon)
    promise.then(async () => { if (!answered) await this.writer?.close() }, () => {})
      .then(() => { answer() }, (error: unknown) => { answer(toNodeError(error, { syscall: 'shutdown' })) })
  }

  // A callback given to write() or end() runs in its caller's context, not in that of the write it waited behind.
  override write (chunk: unknown, callback?: (error?: Error | null) => void): boolean
  override write (chunk: unknown, encoding?: BufferEncoding, callback?: (error?: Error | null) => void): boolean
  override write (chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
    // Node's `writeAfterFIN`: once the peer has ended a socket that keeps no half open, and its own side ended with it.
    const state = (this as unknown as { _readableState?: { endEmitted?: boolean } })._readableState
    if (state?.endEmitted === true && !this.allowHalfOpen && this.writableEnded) {
      const error = codedError(Error, 'EPIPE', 'This socket has been ended by the other party')
      const done = typeof encoding === 'function' ? encoding : callback
      if (typeof done === 'function') process.nextTick(inThisFrame(done) as (error: Error) => void, error)
      this.destroy(error)
      return false
    }
    // Node's net says what it takes in its own words; the stream under a page names fewer types.
    if (chunk !== null && typeof chunk !== 'string' && !ArrayBuffer.isView(chunk)) {
      throw invalidArgType('chunk', 'of type string or an instance of Buffer, TypedArray, or DataView', chunk)
    }
    return Reflect.apply(Duplex.prototype.write, this, [chunk, inThisFrame(encoding), inThisFrame(callback)]) as boolean
  }

  override end (callback?: () => void): this
  override end (chunk: unknown, callback?: () => void): this
  override end (chunk: unknown, encoding: BufferEncoding, callback?: () => void): this
  override end (chunk?: unknown, encoding?: unknown, callback?: unknown): this {
    return Reflect.apply(Duplex.prototype.end, this, [inThisFrame(chunk), inThisFrame(encoding), inThisFrame(callback)]) as this
  }

  /** Idempotent, as Node's is: a destroyed socket destroyed again, with an error or not, does nothing. */
  override destroy (error?: Error): this {
    if (this.destroyed) return this
    this.destroyedIn = frameHere()
    return super.destroy(error)
  }

  override _destroy (error: Error | null, callback: (error?: Error | null) => void): void {
    this.clearIdleTimer()
    this.observed?.closed(error, this.bytesRead, this.bytesWritten)
    this.observed = undefined
    this.hadError = error !== null
    this.connecting = false
    this.dialAbort?.abort()
    this.dialAbort = undefined
    const handle = this.handle
    if (handle === null) {
      // Before 'close', where a socket is often connected again: nothing of this connection is left to answer then.
      for (const abandon of [...this.unconnected]) abandon()
      callback(error)
      return
    }
    // resetAndDestroy() puts an RST on the wire; destroy(), with an error or without, is socket.close() (FIN), as
    // Node's is. handle-contracts.md's TcpSocket close table.
    const writer = this.writer
    // An abort waits for the write in flight, which a peer that stopped reading never lets finish: the close does not
    // wait for one known to be in flight, and for any other only a moment.
    const abort = (): Promise<void> | undefined => {
      const reset = writer?.abort(error ?? socketClosedError())
      reset?.catch(() => {})
      return reset
    }
    const close = async (): Promise<void> => { await handle.close() }
    const accepted = this.resetOnDestroy ? undefined : this.sendAccepted()
    let teardown: Promise<unknown>
    if (this.resetOnDestroy && typeof handle.reset === 'function') {
      // The handle's own reset drops a write under way, so nothing is waited for before the close that frees it.
      teardown = handle.reset().catch(() => {}).then(close)
    } else if (accepted !== undefined) {
      // What was written goes out before the close, as the kernel's buffer does; a peer that takes none of it is not waited for.
      teardown = Promise.race([accepted, new Promise<void>((resolve) => { setTimeout(resolve, ACCEPTED_WAIT_MS) })])
        .catch(() => {}).then(close)
    } else {
      const reset = this.resetOnDestroy ? abort() : undefined
      if (reset !== undefined && this.writing === 0) {
        // The reset leaves on the socket's own port and a close by another way, which can overtake it and end the
        // connection with a FIN: the close, which only frees what is left, comes later.
        teardown = Promise.race([reset, new Promise<void>((resolve) => { setTimeout(resolve, 100) })])
        setTimeout(() => { close().catch(() => {}) }, RESET_CLOSE_MS)
      } else {
        teardown = close()
      }
    }
    teardown.catch(() => {})
      .then(() => { fromEventLoop(() => { callback(error) }) })
  }

  /**
   * Node's write() hands the kernel what it takes in the call, so what was written before destroy() still arrives. A
   * write waiting in the stream behind one the handle has not answered is given to the handle here, and its callback
   * hears success, as there. Corked writes never left the program. `undefined` when nothing is on its way.
   */
  private sendAccepted (): Promise<void> | undefined {
    const writer = this.writer
    if (writer === null || (this.writing === 0 && this.writableLength === 0)) return undefined
    let last = this.writing > 0 ? this.lastWrite : undefined
    for (const entry of this.writableCorked > 0 ? [] : bufferedWrites(this).slice(this.heldBack)) {
      const callback = entry.callback
      entry.callback = () => { callback(null) }
      last = writer.write(toBytes(entry.chunk))
      last.catch(() => {})
    }
    return last
  }

  /** readable-stream emits 'close' bare; Node's net.Socket listeners receive `hadError`. */
  override emit (event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'close' && args.length === 0) {
      const told = inFrame(this.closedIn, () => super.emit('close', this.hadError))
      this.endWraps()
      return told
    }
    return super.emit(event, ...args)
  }

  /** Node's idle timeout: 'timeout' fires after `msecs` with no read or write, once per idle period, and never destroys. 0 disables it. */
  setTimeout (msecs: number, callback?: () => void): this {
    if (typeof msecs !== 'number') throw invalidArgType('msecs', 'of type number', msecs)
    if (callback !== undefined && typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
    if (!Number.isFinite(msecs) || msecs < 0) {
      throw codedError(RangeError, 'ERR_OUT_OF_RANGE',
        `The value of "msecs" is out of range. It must be a non-negative finite number. Received ${String(msecs)}`)
    }
    this.timeout = msecs
    this.timeoutIn = frameHere()
    if (msecs === 0) {
      this.clearIdleTimer()
      if (callback !== undefined) this.removeListener('timeout', callback)
      return this
    }
    if (callback !== undefined) this.once('timeout', callback)
    this.refreshIdleTimer()
    return this
  }

  private refreshIdleTimer (): void {
    this.clearIdleTimer()
    const msecs = this.timeout
    if (msecs === undefined || msecs === 0 || this.destroyed) return
    this.idleTimer = globalThis.setTimeout(() => {
      this.idleTimer = undefined
      fromEventLoop(() => { this.emit('timeout') }, this.timeoutIn)
    }, msecs)
    // As Node's, the idle timer holds nothing: the socket does.
    ;(this.idleTimer as { unref?: () => void }).unref?.()
  }

  private clearIdleTimer (): void {
    if (this.idleTimer !== undefined) globalThis.clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  /** Synchronous and chainable, as in Node; applied to the handle once connected. */
  setNoDelay (noDelay = true): this {
    if (this.handle === null) this.pendingNoDelay = noDelay
    else this.handle.setNoDelay(noDelay).catch(() => {})
    return this
  }

  setKeepAlive (enable = false, initialDelay = 0): this {
    if (this.handle === null) this.pendingKeepAlive = { enable, initialDelay }
    else this.handle.setKeepAlive(enable, initialDelay).catch(() => {})
    return this
  }

  /** Whether the socket keeps a forked child or a thread running (handle-ref.ts), asked before or after it connects. */
  ref (): this { return this.holds(true) }
  unref (): this { return this.holds(false) }

  private holds (held: boolean): this {
    this.refed = held
    if (this.handle !== null) holdHandle(this.handle, held)
    else this.holdPending?.(held)
    return this
  }

  /** Node's: ends the socket and destroys it once everything written is sent. */
  destroySoon (): void {
    if (this.writable) this.end()
    if (this.writableFinished) this.destroy()
    else this.once('finish', () => { this.destroy() })
  }

  /** Node's: the characters waiting to be written, while the socket has a handle. */
  get bufferSize (): number | undefined { return (this.handle === null && !this.connecting) || this.destroyed ? undefined : this.writableLength }

  /** Sends an RST instead of a FIN, once connected. */
  resetAndDestroy (): this {
    if (this.isLocal) throw codedError(TypeError, 'ERR_INVALID_HANDLE_TYPE', 'This handle type cannot be sent')
    if (this.handle !== null) {
      this.resetOnDestroy = true
      this.destroy()
    } else if (this.connecting) {
      this.once('connect', () => { this.resetOnDestroy = true; this.destroy() })
    } else {
      this.destroy(socketClosedError())
    }
    return this
  }

  /** The local end, as Node reports it: `{}` until connected. */
  address (): { address: string, family: string, port: number } | Record<string, never> {
    if (this.handle === null || this.localAddress === undefined || this.localPort === undefined) return {}
    return { address: this.localAddress, family: familyOf(this.localAddress) ?? 'IPv4', port: this.localPort }
  }

  get remoteFamily (): 'IPv4' | 'IPv6' | undefined { return familyOf(this.remoteAddress) }
  get localFamily (): 'IPv4' | 'IPv6' | undefined { return familyOf(this.localAddress) }
  /** As Node's: what was sent and what still waits. */
  get bytesWritten (): number { return this.written + this.writableLength }
  get pending (): boolean { return this.handle === null || this.connecting || this.destroyed }

  get readyState (): 'opening' | 'open' | 'readOnly' | 'writeOnly' | 'closed' {
    if (this.connecting) return 'opening'
    // Read from the stream state, which says whether each side has ended.
    const state = this as unknown as { _readableState?: { endEmitted?: boolean }, _writableState?: { ended?: boolean } }
    const readable = !this.destroyed && this.readable && state._readableState?.endEmitted !== true
    const writable = !this.destroyed && this.writable && state._writableState?.ended !== true
    if (readable && writable) return 'open'
    if (readable) return 'readOnly'
    if (writable) return 'writeOnly'
    return 'closed'
  }
}
export const Socket = callable(NetSocket, 'Socket', 1)
export type Socket = NetSocket

/** The options net.connect()/createConnection() read before handing the rest to socket.connect(). */
export function socketOptionsFrom (options: ConnectTarget, dial: NetDialFn): SocketOptions {
  const picked: SocketOptions = { [kDial]: dial }
  if (typeof options.allowHalfOpen === 'boolean') picked.allowHalfOpen = options.allowHalfOpen
  if (options.signal !== undefined) picked.signal = options.signal as AbortSignal
  if (options.noDelay === true) picked.noDelay = true
  if (options.keepAlive === true) picked.keepAlive = true
  if (typeof options.keepAliveInitialDelay === 'number') picked.keepAliveInitialDelay = options.keepAliveInitialDelay
  if (options.onread !== undefined) picked.onread = options.onread
  return Object.assign(picked, marksOf(options))
}

/** net.connect()/net.createConnection(): construct a Socket and connect it in one call, with Node's overloads, its `timeout` option and its `blockList`. */
export function createConnectFactory (dial: NetDialFn): (...args: readonly unknown[]) => Socket {
  const made = function connect (...args: readonly unknown[]): Socket {
    const { options, callback } = normalizeConnectArgs(args)
    // Not part of `socketOptionsFrom`: a TLS socket is built from the same options and takes no list, as in Node.
    const socket = new Socket({ ...socketOptionsFrom(options, dial), blockList: options.blockList })
    if (typeof options.timeout === 'number') socket.setTimeout(options.timeout)
    return socket.connect(options, callback)
  }
  return Object.defineProperty(made, 'name', { value: 'connect' })
}

registerHandleClass('net.Socket', Socket)
