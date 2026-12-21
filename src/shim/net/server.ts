// net.Server over orivon.net.listen's TcpServer (handles.ts) -- A114/d-0028's
// Node shape. Node's Server is an EventEmitter; TcpServer.connections is a
// WHATWG stream deliberately run at highWaterMark: 0 (handle-contracts.md's
// "TcpServer" section), so ONE stream read is what authorises the broker to
// accept ONE pending connection -- see `pump` for how that stays true once
// an EventEmitter is layered on top.
//
// HOST IS NOT A PARAMETER orivon.net.listen HAS, only a scope: loopback or
// every interface (../bind-scope.ts). A loopback host or one meaning "every
// interface" is honoured; any other refuses by name -- README.md's Design
// notes say why.
//
// A listen on a port this realm is still letting go of waits for the broker to
// let it go (../port-releases.ts), so listen, close, listen in one turn ends
// with the last listen bound, as in Node.

import { EventEmitter } from 'events'
import type { TcpServer, TcpSocket } from '../../contracts/handles.js'
import { Socket, type SocketOptions } from './socket.js'
import { codedError, toNodeError } from '../node-errors.js'
import { isPipeName, validatePort } from './args.js'
import { refusedOpen } from './refused.js'
import { refuseShim } from '../errors.js'
import { openAtScope, scopeForHost } from '../bind-scope.js'
import { portReleased, releasingPort } from '../port-releases.js'
import type { BindScope } from '../../contracts/index.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { isIP } from './isip.js'
import { blockListOption, isBlocked, type AddressScreen } from './block-list-option.js'
import { clusterListen } from './cluster-hook.js'

export type NetListenFn = (opts: { port: number, scope: BindScope }) => Promise<TcpServer>

/**
 * How a SECURE listener turns an accepted handle into the socket 'connection'
 * delivers (tls.ts supplies it: a `TLSSocket` carrying the handshake). Its
 * presence marks the listener as secure, and each accepted socket is then
 * announced as 'secureConnection' as well, right after 'connection': the
 * broker finished the handshake before the connection reached the app.
 */
export const kSecureAccept: unique symbol = Symbol('orivon-node-shim.secure-accept')

export type SecureAcceptFn = (handle: TcpSocket, options: SocketOptions) => Socket

/** `blockList` is the server's own: the sockets it accepts take none (`SocketOptions.blockList`), as in Node. */
export interface ServerOptions extends SocketOptions {
  [kSecureAccept]?: SecureAcceptFn
}

interface ParsedListen {
  readonly port: number
  readonly host: string | undefined
  readonly path: string | undefined
  /** `exclusive: true`: a cluster worker listens for itself and shares nothing with the primary. */
  readonly exclusive: boolean
  readonly callback: (() => void) | undefined
}

/** `.listen([port][, host][, backlog][, cb])`, `.listen(options[, cb])`, `.listen(path[, cb])` -- Node's overloads. A backlog is an OS accept-queue hint, accepted and ignored. */
function parseListenArgs (args: readonly unknown[]): ParsedListen {
  const last = args[args.length - 1]
  const callback = typeof last === 'function' ? last as () => void : undefined
  const positional = callback !== undefined ? args.slice(0, -1) : args
  const [first, second] = positional
  if (typeof first === 'object' && first !== null) {
    const opts = first as { port?: unknown, host?: unknown, path?: unknown, exclusive?: unknown }
    return {
      port: opts.port === undefined ? 0 : validatePort(opts.port),
      host: typeof opts.host === 'string' ? opts.host : undefined,
      path: typeof opts.path === 'string' ? opts.path : undefined,
      exclusive: opts.exclusive === true,
      callback
    }
  }
  if (isPipeName(first)) return { port: 0, host: undefined, path: first, exclusive: false, callback }
  return {
    port: first === undefined || first === null ? 0 : validatePort(first),
    host: typeof second === 'string' ? second : undefined,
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
function listenError (error: unknown, host: string | undefined, port: number): ReturnType<typeof toNodeError> {
  const refused = refusedOpen(error, 'listen', host, port)
  if (refused !== undefined) return refused
  return toNodeError(error, { syscall: 'listen', address: host ?? '0.0.0.0', port })
}

/** One listen() on its way: waiting for its port, or asked of the broker and not answered. */
interface ListenAttempt {
  readonly port: number
  /** Node looks a named host up before it binds, so a close() before then finds it not running. */
  readonly named: boolean
  /** The handle, or `null` when close() came before the attempt reached the broker. */
  answer: Promise<TcpServer | null>
  abandoned: boolean
}

function refuseHost (host: string): Error {
  return refuseShim('net.Server#listen(host)', 'unimplemented',
    `orivon.net.listen binds loopback or every interface, never one other address, so binding '${host}' ` +
    'cannot be honoured, and binding wider than asked would expose to the network a listener the app meant to ' +
    'keep narrower. Pass \'127.0.0.1\' for this device only, or omit the host or pass \'0.0.0.0\' for every interface.')
}

export class Server extends EventEmitter {
  /** Node's cap on concurrent accepted connections; a connection past it is closed and 'drop' is emitted. */
  maxConnections: number | undefined
  /** The list an accepted connection's remote address is checked against, as Node reads it at every accept: the option, or whatever the app assigns; absent until one is given. */
  declare blockList?: AddressScreen
  private readonly doListen: NetListenFn
  private readonly socketOptions: ServerOptions
  /** The listening handle; `null` from the close() that ends it. */
  private handle: TcpServer | null = null
  /** The listen on its way, until it is answered or closed. */
  private pending: ListenAttempt | null = null
  /** The last release this server started: a close() with nothing to close reports after it. */
  private released: Promise<void> = Promise.resolve()
  private readonly connections = new Set<Socket>()

  constructor (listenFn: NetListenFn, opts: ServerOptions = {}, connectionListener?: (socket: Socket) => void) {
    super()
    this.doListen = listenFn
    const { blockList: _list, ...forAccepted } = opts
    this.socketOptions = forAccepted
    if (connectionListener !== undefined) this.on('connection', connectionListener)
    const blockList = blockListOption(opts)
    if (blockList !== undefined) this.blockList = blockList
  }

  get listening (): boolean { return this.handle !== null }

  /**
   * Asks the broker for the port, once every release of it this realm has
   * under way is answered. After close() this may be called again at once,
   * as in Node: the close goes on, and the new listen waits for it.
   */
  listen (...args: readonly unknown[]): this {
    const { port, host, path, exclusive, callback } = parseListenArgs(args)
    if (path !== undefined) {
      throw refuseShim('net.Server#listen(path)', 'not-applicable',
        `listening on the local IPC endpoint '${path}' is not available: orivon.net.listen opens TCP ports only.`)
    }
    const wanted = scopeForHost(host)
    if (wanted === undefined) throw refuseHost(host as string)
    if (this.handle !== null || this.pending !== null) {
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
    const before = portReleased('tcp', port)
    const attempt: ListenAttempt = { port, named: host !== undefined, answer: Promise.resolve(null), abandoned: false }
    // An async IIFE: getOrivon() throws SYNCHRONOUSLY before the preload has
    // run, and that must arrive as 'error', never a throw out of listen().
    attempt.answer = (async () => {
      if (before !== undefined) await before
      if (attempt.abandoned) return null
      if (shared !== undefined) return await shared({ port, host, server: this })
      return await openAtScope((scope) => this.doListen({ port, scope }), wanted)
    })()
    this.pending = attempt
    attempt.answer.then((handle) => {
      // Closed meanwhile: close() releases what came back.
      if (attempt.abandoned || handle === null) return
      this.pending = null
      this.handle = handle
      fromEventLoop(() => { this.emit('listening') })
      this.pump(handle, handle.connections.getReader())
    }, (error: unknown) => {
      if (attempt.abandoned) return
      this.pending = null
      fromEventLoop(() => { this.emit('error', listenError(error, host, port)) })
    })
    return this
  }

  /**
   * THE PROPERTY THIS FILE EXISTS TO PRESERVE. `TcpServer.connections` is a
   * highWaterMark: 0 stream, so `reader.read()` is itself the unit of accept
   * demand the broker is waiting for -- never called again here until the
   * PREVIOUS call has both resolved and its socket been delivered via
   * 'connection'. At most ONE accept is ever outstanding, and the broker
   * never sees a read() for a connection nothing has asked for yet. One chain
   * runs per handle, started once when it listens; it stops at the read in
   * flight when close() ends that handle, even if the server listens again.
   * A 'connection' listener that throws does not stop it: Node's listener goes
   * on accepting, and the throw is the process's uncaught exception.
   *
   * A handle the browser ends abruptly (`revoked` when the permission behind it
   * was taken back) is Node's failed accept: 'error' with `syscall: 'accept'`,
   * and the server stays listening, with its address, until the app closes it;
   * only then 'close'. A handle the browser ended cleanly has freed its port,
   * so the server closes with it.
   */
  private pump (handle: TcpServer, reader: ReadableStreamDefaultReader<TcpSocket>): void {
    if (this.handle !== handle) return
    reader.read().then(({ done, value }) => {
      if (done) {
        // The broker ended the listener itself, so its port is already free.
        if (this.handle === handle) { this.handle = null; queueFromEventLoop(() => { this.emit('close') }) }
        return
      }
      fromEventLoop(() => { this.accept(value) })
      this.pump(handle, reader)
    }, (error: unknown) => {
      if (this.handle === handle) fromEventLoop(() => { this.emit('error', toNodeError(error, { syscall: 'accept' })) })
    })
  }

  private accept (handle: TcpSocket): void {
    const secure = this.socketOptions[kSecureAccept]
    const socket = secure !== undefined ? secure(handle, this.socketOptions) : Socket.fromAccepted(handle, this.socketOptions)
    if (this.maxConnections !== undefined && this.connections.size >= this.maxConnections) {
      socket.destroy()
      this.emit('drop', { localAddress: handle.localAddress, localPort: handle.localPort, remoteAddress: handle.remoteAddress, remotePort: handle.remotePort })
      return
    }
    // After the cap, as in Node: a peer the list holds is closed with no 'connection' and no 'drop'.
    const version = isIP(handle.remoteAddress)
    if (version !== 0 && isBlocked(this.blockList, handle.remoteAddress, version)) {
      socket.destroy()
      return
    }
    this.connections.add(socket)
    socket.once('close', () => this.connections.delete(socket))
    this.emit('connection', socket)
    if (secure !== undefined) this.emit('secureConnection', socket)
  }

  address (): { address: string, port: number, family: string } | null {
    if (this.handle === null) return null
    return {
      address: this.handle.localAddress,
      port: this.handle.localPort,
      family: this.handle.localAddress.includes(':') ? 'IPv6' : 'IPv4'
    }
  }

  /** The number of accepted connections still open, delivered asynchronously as in Node. */
  getConnections (callback: (error: Error | null, count: number) => void): this {
    const count = this.connections.size
    queueFromEventLoop(() => { callback(null, count) })
    return this
  }

  /** No event-loop handle exists here; both are Node's documented no-op-returning-this. */
  ref (): this { return this }
  unref (): this { return this }

  /**
   * Stops accepting and closes the underlying handle, or the one a listen on
   * its way gets (that listen is never sent if it is still waiting for its
   * port). 'close' is emitted once the broker has let the port go, and a
   * listen on that port in this realm waits until then.
   * Unlike Node, sockets already accepted close with it: they are derived
   * handles, and the broker closes every one still open when the server
   * handle closes (handle-contracts.md's "TcpServer" section).
   */
  close (callback?: (error?: Error) => void): this {
    const { handle, pending } = this
    // Node binds a listen with no host in the listen call, and looks a named host up first: closed before then, it was not running.
    const running = handle !== null || (pending !== null && !pending.named)
    if (callback !== undefined) {
      this.once('close', () => {
        if (running) callback()
        else callback(codedError(Error, 'ERR_SERVER_NOT_RUNNING', 'Server is not running.'))
      })
    }
    this.handle = null
    this.pending = null
    if (handle !== null) {
      this.released = handle.close().catch(() => {})
      releasingPort('tcp', handle.localPort, this.released)
    } else if (pending !== null) {
      pending.abandoned = true
      this.released = pending.answer.then(async (answered) => { await answered?.close() }).catch(() => {})
      releasingPort('tcp', pending.port, this.released)
    }
    void this.released.then(() => { fromEventLoop(() => { this.emit('close') }) })
    return this
  }
}

/** net.createServer([options][, connectionListener]) -- real Node's own overload: the options object is optional. */
export function createServerFactory (listenFn: NetListenFn): (...args: readonly unknown[]) => Server {
  return function createServer (...args: readonly unknown[]): Server {
    const [first, second] = args
    if (typeof first === 'function') return new Server(listenFn, {}, first as (socket: Socket) => void)
    const opts = (first as ServerOptions | undefined) ?? {}
    const listener = typeof second === 'function' ? second as (socket: Socket) => void : undefined
    return new Server(listenFn, opts, listener)
  }
}
