// http.Server: net.Server with an HTTP/1.1 request loop on every accepted
// connection (http/server-connection.ts). It is a net.Server, as Node's is, so
// `server instanceof net.Server` holds and listen()/address()/getConnections()
// are the shim's own.
//
// close() is the net.Server's (net/server.ts): it stops accepting and 'close' comes once the last connection has
// ended. Idle connections are closed straight away, and a request still in flight is answered and then closed.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { Server as NetServer, kSecureAccept, kListenKind, kRejection, type NetListenFn, type SecureAcceptFn } from '../net/server.js'
import { getOrivon } from '../orivon-global.js'
import { retryLimitedListen } from '../limit-retry.js'
import { HttpConnection, type HttpServerHost } from './server-connection.js'
import { serveConnection, type ForeignServer } from './foreign-server.js'
import { IncomingMessage } from './message.js'
import { ServerResponse } from './server-response.js'
import { MAX_HEADER_SIZE } from './request-parser.js'
import { kUniqueHeaders, parseUniqueHeadersOption } from './outgoing-options.js'
import { kIncomingMessage, kServerResponse } from './server-symbols.js'
import { STATUS_CODES } from './status-codes.js'
import type { Socket } from '../net/socket.js'
import { callable } from '../callable-class.js'

const kAttach: unique symbol = Symbol('orivon-node-shim.attach')
const plainListen: NetListenFn = Object.assign(async (opts: Parameters<NetListenFn>[0]) => await retryLimitedListen(async () => await getOrivon().net.listen(opts)), { [kListenKind]: 'tcp' })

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
  keepAliveTimeoutBuffer?: number
  rejectNonStandardBodyWrites?: boolean
  shouldUpgradeCallback?: (request: IncomingMessage) => unknown
  highWaterMark?: number
  requireHostHeader?: boolean
  maxHeaderSize?: number
  joinDuplicateHeaders?: boolean
  insecureHTTPParser?: boolean
  noDelay?: boolean
  keepAlive?: boolean
  keepAliveInitialDelay?: number
  [kListen]?: NetListenFn
  /** Set by https.Server: the listener is a secure one, and an accepted connection is a TLSSocket. */
  [kSecureAccept]?: SecureAcceptFn
  [option: string]: unknown
}

export type RequestListener = (req: IncomingMessage, res: ServerResponse) => void

function wholeNumber (value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < 0) throw outOfRangeError(name, `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value)
  return value
}

class HttpServer extends NetServer implements HttpServerHost {
  timeout: number
  keepAliveTimeout: number
  headersTimeout: number
  requestTimeout: number
  requireHostHeader: boolean
  maxHeaderSize: number
  joinDuplicateHeaders: boolean
  insecureHTTPParser: boolean | undefined
  /** Added to `keepAliveTimeout` before an idle connection is closed, so a client that trusts the advertised time is not cut off. */
  keepAliveTimeoutBuffer: number
  rejectNonStandardBodyWrites: boolean
  shouldUpgradeCallback: (request: IncomingMessage) => unknown
  httpAllowHalfOpen = false
  /** Stored, never read: this server has no periodic sweep to pace. */
  connectionsCheckingInterval: number
  maxHeadersCount: number | null = null
  maxRequestsPerSocket = 0
  readonly requestClasses: { readonly IncomingMessage: typeof IncomingMessage, readonly ServerResponse: typeof ServerResponse }
  /** Node's `uniqueHeaders` option as a set of names, given to every response. */
  readonly [kUniqueHeaders]: ReadonlySet<string> | null

  private readonly active = new Set<HttpConnection>()
  private closeRequested = false

  constructor (listener?: RequestListener)
  constructor (options: HttpServerOptions, listener?: RequestListener)
  constructor (optionsOrListener?: HttpServerOptions | RequestListener, maybeListener?: RequestListener) {
    const options: HttpServerOptions = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    if (typeof options !== 'object' || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    super(options[kListen] ?? plainListen, {
      allowHalfOpen: true,
      noDelay: options.noDelay ?? true,
      ...(options.highWaterMark === undefined ? {} : { highWaterMark: options.highWaterMark }),
      ...(options.keepAlive === true ? { keepAlive: true } : {}),
      ...(typeof options.keepAliveInitialDelay === 'number' ? { keepAliveInitialDelay: options.keepAliveInitialDelay } : {}),
      ...(options[kSecureAccept] === undefined ? {} : { [kSecureAccept]: options[kSecureAccept] })
    })
    this.timeout = options.timeout ?? 0
    this.keepAliveTimeout = wholeNumber(options.keepAliveTimeout, 'keepAliveTimeout') ?? 5000
    this.keepAliveTimeoutBuffer = wholeNumber(options.keepAliveTimeoutBuffer, 'keepAliveTimeoutBuffer') ?? 1000
    this.requestTimeout = wholeNumber(options.requestTimeout, 'requestTimeout') ?? 300000
    this.headersTimeout = wholeNumber(options.headersTimeout, 'headersTimeout') ?? Math.min(60000, this.requestTimeout)
    if (this.requestTimeout > 0 && this.headersTimeout > this.requestTimeout) throw outOfRangeError('headersTimeout', '<= requestTimeout', this.headersTimeout)
    this.connectionsCheckingInterval = wholeNumber(options.connectionsCheckingInterval, 'connectionsCheckingInterval') ?? 30000
    this.rejectNonStandardBodyWrites = options.rejectNonStandardBodyWrites === true
    const { shouldUpgradeCallback } = options
    if (shouldUpgradeCallback !== undefined && typeof shouldUpgradeCallback !== 'function') throw invalidOption('shouldUpgradeCallback', 'of type function', shouldUpgradeCallback)
    this.shouldUpgradeCallback = shouldUpgradeCallback ?? function (this: HttpServer) { return this.listenerCount('upgrade') > 0 }
    this.requireHostHeader = options.requireHostHeader ?? true
    this.maxHeaderSize = options.maxHeaderSize ?? MAX_HEADER_SIZE
    this.joinDuplicateHeaders = options.joinDuplicateHeaders === true
    if (options.insecureHTTPParser !== undefined && typeof options.insecureHTTPParser !== 'boolean') throw invalidOption('insecureHTTPParser', 'of type boolean', options.insecureHTTPParser)
    this.insecureHTTPParser = options.insecureHTTPParser
    this.requestClasses = { IncomingMessage: options.IncomingMessage ?? IncomingMessage, ServerResponse: options.ServerResponse ?? ServerResponse }
    this[kUniqueHeaders] = parseUniqueHeadersOption(options.uniqueHeaders)
    // A secure server serves what 'secureConnection' delivers: the handshake is done by then.
    this.on(options[kSecureAccept] === undefined ? 'connection' : 'secureConnection', _connectionListener)
    if (listener !== undefined) this.on('request', listener)
  }

  get [kConnections] (): ReadonlySet<HttpConnection> { return this.active }

  /** Node's: a 'request' listener that rejects answers 500, or ends a response already on its way. */
  override [kRejection] (error: Error, event: string, ...args: readonly unknown[]): void {
    if (event !== 'request') { super[kRejection](error, event, ...args); return }
    const res = args[1] as ServerResponse
    if (res.headersSent || res.writableEnded) { res.destroy(); return }
    for (const name of res.getHeaderNames()) res.removeHeader(name)
    res.statusCode = 500
    res.end(STATUS_CODES[500])
  }

  /** Where Node's server keeps these two classes; here they are `requestClasses`, so a reader or a writer of the key reaches what the server builds from. */
  get [kServerResponse] (): typeof ServerResponse { return this.requestClasses.ServerResponse }
  set [kServerResponse] (value: typeof ServerResponse) { (this.requestClasses as { ServerResponse: typeof ServerResponse }).ServerResponse = value }
  get [kIncomingMessage] (): typeof IncomingMessage { return this.requestClasses.IncomingMessage }
  set [kIncomingMessage] (value: typeof IncomingMessage) { (this.requestClasses as { IncomingMessage: typeof IncomingMessage }).IncomingMessage = value }

  get stopping (): boolean { return this.closeRequested }

  /** Throws, leaving a close that is still draining alone, when the server is already listening. */
  override listen (...args: readonly unknown[]): this {
    const result = super.listen(...args)
    this.closeRequested = false
    return result
  }

  [kAttach] (socket: Socket): void {
    this.active.add(new HttpConnection(this, socket))
  }

  connectionClosed (connection: HttpConnection): void {
    this.active.delete(connection)
  }

  /** Stops listening; idle connections close now, one answering a request closes after it. */
  override close (callback?: (error?: Error) => void): this {
    this.closeRequested = true
    super.close(callback)
    this.closeIdleConnections()
    return this
  }

  /** Node's: closes, and rejects `ERR_SERVER_NOT_RUNNING` for a server that does not listen. */
  override async [Symbol.asyncDispose] (): Promise<void> {
    await new Promise<void>((resolve, reject) => { this.close((error) => { if (error === undefined || error === null) resolve(); else reject(error) }) })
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
export const Server = callable(HttpServer, 'Server', 2)
export type Server = HttpServer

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
  return typeof optionsOrListener === 'function' ? new Server(optionsOrListener) : new Server(optionsOrListener ?? {}, listener)
}
