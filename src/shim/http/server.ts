// http.Server: net.Server with an HTTP/1.1 request loop on every accepted
// connection (http/server-connection.ts). It is a net.Server, as Node's is, so
// `server instanceof net.Server` holds and listen()/address()/getConnections()
// are the shim's own.
//
// close() waits for the connections that are still answering a request, as
// Node's does, by holding back the net.Server's close until the last one is
// gone: closing the net.Server at once would take every accepted socket down
// with it (net/server.ts). Idle connections are closed straight away.

import { Server as NetServer, kSecureAccept, type NetListenFn, type SecureAcceptFn } from '../net/server.js'
import { getOrivon } from '../orivon-global.js'
import { releasingPort } from '../port-releases.js'
import { HttpConnection, type HttpServerHost } from './server-connection.js'
import { serveConnection, type ForeignServer } from './foreign-server.js'
import { IncomingMessage } from './message.js'
import { ServerResponse } from './server-response.js'
import { MAX_HEADER_SIZE } from './request-parser.js'
import { kUniqueHeaders, parseUniqueHeadersOption } from './outgoing-options.js'
import { kIncomingMessage, kServerResponse } from './server-symbols.js'
import type { Socket } from '../net/socket.js'

const kAttach: unique symbol = Symbol('orivon-node-shim.attach')

/** How a server listens. Absent, it is orivon.net.listen, looked up when listen() runs, never at construction. */
export const kListen: unique symbol = Symbol('orivon-node-shim.listen')

/** A test seam: the connections a server holds. Not part of Node's `http.Server`. */
export const kConnections: unique symbol = Symbol('orivon-node-shim.connections')

export interface HttpServerOptions {
  IncomingMessage?: typeof IncomingMessage
  ServerResponse?: typeof ServerResponse
  keepAliveTimeout?: number
  headersTimeout?: number
  requestTimeout?: number
  timeout?: number
  connectionsCheckingInterval?: number
  requireHostHeader?: boolean
  maxHeaderSize?: number
  noDelay?: boolean
  keepAlive?: boolean
  keepAliveInitialDelay?: number
  [kListen]?: NetListenFn
  /** Set by https.Server: the listener is a secure one, and an accepted connection is a TLSSocket. */
  [kSecureAccept]?: SecureAcceptFn
  [option: string]: unknown
}

export type RequestListener = (req: IncomingMessage, res: ServerResponse) => void

export class Server extends NetServer implements HttpServerHost {
  timeout: number
  keepAliveTimeout: number
  headersTimeout: number
  requestTimeout: number
  requireHostHeader: boolean
  maxHeaderSize: number
  /** Stored, never read: this server has no periodic sweep to pace, and it applies no header-count or request-count limit. */
  connectionsCheckingInterval: number
  maxHeadersCount: number | null = null
  maxRequestsPerSocket = 0
  readonly requestClasses: { readonly IncomingMessage: typeof IncomingMessage, readonly ServerResponse: typeof ServerResponse }
  /** Node's `uniqueHeaders` option as a set of names, given to every response. */
  readonly [kUniqueHeaders]: ReadonlySet<string> | null

  private readonly active = new Set<HttpConnection>()
  private closeRequested = false
  private closeIssued = false

  constructor (listener?: RequestListener)
  constructor (options: HttpServerOptions, listener?: RequestListener)
  constructor (optionsOrListener?: HttpServerOptions | RequestListener, maybeListener?: RequestListener) {
    const options: HttpServerOptions = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    super(options[kListen] ?? ((opts) => getOrivon().net.listen(opts)), {
      allowHalfOpen: true,
      noDelay: options.noDelay ?? true,
      ...(options.keepAlive === true ? { keepAlive: true } : {}),
      ...(typeof options.keepAliveInitialDelay === 'number' ? { keepAliveInitialDelay: options.keepAliveInitialDelay } : {}),
      ...(options[kSecureAccept] === undefined ? {} : { [kSecureAccept]: options[kSecureAccept] })
    })
    this.timeout = options.timeout ?? 0
    this.keepAliveTimeout = options.keepAliveTimeout ?? 5000
    this.headersTimeout = options.headersTimeout ?? 60000
    this.requestTimeout = options.requestTimeout ?? 300000
    this.connectionsCheckingInterval = options.connectionsCheckingInterval ?? 30000
    this.requireHostHeader = options.requireHostHeader ?? true
    this.maxHeaderSize = options.maxHeaderSize ?? MAX_HEADER_SIZE
    this.requestClasses = { IncomingMessage: options.IncomingMessage ?? IncomingMessage, ServerResponse: options.ServerResponse ?? ServerResponse }
    this[kUniqueHeaders] = parseUniqueHeadersOption(options.uniqueHeaders)
    this.on('connection', _connectionListener)
    if (listener !== undefined) this.on('request', listener)
  }

  get [kConnections] (): ReadonlySet<HttpConnection> { return this.active }

  /** Where Node's server keeps these two classes; here they are `requestClasses`, so a reader or a writer of the key reaches what the server builds from. */
  get [kServerResponse] (): typeof ServerResponse { return this.requestClasses.ServerResponse }
  set [kServerResponse] (value: typeof ServerResponse) { (this.requestClasses as { ServerResponse: typeof ServerResponse }).ServerResponse = value }
  get [kIncomingMessage] (): typeof IncomingMessage { return this.requestClasses.IncomingMessage }
  set [kIncomingMessage] (value: typeof IncomingMessage) { (this.requestClasses as { IncomingMessage: typeof IncomingMessage }).IncomingMessage = value }

  get stopping (): boolean { return this.closeRequested }

  override get listening (): boolean { return super.listening && !this.closeRequested }

  /** Throws, leaving a close that is still draining alone, when the server is already listening. */
  override listen (...args: readonly unknown[]): this {
    const result = super.listen(...args)
    this.closeRequested = false
    this.closeIssued = false
    return result
  }

  override address (): { address: string, port: number, family: string } | null {
    return this.closeRequested ? null : super.address()
  }

  [kAttach] (socket: Socket): void {
    if (this.closeRequested) { socket.destroy(); return }
    this.active.add(new HttpConnection(this, socket))
  }

  connectionClosed (connection: HttpConnection): void {
    this.active.delete(connection)
    this.closeWhenDrained()
  }

  /** Stops listening once the connections still answering a request are done; idle ones close now. */
  override close (callback?: (error?: Error) => void): this {
    if (this.closeRequested && !this.closeIssued) {
      if (callback !== undefined) this.once('close', () => callback())
      return this
    }
    if (!super.listening || this.closeRequested) return super.close(callback)
    // The port is let go once the last request ends; a listen on it in this realm waits for that, where Node's binds at once.
    const port = super.address()?.port ?? 0
    releasingPort('tcp', port, new Promise<void>((resolve) => { this.once('close', () => resolve()) }),
      'A request of that server is still open: Node frees the port at close(), here it is free once the last request ends, ' +
      'and an open event stream or upgraded socket keeps one open. server.closeAllConnections() ends them.')
    this.closeRequested = true
    if (callback !== undefined) this.once('close', () => callback())
    this.closeIdleConnections()
    this.closeWhenDrained()
    return this
  }

  private closeWhenDrained (): void {
    if (!this.closeRequested || this.closeIssued || this.active.size > 0) return
    this.closeIssued = true
    // A listener the broker ended while it drained has closed already.
    if (super.listening) super.close()
  }

  closeIdleConnections (): void {
    for (const connection of [...this.active]) connection.closeIdle()
  }

  closeAllConnections (): void {
    for (const connection of [...this.active]) connection.socket.destroy()
  }

  setTimeout (msecs = 0, callback?: () => void): this {
    this.timeout = msecs
    if (callback !== undefined) this.on('timeout', callback)
    return this
  }
}

/**
 * Node's `_connectionListener`: serves HTTP on `socket` for the server it is called on. A `Server` of this module tracks
 * the connection so `close()` waits for it; any other emitter (a `net.Server`, a mock) is served as it stands.
 */
export function _connectionListener (this: unknown, socket: Socket): void {
  if (this instanceof Server) this[kAttach](socket)
  else serveConnection(this as ForeignServer, socket)
}
Object.defineProperty(_connectionListener, 'name', { value: 'connectionListener' })

export function createServer (optionsOrListener?: HttpServerOptions | RequestListener, listener?: RequestListener): Server {
  return typeof optionsOrListener === 'function' || optionsOrListener === undefined
    ? new Server(optionsOrListener)
    : new Server(optionsOrListener, listener)
}
