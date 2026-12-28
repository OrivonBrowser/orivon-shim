// `http.ClientRequest` and the request()/get() factory shared by http/http.ts and http/https.ts. The constructor follows
// Node 24.11.1's lib/_http_client.js (MIT, Copyright Joyent, Inc. and other Node contributors): the request asks its agent
// for a socket (agent.ts), or `createConnection` without one, and the message goes out through OutgoingMessage, held
// until there is a socket. What happens on the socket is client-socket.ts's.

import { finished } from 'stream'
import { Buffer } from 'buffer'
import { OutgoingMessage, headersSentError } from './outgoing-message.js'
import { IncomingMessage } from './message.js'
import { Agent, globalAgent, type ConnectionOptions, type PooledSocket } from './agent.js'
import { HttpsAgent } from './https-agent.js'
import { asOptions, requestArgs, type RequestOptions } from './options.js'
import { HTTP_TOKEN } from './header-tokens.js'
import { parseUniqueHeadersOption, kUniqueHeaders } from './outgoing-options.js'
import { checkShouldUseProxy, kProxyConfig } from './proxy.js'
import { createConnection as netConnection } from '../net/net.js'
import { kDial, type NetDialFn } from '../net/socket.js'
import { AsyncResource } from '../polyfills/async-resource.js'
import { abortError, codedError, connResetError } from '../node-errors.js'
import { frameHere } from '../uncaught.js'
import { inFrame, inThisFrame } from '../net/frames.js'
import { invalidArgType, invalidOption, invalidProperty, outOfRangeError } from '../arg-errors.js'
import { attachSocket, dumpResponse, nextTick, responseParser, type ClientSocketState } from './client-socket.js'
import type { HTTPParser } from '../llhttp/http-parser.js'
import type { Duplex } from 'stream'
import { callable } from '../callable-class.js'

export type ConnectFn = NetDialFn
export type RequestSocket = Duplex & {
  setTimeout?: (msecs: number, callback?: () => void) => unknown
  setNoDelay?: (noDelay?: boolean) => unknown
  setKeepAlive?: (enable?: boolean, initialDelay?: number) => unknown
  connecting?: boolean
}

/** Node's INVALID_PATH_REGEX: anything outside visible latin1 must be escaped. */
const INVALID_PATH = /[^!-ÿ]/
/** Methods for which Node frames no body unless the caller does. */
const NO_CHUNKING_BY_DEFAULT = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'])
const MAX_TIMEOUT = 2147483647
/** A head that says where the body ends. */
const FRAMED = /\r\n(?:content-length|transfer-encoding):/i

function validateInteger (value: unknown, name: string): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value) || value < 0) throw outOfRangeError(name, '>= 0', value)
}

function validateHost (host: unknown, name: string): string | undefined {
  if (host !== null && host !== undefined && typeof host !== 'string') {
    throw invalidOption(name, 'of type string or one of undefined or null', host)
  }
  return host ?? undefined
}

/** Node's getTimerDuration. */
export function timerDuration (msecs: unknown, name: string): number {
  if (typeof msecs !== 'number') throw invalidArgType(name, 'of type number', msecs)
  if (msecs < 0 || !Number.isFinite(msecs)) throw outOfRangeError(name, 'a non-negative finite number', msecs)
  if (msecs <= MAX_TIMEOUT) return msecs
  ;(globalThis as { process?: { emitWarning?: (warning: string, type: string) => void } }).process?.emitWarning?.(
    `${msecs} does not fit into a 32-bit signed integer.\nTimer duration was truncated to ${MAX_TIMEOUT}.`, 'TimeoutOverflowWarning')
  return MAX_TIMEOUT
}

/**
 * A proxy agent built on `agent-base` answers `protocol` from a getter that reads the call stack for Node's own
 * `https.js`, which a bundle does not have: it would answer 'http:' inside an https request, and connect in clear.
 */
function computesProtocol (agent: object): boolean {
  for (let at: object | null = agent; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const found = Object.getOwnPropertyDescriptor(at, 'protocol')
    if (found !== undefined) return found.get !== undefined
  }
  return false
}

/** An HTTP request through a proxy `proxyEnv` names: the path in absolute form, and the proxy's headers. */
function rewriteForProxiedHttp (request: ClientRequest, options: RequestOptions): void {
  const agent = request.agent
  if (request._header !== null || agent === undefined || agent === null) return
  const config = (agent as Agent)[kProxyConfig]
  if (!config || (options.protocol || (agent as Agent).protocol) !== 'http:' || !checkShouldUseProxy(config, options)) return
  if (config.auth) request.setHeader('proxy-authorization', config.auth)
  request.setHeader('proxy-connection', request.shouldKeepAlive ? 'keep-alive' : 'close')
  // Written after the host as text: a path that begins with `//`, or holds an address, stays a path of that host.
  const host = String(options.host)
  const authority = String(request.getHeader('host') || (host.includes(':') ? `[${host}]` : host))
  const url = new URL(`http://${authority}${request.path.startsWith('/') ? '' : '/'}${request.path}`)
  if (options.port) url.port = String(options.port)
  request.path = url.href
}

/** What `netLog` is told of a request, where one is logging (`src/shim-electron/net-observer.ts` says what is set here). */
export type Observed = undefined | {
  sent: (method: string, url: string, headers: Array<[string, string]>) => void
  answered: (status: number, statusText: string, httpVersion: string, headers: Array<[string, string]>) => void
  body: (bytes: Uint8Array) => void
  done: (error?: unknown) => void
}
const observe = (): Observed => (globalThis as { [key: symbol]: { request?: () => Observed } | undefined })[Symbol.for('orivon.net.observer')]?.request?.()

class HttpClientRequest extends OutgoingMessage {
  readonly observed = observe()
  declare agent: Agent | null | undefined
  declare method: string
  declare path: string
  declare host: string
  declare protocol: string
  declare socketPath: unknown
  declare timeout: number | undefined
  declare res: IncomingMessage | null
  declare aborted: boolean
  declare reusedSocket: boolean
  declare maxHeadersCount: number | null
  declare maxHeaderSize: number | undefined
  declare insecureHTTPParser: boolean | undefined
  declare joinDuplicateHeaders: boolean
  declare upgradeOrConnect: boolean
  declare _ended: boolean
  /** Node's: the listener that forwards a socket's 'timeout', while one is set. */
  declare timeoutCb: (() => void) | null
  /** What client-socket.ts keeps about the socket this request is on. */
  declare _state: ClientSocketState
  /** The context the request was made in, which its 'close' is told in, whoever destroyed it. */
  private readonly made = frameHere()

  constructor (input?: unknown, options?: unknown, callback?: unknown) {
    super()
    const fromUrl = asOptions(input)
    if (fromUrl === null) {
      callback = options
      options = input
    }
    if (typeof options === 'function') {
      callback = options
      options = undefined
    }
    const merged: RequestOptions = { ...fromUrl, ...(options as RequestOptions | undefined) }

    let agent = merged.agent as Agent | false | null | undefined
    const defaultAgent = (merged._defaultAgent as Agent | undefined) ?? globalAgent
    if (agent === false) {
      agent = new (defaultAgent.constructor as new () => Agent)()
    } else if (agent === null || agent === undefined) {
      if (typeof merged.createConnection !== 'function') agent = defaultAgent
    } else if (typeof agent.addRequest !== 'function') {
      throw invalidProperty('options.agent', 'one of Agent-like Object, undefined, or false', agent)
    }
    this.agent = agent as Agent | undefined

    const protocol = (merged.protocol as string | undefined) || defaultAgent.protocol
    const computed = this.agent !== undefined && this.agent !== null && computesProtocol(this.agent)
    const expected = (computed ? protocol : this.agent?.protocol) || defaultAgent.protocol
    if (merged.path && INVALID_PATH.test(String(merged.path))) throw codedError(TypeError, 'ERR_UNESCAPED_CHARACTERS', 'Request path contains unescaped characters')
    if (protocol !== expected) throw codedError(TypeError, 'ERR_INVALID_PROTOCOL', `Protocol "${protocol}" not supported. Expected "${expected}"`)

    const defaultPort = (merged.defaultPort as number | undefined) || (computed ? defaultAgent.defaultPort : this.agent?.defaultPort)
    const rest: RequestOptions = { __proto__: null, ...merged } as unknown as RequestOptions
    delete rest._defaultAgent
    // What `agent-base` reads to choose TLS, where Node's stack tells it.
    if (computed && protocol === 'https:') { rest.protocol = protocol; rest.secureEndpoint = true }
    const port = rest.port = merged.port || defaultPort || 80
    const host = rest.host = validateHost(merged.hostname, 'hostname') || validateHost(merged.host, 'host') || 'localhost'
    const setHost = merged.setHost !== undefined ? Boolean(merged.setHost) : merged.setDefaultHeaders !== false
    this._removedConnection = merged.setDefaultHeaders === false
    if (merged.setDefaultHeaders === false) { this.removeHeader('content-length'); this.removeHeader('transfer-encoding') }
    this.socketPath = merged.socketPath
    if (merged.timeout !== undefined) this.timeout = timerDuration(merged.timeout, 'timeout')
    const signal = merged.signal as AbortSignal | undefined
    if (signal) delete rest.signal

    let method = merged.method as unknown
    if (method !== null && method !== undefined && typeof method !== 'string') throw invalidOption('method', 'of type string', method)
    if (method) {
      if (!HTTP_TOKEN.test(method as string)) throw codedError(TypeError, 'ERR_INVALID_HTTP_TOKEN', `Method must be a valid HTTP token ["${String(method)}"]`)
      method = (method as string).toUpperCase()
    } else {
      method = 'GET'
    }
    this.method = method as string
    const { maxHeaderSize, insecureHTTPParser, joinDuplicateHeaders } = merged
    if (maxHeaderSize !== undefined) validateInteger(maxHeaderSize, 'maxHeaderSize')
    if (insecureHTTPParser !== undefined && typeof insecureHTTPParser !== 'boolean') throw invalidOption('insecureHTTPParser', 'of type boolean', insecureHTTPParser)
    if (joinDuplicateHeaders !== undefined && typeof joinDuplicateHeaders !== 'boolean') throw invalidOption('joinDuplicateHeaders', 'of type boolean', joinDuplicateHeaders)
    this.maxHeaderSize = maxHeaderSize as number | undefined
    this.insecureHTTPParser = insecureHTTPParser
    this.joinDuplicateHeaders = joinDuplicateHeaders === true
    this[kUniqueHeaders] = parseUniqueHeadersOption(merged.uniqueHeaders)

    this.path = (merged.path as string | undefined) || '/'
    this.useChunkedEncodingByDefault = !NO_CHUNKING_BY_DEFAULT.has(this.method)
    this._ended = false
    this.timeoutCb = null
    this.res = null
    this.aborted = false
    this.upgradeOrConnect = false
    this.maxHeadersCount = null
    this.reusedSocket = false
    this.host = host
    this.protocol = protocol
    this._state = { context: new AsyncResource('HTTPCLIENTREQUEST') }
    if (typeof callback === 'function') this.once('response', callback as (res: IncomingMessage) => void)
    if (signal) this.watchSignal(signal)

    if (this.agent) {
      // An agent that keeps nothing and limits nothing can never reuse the connection.
      this.shouldKeepAlive = this.agent.keepAlive || Number.isFinite(this.agent.maxSockets)
      this._last = !this.shouldKeepAlive
    }

    this.writeInitialHeaders(rest, host, port as number, defaultPort, setHost)

    if (this.agent) {
      this.agent.addRequest(this, rest as ConnectionOptions)
      return
    }
    this._last = true
    this.shouldKeepAlive = false
    let connect: RequestOptions = rest
    if (rest.path || rest.socketPath) {
      connect = { ...rest }
      connect.path = rest.socketPath ? rest.socketPath : undefined
    }
    this.connectWithout(connect)
  }

  private writeInitialHeaders (options: RequestOptions, host: string, port: number, defaultPort: number | undefined, setHost: boolean): void {
    const headers = options.headers
    if (Array.isArray(headers)) {
      rewriteForProxiedHttp(this, options)
      this._storeHeader(`${this.method} ${this.path} HTTP/1.1\r\n`, headers as string[])
      if (/\r\nexpect:/i.test(String(this._header))) this.flushHeaders()
      return
    }
    if (headers) for (const [name, value] of Object.entries(headers as Record<string, string>)) this.setHeader(name, value)
    if (host && !this.getHeader('host') && setHost) {
      let hostHeader = host
      // An IPv6 address is written in brackets.
      const colon = hostHeader.indexOf(':')
      if (colon !== -1 && hostHeader.includes(':', colon + 1) && !hostHeader.startsWith('[')) hostHeader = `[${hostHeader}]`
      if (port && +port !== defaultPort) hostHeader += `:${port}`
      this.setHeader('Host', hostHeader)
    }
    if (options.auth && !this.getHeader('authorization')) {
      this.setHeader('Authorization', `Basic ${Buffer.from(options.auth as string).toString('base64')}`)
    }
    rewriteForProxiedHttp(this, options)
    if (this.getHeader('expect')) {
      if (this._header !== null) throw headersSentError('write')
      this._storeHeader(`${this.method} ${this.path} HTTP/1.1\r\n`)
      this.flushHeaders()
    }
  }

  /** No agent: `createConnection`, else `net.createConnection`. */
  private connectWithout (options: RequestOptions): void {
    const create = options.createConnection
    if (typeof create !== 'function') {
      this.onSocket(netConnection(options, undefined) as unknown as RequestSocket)
      return
    }
    let done = false
    const oncreate = (error: Error | null | undefined, socket?: RequestSocket): void => {
      if (done) return
      done = true
      if (error) nextTick(() => { this.emit('error', error) })
      else this.onSocket(socket)
    }
    try {
      const socket = (create as (options: RequestOptions, callback: typeof oncreate) => RequestSocket | undefined)(options, oncreate)
      if (socket) oncreate(null, socket)
    } catch (error) {
      oncreate(error as Error)
    }
  }

  private watchSignal (signal: AbortSignal): void {
    const onAbort = (): void => { this.destroy(abortError(signal.reason)) }
    if (signal.aborted) { onAbort(); return }
    signal.addEventListener('abort', onAbort, { once: true })
    this.once('close', () => { signal.removeEventListener('abort', onAbort) })
  }

  /** The request is a resource of its own (`HTTPCLIENTREQUEST`), gone once it has closed, whoever destroyed it. */
  override emit (event: string | symbol, ...args: unknown[]): boolean {
    if (event !== 'close') return super.emit(event, ...args)
    const told = inFrame(this.made, () => super.emit(event, ...args))
    this._state.context.emitDestroy()
    return told
  }

  override _storeHeader (firstLine: string, headers?: Parameters<OutgoingMessage['_storeHeader']>[1]): void {
    super._storeHeader(firstLine, headers)
    if (this.observed === undefined) return
    const sent = String(this._header).split('\r\n').slice(1).filter((line) => line !== '')
    const pairs = sent.map((line): [string, string] => { const at = line.indexOf(': '); return [line.slice(0, at), line.slice(at + 2)] })
    const host = pairs.find(([name]) => name.toLowerCase() === 'host')?.[1] ?? this.host
    this.observed.sent(this.method, `${this.protocol}//${host}${this.path}`, pairs)
  }

  /**
   * A body its head does not delimit is read by the server as the next request on the connection, so it is framed
   * whatever the method. A CONNECT's bytes are the tunnel's. A head already sent cannot be mended.
   */
  protected override frameBody (length: number | null): void {
    const head = String(this._header)
    if (this.chunkedEncoding || this.method === 'CONNECT' || FRAMED.test(head)) return
    if (this._headerSent) throw codedError(Error, 'ERR_HTTP_BODY_NOT_ALLOWED', 'Adding content for this request method or response status is not allowed.')
    if (length === null) this.chunkedEncoding = true
    else this._contentLength = length
    this._header = `${head.slice(0, -2)}${length === null ? 'Transfer-Encoding: chunked' : `Content-Length: ${String(length)}`}\r\n\r\n`
  }

  protected override emptyWriteSendsHead (): boolean {
    return this.chunkedEncoding || this.method === 'CONNECT' || FRAMED.test(String(this._header))
  }

  override _implicitHeader (): void {
    if (this._header !== null) throw headersSentError('write')
    this._storeHeader(`${this.method} ${this.path} HTTP/1.1\r\n`)
  }

  // As net.Socket: a callback runs in its caller's context, though the message may be held until there is a socket.
  override write (chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
    return Reflect.apply(OutgoingMessage.prototype.write, this, [chunk, inThisFrame(encoding), inThisFrame(callback)]) as boolean
  }

  override end (chunk?: unknown, encoding?: unknown, callback?: unknown): this {
    return Reflect.apply(OutgoingMessage.prototype.end, this, [inThisFrame(chunk), inThisFrame(encoding), inThisFrame(callback)]) as this
  }

  /** The request stays on its socket once written: the answer comes back over it. */
  protected override afterFinish (): void {}

  override get writableFinished (): boolean { return this.finished && this.pendingWrites === 0 && this.outputData.length === 0 }

  /** The socket an agent (or `createConnection`) gives this request, or the error it could not. */
  onSocket (socket?: RequestSocket, error?: Error): void {
    nextTick(() => { this._state.context.runInAsyncScope(() => { this.socketAssigned(socket as PooledSocket | undefined, error) }) })
  }

  private socketAssigned (socket: PooledSocket | undefined, error: Error | undefined): void {
    if (!this.destroyed && !error && socket !== undefined) {
      let parser: HTTPParser | undefined
      try {
        parser = responseParser(this)
      } catch (cause) {
        // A page whose policy refuses WebAssembly: the request fails by the engine's own name for it.
        error = cause as Error
      }
      if (parser !== undefined) {
        attachSocket(this, socket, parser)
        return
      }
    }
    this.destroyed = true
    const settle = (cause: Error | null | undefined): void => {
      const reported = cause ?? (this.aborted ? undefined : connResetError('socket hang up'))
      this.observed?.done(reported)
      if (reported) this.emit('error', reported)
      this._closed = true
      this.emit('close')
    }
    if (socket) {
      if (!error && this.agent && !socket.destroyed) {
        socket.emit('free')
      } else {
        const cause = error ?? this._state.error
        socket.destroy(cause)
        finished(socket, (failed: Error | null | undefined) => {
          settle((failed as { code?: string } | null | undefined)?.code === 'ERR_STREAM_PREMATURE_CLOSE' ? cause : failed ?? cause)
        })
        return
      }
    }
    settle(error ?? this._state.error)
  }

  _drained (): void {
    if (this.needDrain && !this.finished) this.onSocketDrain()
  }

  override destroy (error?: Error): this {
    if (this.destroyed) return this
    this.destroyed = true
    if (this.res) dumpResponse(this.res)
    this._state.error = error
    this.socket?.destroy(error)
    return this
  }

  abort (): void {
    if (this.aborted) return
    this.aborted = true
    nextTick(() => { this.emit('abort') })
    this.destroy()
  }

  /** Arms the socket's idle timer; 'timeout' only notifies, and the caller decides whether to destroy. */
  override setTimeout (msecs: number, callback?: () => void): this {
    if (this._ended) return this
    this._state.listenTimeout?.()
    this._state.wantsTimeout = true
    const duration = timerDuration(msecs, 'msecs')
    if (callback) this.once('timeout', callback)
    const apply = (socket: PooledSocket): void => {
      if (socket.connecting === true) socket.once('connect', () => { socket.setTimeout?.(duration) })
      else socket.setTimeout?.(duration)
    }
    if (this.socket) apply(this.socket as unknown as PooledSocket)
    else this.once('socket', apply)
    return this
  }

  private deferToConnect (method: 'setNoDelay' | 'setKeepAlive', args: unknown[]): void {
    const call = (): void => { Reflect.apply((this.socket as unknown as Record<string, (...rest: unknown[]) => unknown>)[method] as (...rest: unknown[]) => unknown, this.socket, args) }
    const assigned = (): void => {
      if ((this.socket as unknown as PooledSocket).writable) call()
      else this.socket?.once('connect', call)
    }
    if (this.socket) assigned()
    else this.once('socket', assigned)
  }

  setNoDelay (noDelay?: boolean): void { this.deferToConnect('setNoDelay', [noDelay]) }
  setSocketKeepAlive (enable?: boolean, initialDelay?: number): void { this.deferToConnect('setKeepAlive', [enable, initialDelay]) }
  clearTimeout (callback?: () => void): void { this.setTimeout(0, callback) }
}
export const ClientRequest = callable(HttpClientRequest, 'ClientRequest', 3)
export type ClientRequest = HttpClientRequest


export interface HttpModuleOptions {
  readonly defaultPort: number
  readonly protocol?: 'http:' | 'https:'
  /** The agent a request with none uses, read at each request, so assigning `globalAgent` takes effect. */
  readonly defaultAgent?: () => Agent
  /** Dials connections in place of net.createConnection (tls.connect for https): the tests' own sockets. */
  readonly connect?: NetDialFn
}

/** An agent like the global one whose connections `connect` dials. */
function dialAgent (connect: NetDialFn, protocol: 'http:' | 'https:', defaultPort: number): Agent {
  const Base = (protocol === 'https:' ? HttpsAgent : Agent) as unknown as new (options: Record<string, unknown>) => Agent
  class DialAgent extends Base {
    // `agent: false` builds one of these with no options, as Node builds an agent of the default one's class.
    constructor (options?: Record<string, unknown>) {
      super({ defaultPort, ...options })
    }

    override createConnection (options: ConnectionOptions, callback?: (error: Error | null | undefined, socket?: RequestSocket) => void): RequestSocket | null | undefined {
      return super.createConnection({ ...options, [kDial]: connect }, callback)
    }
  }
  return new DialAgent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 })
}

export function createHttpModule (moduleOptions: HttpModuleOptions): {
  request: (input?: unknown, options?: unknown, callback?: unknown) => ClientRequest
  get: (input?: unknown, options?: unknown, callback?: unknown) => ClientRequest
} {
  const protocol = moduleOptions.protocol ?? 'http:'
  let own: Agent | undefined
  const defaultAgent = moduleOptions.defaultAgent ?? ((): Agent => {
    own ??= dialAgent(moduleOptions.connect as NetDialFn, protocol, moduleOptions.defaultPort)
    return own
  })

  function request (input?: unknown, options?: unknown, callback?: unknown): ClientRequest {
    const args = requestArgs(input, options, callback)
    return new ClientRequest({ ...args.options, _defaultAgent: defaultAgent() }, args.callback)
  }

  function get (input?: unknown, options?: unknown, callback?: unknown): ClientRequest {
    const request_ = request(input, options, callback)
    request_.end()
    return request_
  }

  return { request, get }
}
