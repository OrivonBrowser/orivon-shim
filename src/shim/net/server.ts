// net.Server over orivon.net.listen's TcpServer (handles.ts) -- A114/d-0028's
// Node shape. Node's Server is an EventEmitter; the accepting, and what a close
// does to the sockets already accepted, are listener.ts's. A listen on a path
// binds inside the app (local/endpoints.ts).
//
// HOST IS NOT A PARAMETER orivon.net.listen HAS: it takes a scope, loopback or
// every interface, and in some browsers one address in it (../bind-scope.ts).
// Any other host refuses by name -- README.md's Design notes say why.
//
// A listen on a port this realm is still letting go of waits for the broker to
// let it go (../port-releases.ts), so listen, close, listen in one turn ends
// with the last listen bound, as in Node.

import { EventEmitter } from 'events'
import type { TcpServer, TcpSocket } from '../../contracts/handles.js'
import { Socket, kMapped, type SocketOptions } from './socket.js'
import { codedError, systemError, toNodeError } from '../node-errors.js'
import { isPipeName, validatePort } from './args.js'
import { Listener, type ListenerOwner } from './listener.js'
import { listenLocal } from './local/endpoints.js'
import { listenSpec } from './server-handle.js'
import { holdHandle } from './handle-ref.js'
import { refusedOpen } from './refused.js'
import { refuseShim } from '../errors.js'
import { invalidArgType, invalidOption } from '../arg-errors.js'
import { bindTarget, familyOption, openBound, type BindTarget } from '../bind-scope.js'
import { portReleased, releasingPort } from '../port-releases.js'
import { inspectValue } from './inspect-value.js'
import type { BindScope, IpFamily } from '../../contracts/index.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { born, gone, inFrame } from './frames.js'
import { isIP } from './isip.js'
import { blockListOption, isBlocked, type AddressScreen } from './block-list-option.js'
import { clusterListen, type SharedListen } from './cluster-hook.js'
import { adoptable } from '../callable-class.js'
import { kAdopt, kRelease, kShare, registerHandleClass } from './passable.js'

export type NetListenFn = (opts: { port: number, scope: BindScope, family?: IpFamily, address?: string }) => Promise<TcpServer>

/**
 * Which listens of two functions may take over each other's kept handle: those that carry one kind here (every plain
 * listen), and otherwise only the same function (a secure listener's own certificate and options).
 */
export const kListenKind: unique symbol = Symbol('orivon-node-shim.listen-kind')

const kinds = new WeakMap<NetListenFn, string>()
let kindCount = 0

function kindOf (listen: NetListenFn): string {
  const named = (listen as { [kListenKind]?: string })[kListenKind]
  if (named !== undefined) return named
  let kind = kinds.get(listen)
  if (kind === undefined) {
    kind = `own-${String(kindCount++)}`
    kinds.set(listen, kind)
  }
  return kind
}

/**
 * How a SECURE listener turns an accepted handle into the socket 'connection'
 * delivers (tls.ts supplies it: a `TLSSocket` carrying the handshake). Its
 * presence marks the listener as secure.
 */
/** The method EventEmitter hands a rejected listener promise to (`events.captureRejectionSymbol`). */
export const kRejection: unique symbol = Symbol.for('nodejs.rejection') as never
export const kSecureAccept: unique symbol = Symbol('orivon-node-shim.secure-accept')

/**
 * `accept` makes the socket 'connection' delivers, and `announce` follows it with the server's
 * 'secureConnection', at once or once the handshake it runs is done.
 */
export interface SecureAcceptFn {
  accept: (handle: TcpSocket, options: SocketOptions) => Socket
  announce: (server: Server, socket: Socket) => void
}

/** `blockList` is the server's own: the sockets it accepts take none (`SocketOptions.blockList`), as in Node. */
export interface ServerOptions extends SocketOptions {
  [kSecureAccept]?: SecureAcceptFn
  /** An accepted socket is paused before 'connection' sees it, so a program can pass it on with nothing read. */
  pauseOnConnect?: boolean
}

/** A server's share with other processes (`child.send(message, server)`). */
export interface ServerShare {
  /** Gives a connection to another process when its turn has come; false leaves it to this server. */
  offer: (handle: TcpSocket, listener: Listener, server: Server) => boolean
  /** True while another process still accepts: `listener` is then theirs alone, and this server closes without it. */
  keep: (listener: Listener) => boolean
}

interface ParsedListen {
  readonly port: number
  readonly host: string | undefined
  readonly path: string | undefined
  /** `exclusive: true`: a cluster worker listens for itself and shares nothing with the primary. */
  readonly exclusive: boolean
  readonly callback: (() => void) | undefined
  readonly fd?: number
  /** `ipv6Only`: a listen with no host, or on `::`, takes IPv6 alone. */
  readonly ipv6Only?: boolean
  /** Aborted, it closes the server. */
  readonly signal?: AbortSignal | undefined
}

function listenSignal (signal: unknown): AbortSignal | undefined {
  if (signal === undefined) return undefined
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) throw invalidOption('signal', 'an instance of AbortSignal', signal)
  return signal as AbortSignal
}

/** `.listen([port][, host][, backlog][, cb])`, `.listen(options[, cb])`, `.listen(path[, cb])` -- Node's overloads. A backlog is an OS accept-queue hint, accepted and ignored. */
function parseListenArgs (args: readonly unknown[]): ParsedListen {
  const last = args[args.length - 1]
  const callback = typeof last === 'function' ? last as () => void : undefined
  const positional = callback !== undefined ? args.slice(0, -1) : args
  const [first, second] = positional
  // Node reads an empty host as none.
  const named = (host: unknown): string | undefined => typeof host === 'string' && host !== '' ? host : undefined
  if (typeof first === 'object' && first !== null) {
    const handle = listenSpec(first)
    if (handle !== undefined) return { ...handle, exclusive: false, callback }
    const opts = first as { port?: unknown, host?: unknown, path?: unknown, fd?: unknown, exclusive?: unknown, signal?: unknown, ipv6Only?: unknown }
    const signal = listenSignal(opts.signal)
    const exclusive = opts.exclusive === true
    const ipv6Only = opts.ipv6Only === true
    // A descriptor the process was handed (socket activation): there is none here, which Node says as EINVAL.
    if (typeof opts.fd === 'number' && opts.fd >= 0) return { port: 0, host: undefined, path: undefined, exclusive, callback, fd: opts.fd, signal }
    // Node takes a port before a path, and refuses options that name neither.
    const port = opts.port === null || (opts.port === undefined && 'port' in opts) ? 0 : opts.port
    if (typeof port === 'number' || typeof port === 'string') return { port: validatePort(port), host: named(opts.host), path: undefined, exclusive, callback, signal, ipv6Only }
    if (typeof opts.path === 'string' && opts.path !== '' && isPipeName(opts.path)) return { port: 0, host: undefined, path: opts.path, exclusive, callback, signal }
    if (port === undefined && !('path' in opts)) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'options' must have the property "port" or "path". Received ${inspectValue(first)}`)
    }
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'options' is invalid. Received ${inspectValue(first)}`)
  }
  if (isPipeName(first)) return { port: 0, host: undefined, path: first, exclusive: false, callback }
  if (typeof first === 'boolean' || typeof first === 'symbol' || typeof first === 'bigint') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'options' is invalid. Received ${inspectValue({ port: first })}`)
  }
  return {
    port: first === undefined || first === null ? 0 : validatePort(first),
    host: named(second),
    path: undefined,
    exclusive: false,
    callback
  }
}

/**
 * What `listen` failed with, as Node words it: a taken port reads `listen EADDRINUSE: address already in use 127.0.0.1:9000`,
 * which a program greps for (`toNodeError` words it), and a listen the browser refused is Node's `EACCES` with what
 * was asked (`refused.ts`).
 */
function listenError (error: unknown, host: string | undefined, port: number, any: string): ReturnType<typeof toNodeError> {
  const refused = refusedOpen(error, 'listen', host, port, any)
  if (refused !== undefined) return refused
  return toNodeError(error, { syscall: 'listen', address: host ?? any, ...(port > 0 ? { port } : {}) })
}

/** One listen() on its way: waiting for its port, or asked of the broker and not answered. */
interface ListenAttempt {
  /** The port asked for; 0 until `address()` chooses one, or for the browser to choose. */
  port: number
  /** Whether the broker has been asked, after which the port is fixed. */
  asked: boolean
  /** What `address()` answers before the broker does: for a listen with no host, as in Node. */
  readonly early: string | undefined
  /** Node looks a named host up before it binds, so a close() before then finds it not running. */
  readonly named: boolean
  /** The listener, or `null` when close() came before the attempt reached the broker. */
  answer: Promise<Listener | null>
  abandoned: boolean
}

/** A port of Linux's ephemeral range, for an `address()` read before a listen on port 0 is asked. */
function choosePort (): number {
  return 32768 + Math.floor(Math.random() * (60999 - 32768))
}

/**
 * What a listen on a host the browser cannot bind fails with: a name, or an address in a browser that opens loopback or
 * every interface alone. Binding wider than asked would expose a listener the app meant to keep narrower, so it is
 * Node's `EADDRNOTAVAIL`, as for an address of no interface here.
 */
function hostError (host: string, port: number): Error {
  return systemError('EADDRNOTAVAIL', 'listen', { address: host, ...(port > 0 ? { port } : {}) })
}

export class Server extends adoptable(EventEmitter) implements ListenerOwner {
  /** Node's cap on concurrent accepted connections; a connection past it is closed and 'drop' is emitted. */
  maxConnections: number | undefined
  /** The list an accepted connection's remote address is checked against, as Node reads it at every accept: the option, or whatever the app assigns; absent until one is given. */
  declare blockList?: AddressScreen
  private readonly doListen: NetListenFn
  private readonly socketOptions: ServerOptions
  /** The listener this server accepts on; `null` from the close() that ends it. */
  private listener: Listener | null = null
  listenedIn: object | undefined
  /** The path a local listen was made on, which `address()` answers as Node's does. */
  private boundPath: string | undefined
  /** The listen on its way, until it is answered or closed. */
  private pending: ListenAttempt | null = null
  /** The last release this server started: a close() with nothing to close reports after it. */
  private released: Promise<unknown> = Promise.resolve()
  /** Set by close(), until the next listen: the last connection to end then emits 'close'. */
  private closing = false
  private refed = true
  declare [kShare]?: ServerShare
  /** Node's: whether an accepted socket keeps its writable side once its peer ended. */
  allowHalfOpen: boolean
  /** Node's: an accepted socket reads nothing until `resume()`. */
  pauseOnConnect: boolean
  private readonly connections = new Set<Socket>()

  constructor (listenFn: NetListenFn, opts: ServerOptions = {}, connectionListener?: (socket: Socket) => void) {
    super()
    this.doListen = listenFn
    const { blockList: _list, ...forAccepted } = opts
    this.socketOptions = forAccepted
    this.allowHalfOpen = opts.allowHalfOpen || false
    this.pauseOnConnect = (opts as { pauseOnConnect?: unknown }).pauseOnConnect === true
    if (connectionListener !== undefined) this.on('connection', connectionListener)
    const blockList = blockListOption(opts)
    if (blockList !== undefined) this.blockList = blockList
  }

  get listening (): boolean { return this.listener !== null }

  /** Node's answer to a listener's rejected promise under `events.captureRejections`: a 'connection' one ends its socket. */
  [kRejection] (error: Error, event: string, ...args: readonly unknown[]): void {
    // 'secureConnection' is a tls.Server's, which Node answers the same way.
    if (event === 'connection' || event === 'secureConnection') (args[0] as Socket).destroy(error)
    else this.emit('error', error)
  }

  /**
   * Asks the broker for the port, once every release of it this realm has
   * under way is answered, or takes over the listener a closed server left
   * open on it. After close() this may be called again at once, as in Node.
   */
  listen (...args: readonly unknown[]): this {
    const { port, host, path, exclusive, callback, fd, signal, ipv6Only = false } = parseListenArgs(args)
    const target = bindTarget(host)
    if (this.listener !== null || this.pending !== null) {
      throw codedError(Error, 'ERR_SERVER_ALREADY_LISTEN', 'Listen method has been called more than once without closing.')
    }
    const shared = exclusive ? undefined : clusterListen()
    // The process through a local: a bundler's define of `globalThis.process.env` would match one optional chain from
    // `globalThis` and drop its `?.` (util-debuglog.ts).
    const current = globalThis.process as { env?: Record<string, string | undefined> } | undefined
    if (shared === undefined && !exclusive && current?.env?.NODE_UNIQUE_ID !== undefined) {
      throw refuseShim('net.Server#listen', 'not-applicable',
        'this process is a cluster worker, and its server shares the primary\'s port only once the cluster module is loaded in it: ' +
        'load the \'cluster\' module in the worker\'s module before it listens, or listen with { exclusive: true } for a port of its own.')
    }
    if (callback !== undefined) this.once('listening', callback)
    // A listen made again takes a handle of its own.
    gone(this.listenedIn)
    this.listenedIn = born(path === undefined ? 'TCPSERVERWRAP' : 'PIPESERVERWRAP', this)
    if (fd !== undefined || (path === undefined && target === undefined)) {
      this.closing = false
      const error = fd !== undefined ? systemError('EINVAL', 'listen', {}) : hostError(host as string, port)
      queueFromEventLoop(() => { this.emit('error', error) })
      return this
    }
    this.closing = false
    // A cluster worker's address is the primary's to say, and Node's worker answers null until it has.
    // A chosen address decides the version itself.
    const family = target?.address === undefined ? familyOption(host, ipv6Only) : {}
    const dual = family.family !== undefined
    const early = host === undefined && path === undefined && shared === undefined
      ? (target?.scope === 'local' ? (dual ? '::1' : '127.0.0.1') : (dual ? '::' : '0.0.0.0'))
      : undefined
    const attempt: ListenAttempt = { port, asked: false, early, named: host !== undefined, answer: Promise.resolve(null), abandoned: false }
    attempt.answer = path !== undefined ? this.openLocal(path, attempt) : this.openPort(port, host, target as BindTarget, family, shared, attempt)
    this.pending = attempt
    if (signal !== undefined) this.closeOnAbort(signal)
    attempt.answer.then((listener) => {
      // Closed meanwhile: close() releases what came back.
      if (attempt.abandoned || listener === null) return
      this.pending = null
      this.listener = listener
      this.boundPath = path
      listener.adopt(this)
      holdHandle(listener.handle, this.refed)
      fromEventLoop(() => { this.emit('listening') })
    }, (error: unknown) => {
      if (attempt.abandoned) return
      this.pending = null
      fromEventLoop(() => { this.emit('error', path === undefined ? listenError(error, host, attempt.port, dual && host === undefined ? '::' : '0.0.0.0') : error) })
    })
    return this
  }

  /** Node's `listen({ signal })`: aborting closes the server, at once when the signal already is. */
  private closeOnAbort (signal: AbortSignal): void {
    if (signal.aborted) { process.nextTick(() => { this.close() }); return }
    const abort = (): void => { this.close() }
    signal.addEventListener('abort', abort, { once: true })
    this.once('close', () => { signal.removeEventListener('abort', abort) })
  }

  private async openLocal (path: string, attempt: ListenAttempt): Promise<Listener | null> {
    const handle = await listenLocal(path)
    const listener = new Listener(handle, `path:${path}`, true)
    if (!attempt.abandoned) return listener
    await listener.leave()
    return null
  }

  // Async, never a bare call: getOrivon() throws SYNCHRONOUSLY before the preload has run, and that must arrive as
  // 'error', never a throw out of listen().
  private async openPort (port: number, host: string | undefined, target: BindTarget, family: { family?: IpFamily }, shared: SharedListen | undefined, attempt: ListenAttempt): Promise<Listener | null> {
    // A kept listener is taken over only by a listen for the same versions.
    const kept = `${kindOf(this.doListen)}:${target.scope}${family.family === undefined ? '' : `+${family.family}`}${target.address === undefined ? '' : `@${target.address}`}`
    const key = `${kept}:${String(port)}`
    const reused = port === 0 || shared !== undefined ? undefined : Listener.takeKept(key)
    if (reused !== undefined) {
      await reused.settled()
      return reused
    }
    const before = portReleased('tcp', port)
    if (before !== undefined) await before
    // Port 0 is asked a microtask later, so an `address()` read right after `listen` can still choose it.
    if (port === 0 && shared === undefined) await undefined
    if (attempt.abandoned) return null
    // A cluster worker's listener is the primary's, and its connections do not end with it: closed at once, never kept.
    if (shared !== undefined) return new Listener(await shared({ port, host, server: this }), `cluster:${key}`, true)
    attempt.asked = true
    const handle = await openBound(async (scope, chosen) => await this.doListen({ port: attempt.port, scope, ...family, ...chosen }), target)
    // Kept under the port it has, which a listen on port 0 learns only here.
    return new Listener(handle, `${kept}:${String(handle.localPort)}`)
  }

  ended (): void {
    // The broker ended the listener itself, so its port is already free.
    this.listener = null
    this.emit('close')
  }

  failed (error: Error): void {
    if (this.listener !== null) this.emit('error', error)
  }

  accept (handle: TcpSocket): void {
    const listener = this.listener
    if (listener !== null && this[kShare]?.offer(handle, listener, this) === true) return
    const secure = this.socketOptions[kSecureAccept]
    // Paused before it is attached, so nothing is read from a socket the program has not resumed, as in Node.
    // On an IPv6 listener an IPv4 peer and this end are reported as Node reports them on a server of both versions.
    const mapped = listener?.handle.localAddress.includes(':') === true
    const options = { ...this.socketOptions, allowHalfOpen: this.allowHalfOpen, pauseOnCreate: this.pauseOnConnect, [kMapped]: mapped }
    const socket = secure !== undefined ? secure.accept(handle, options) : Socket.fromAccepted(handle, options)
    // `null` is no cap, as in Node.
    if (this.connections.size >= (this.maxConnections ?? Infinity)) {
      socket.destroy()
      const { localAddress, localPort, localFamily, remoteAddress, remotePort, remoteFamily } = socket
      this.emit('drop', { localAddress, localPort, localFamily, remoteAddress, remotePort, remoteFamily })
      return
    }
    // After the cap, as in Node: a peer the list holds is closed with no 'connection' and no 'drop'.
    const peer = socket.remoteAddress
    const version = typeof peer === 'string' ? isIP(peer) : 0
    if (version !== 0 && isBlocked(this.blockList, peer as string, version)) {
      socket.destroy()
      return
    }
    // Node names the server on each socket it accepts.
    Object.assign(socket, { server: this, _server: this })
    this.connections.add(socket)
    listener?.track(socket)
    const left = (): void => {
      if (!this.connections.delete(socket)) return
      const released = listener?.untrack(socket)
      if (released !== undefined) this.released = released
      inFrame(socket.destroyedIn, () => { this.emitCloseIfDrained() })
    }
    socket.once('close', left)
    // orivon:locked-global -- a mark on a socket object, which is no page global
    Object.defineProperty(socket, kRelease, { value: left, configurable: true })
    if (this.pauseOnConnect) socket.pause()
    this.emit('connection', socket)
    secure?.announce(this, socket)
  }

  [kAdopt] (handle: TcpServer): void {
    this.closing = false
    this.listener = new Listener(handle, `passed:${handle.id}`, true)
    this.listener.adopt(this)
    holdHandle(handle, this.refed)
  }

  address (): { address: string, port: number, family: string } | null {
    if (this.listener === null) return this.earlyAddress()
    // Node answers the path itself for a local server.
    if (this.boundPath !== undefined) return this.boundPath as never
    const { localAddress, localPort } = this.listener.handle
    return { address: localAddress, port: localPort, family: localAddress.includes(':') ? 'IPv6' : 'IPv4' }
  }

  /** The port given, or one chosen now for port 0: where it turns out taken, the listen's error says so. */
  private earlyAddress (): { address: string, port: number, family: string } | null {
    const pending = this.pending
    if (pending?.early === undefined) return null
    if (pending.port === 0 && !pending.asked) pending.port = choosePort()
    return pending.port === 0 ? null : { address: pending.early, port: pending.port, family: pending.early.includes(':') ? 'IPv6' : 'IPv4' }
  }

  /** The number of accepted connections still open, delivered asynchronously as in Node. */
  getConnections (callback: (error: Error | null, count: number) => void): this {
    const count = this.connections.size
    queueFromEventLoop(() => { callback(null, count) })
    return this
  }

  /** `await using`: closes a server that listens, as Node's does. */
  async [Symbol.asyncDispose] (): Promise<void> {
    if (!this.listening) return
    await new Promise<void>((resolve, reject) => { this.close((error) => { if (error === undefined || error === null) resolve(); else reject(error) }) })
  }

  /** Whether the server keeps a forked child or a thread running (handle-ref.ts), asked before or after it listens. */
  ref (): this { return this.holds(true) }
  unref (): this { return this.holds(false) }

  private holds (held: boolean): this {
    this.refed = held
    if (this.listener !== null) holdHandle(this.listener.handle, held)
    return this
  }

  /**
   * Stops accepting, as Node does: the sockets already accepted stay open, and
   * 'close' is emitted once the last of them has ended and the port is let go.
   * A listen on the port in this realm, made meanwhile, takes over (listener.ts).
   * A listen still on its way is abandoned: what it gets is released.
   */
  close (callback?: (error?: Error) => void): this {
    const { listener, pending } = this
    // Node binds a listen with no host in the listen call, and looks a named host up first: closed before then, it was not running.
    const running = listener !== null || (pending !== null && !pending.named)
    if (typeof callback === 'function') {
      this.once('close', () => {
        if (running) callback()
        else callback(codedError(Error, 'ERR_SERVER_NOT_RUNNING', 'Server is not running.'))
      })
    }
    this.listener = null
    this.pending = null
    this.boundPath = undefined
    this.closing = true
    gone(this.listenedIn)
    if (listener !== null) {
      this.released = this[kShare]?.keep(listener) === true ? Promise.resolve() : listener.leave()
    } else if (pending !== null) {
      pending.abandoned = true
      this.released = pending.answer.then(async (answered) => { await answered?.leave() }).catch(() => {})
      releasingPort('tcp', pending.port, this.released)
    }
    this.emitCloseIfDrained()
    return this
  }

  private emitCloseIfDrained (): void {
    // Checked now and not when it is emitted, as Node does: a server that listens again while a connection is still
    // open emits no 'close' for the one before; one that was drained at close() does, whatever follows.
    if (!this.closing || this.listener !== null || this.pending !== null || this.connections.size > 0) return
    void this.released.then(() => { fromEventLoop(() => { this.emit('close') }) })
  }
}

/** `([options][, connectionListener])`, Node's two arguments of a server. */
export function serverArguments (args: readonly unknown[]): [ServerOptions, ((socket: Socket) => void) | undefined] {
  const [first, second] = args
  if (typeof first === 'function') return [{}, first as (socket: Socket) => void]
  if (first !== undefined && first !== null && typeof first !== 'object') throw invalidArgType('options', 'of type object', first)
  return [(first as ServerOptions | null | undefined) ?? {}, typeof second === 'function' ? second as (socket: Socket) => void : undefined]
}

/** net.createServer([options][, connectionListener]) -- real Node's own overload: the options object is optional. */
export function createServerFactory (listenFn: NetListenFn): (...args: readonly unknown[]) => Server {
  const made = function createServer (...args: readonly unknown[]): Server {
    return new Server(listenFn, ...serverArguments(args))
  }
  // Node's names, whatever a bundler calls them beside another module's.
  return Object.defineProperty(made, 'name', { value: 'createServer' })
}

Object.defineProperty(Server, 'name', { value: 'Server' })
registerHandleClass('net.Server', Server)
