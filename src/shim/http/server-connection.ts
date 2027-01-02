// One accepted connection of an http.Server: it feeds the socket's bytes to a
// request parser, builds the IncomingMessage and ServerResponse of each
// request, and sends the responses in the order their requests came.
//
// PIPELINED REQUESTS RUN SIDE BY SIDE, as Node's do: every request is handed to
// the server as soon as its head is read. Only the oldest unanswered response
// has the socket; what the others write is held in their `outputData` until
// their turn. The socket is not read while what is held, or what the socket
// itself has not sent, is over its high-water mark, so a client that asks
// without reading the answers cannot fill the memory. A response that finishes
// before its request body was read discards the rest of the body.
//
// The socket stays in flowing mode for the whole connection, which is how a
// peer's FIN or reset is noticed while a handler is still working.

import type { EventEmitter } from 'events'
import { Buffer } from 'buffer'
import { combineHeaders } from './parser.js'
import { CONNECTION_CLOSE, CONNECTION_KEEP_ALIVE, CONNECTION_UPGRADE } from './header-tokens.js'
import { HttpRequestParser, type ParsedRequestHead } from './request-parser.js'
import { kUniqueHeaders } from './outgoing-options.js'
import type { IncomingMessage } from './message.js'
import type { ServerResponse } from './server-response.js'
import { codedError, connResetError } from '../node-errors.js'
import type { Socket } from '../net/socket.js'
import { frameHere, fromEventLoop, throwUncaught } from '../uncaught.js'
import { born, callIn, gone, inFrame } from '../net/frames.js'

/** What a connection needs from its server: the timeouts, the classes to build, and the events to raise. */
export interface HttpServerHost extends EventEmitter {
  timeout: number
  keepAliveTimeout: number
  headersTimeout: number
  requestTimeout: number
  requireHostHeader: boolean
  maxHeaderSize: number
  readonly maxHeadersCount?: number | null
  joinDuplicateHeaders?: boolean | undefined
  insecureHTTPParser?: boolean | undefined
  readonly requestClasses: { readonly IncomingMessage: typeof IncomingMessage, readonly ServerResponse: typeof ServerResponse }
  readonly [kUniqueHeaders]: ReadonlySet<string> | null
  readonly stopping: boolean
  /** The server `socket.server` names, where the host only stands in for one. */
  readonly server?: unknown
  readonly keepAliveTimeoutBuffer?: number
  readonly maxRequestsPerSocket?: number
  readonly rejectNonStandardBodyWrites?: boolean
  readonly httpAllowHalfOpen?: boolean
  /** Whether a request that asks to upgrade is handed over; absent, an 'upgrade' listener says so. */
  readonly shouldUpgradeCallback?: (request: IncomingMessage) => unknown
  connectionClosed (connection: HttpConnection): void
}

/** One request and its response, from the head of the first to the end of the second. */
interface Exchange { readonly req: IncomingMessage, readonly res: ServerResponse, readonly message: object | undefined }
type HeldSocket = Socket & { _httpMessage?: ServerResponse | null }
type Timer = ReturnType<typeof setTimeout>

/** `server.maxHeadersCount` as Node applies it (1000 lines unless set, 0 for no limit): `rawHeaders` keeps every line, and `headers` leaves out those past it. */
function setHead (req: { joinDuplicateHeaders?: boolean | null, _setRequestHead: (head: ParsedRequestHead, headerLines?: number) => void }, head: ParsedRequestHead, max: number | null | undefined): void {
  const limit = typeof max === 'number' ? max : 1000
  if (limit <= 0 || head.rawHeaders.length <= limit * 2) return req._setRequestHead(head)
  req._setRequestHead({ ...head, headers: combineHeaders(head.rawHeaders.slice(0, limit * 2), req.joinDuplicateHeaders === true).headers }, limit)
}

function keepsConnectionAlive (head: ParsedRequestHead): boolean {
  const connection = String(head.headers.connection ?? '')
  // As llhttp reads it: only 1.1 keeps a connection that does not ask.
  return head.httpVersion !== '1.1' ? CONNECTION_KEEP_ALIVE.test(connection) && !CONNECTION_CLOSE.test(connection) : !CONNECTION_CLOSE.test(connection)
}

function refuseEncoding (): never {
  throw codedError(Error, 'ERR_HTTP_SOCKET_ENCODING', 'Changing the socket encoding is not allowed per RFC7230 Section 3.')
}

function refusalFor (code: string | undefined): string {
  const status = code === 'HPE_HEADER_OVERFLOW'
    ? '431 Request Header Fields Too Large'
    : code === 'HPE_CHUNK_EXTENSIONS_OVERFLOW' ? '413 Payload Too Large' : code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout' : '400 Bad Request'
  return `HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`
}

/** Where the `electron` package says the origin its window's page has on a desktop (`src/shim-electron/page-origin.ts`). */
const PAGE_ORIGIN = Symbol.for('orivon.electron.pageOrigin')

/**
 * A WebSocket an Electron app's own page opens to a server of the app says `Origin: file://` there, which is what the server
 * may look for; from here the browser says the site's. Only an upgrade is told so: a `fetch` of the page is held to the
 * origin it has, and a server that echoes another in its CORS answer would be refused.
 */
function fromOwnPage (head: ParsedRequestHead): ParsedRequestHead {
  const realm = globalThis as { location?: { origin?: string }, [PAGE_ORIGIN]?: () => string | undefined }
  const own = head.headers.origin
  if (own === undefined || own !== realm.location?.origin) return head
  const origin = realm[PAGE_ORIGIN]?.()
  if (origin === undefined) return head
  const rawHeaders = head.rawHeaders.map((value, at) => at % 2 === 1 && head.rawHeaders[at - 1]?.toLowerCase() === 'origin' ? origin : value)
  return { ...head, headers: { ...head.headers, origin }, rawHeaders }
}

export class HttpConnection {
  private parser: HttpRequestParser | null = null
  /** The requests whose responses have not finished, oldest first. */
  private readonly exchanges: Exchange[] = []
  /** The responses waiting for the one before them, oldest first. */
  private readonly waiting: ServerResponse[] = []
  /** Bytes the waiting responses hold. */
  private held = 0
  /** The request whose body is arriving. */
  private reading: Exchange | null = null
  private requests = 0
  /** Not read, whatever a request's reader asks: too much waits to be sent. */
  private stopped = false
  private keepAliveSet = false
  /** What the parser refused the connection for: it says so again for all that arrives after. */
  private failure: (Error & { code?: string }) | null = null
  /** Taken for good: the last response is out, or the server refused what came. */
  private ending = false
  private upgraded = false
  private upgradeRequest: IncomingMessage | null = null
  private gone = false
  private headersTimer: Timer | undefined
  private requestTimer: Timer | undefined
  /** The context the connection was taken in: every request on it is told there, whichever code reaches its turn. */
  private readonly made = frameHere()

  constructor (private readonly host: HttpServerHost, readonly socket: Socket) {
    ;(socket as { server?: unknown }).server = host.server ?? host
    socket.on('data', this.onData)
    socket.on('end', this.onEnd)
    socket.on('error', this.onError)
    socket.on('timeout', this.onTimeout)
    socket.on('close', this.onClose)
    socket.on('drain', this.onDrain)
    // A socket handed to `_connectionListener` may be any duplex stream, with no timers of its own.
    if (host.timeout > 0 && typeof socket.setTimeout === 'function') socket.setTimeout(host.timeout)
    ;(socket as { setEncoding: unknown }).setEncoding = refuseEncoding
    this.startRequestClock()
  }

  /** Not in the middle of a request, and not waiting to send a response. */
  get idle (): boolean {
    return !this.gone && !this.upgraded && this.exchanges.length === 0 && this.parser?.midMessage !== true
  }

  /** Bytes the responses behind the current one hold. Read by tests, through `kConnections`. */
  get heldBytes (): number { return this.held }

  closeIdle (): void { if (this.idle) this.socket.destroy() }

  private readonly onData = (chunk: Uint8Array): void => {
    if (this.gone || this.upgraded || this.ending) return
    if (this.failure !== null) {
      this.clientError(Object.assign(codedError(Error, this.failure.code ?? '', this.failure.message), { ...this.failure, rawPacket: Buffer.from(chunk) }))
      return
    }
    inFrame(this.made, () => { this.parse(chunk) })
  }

  /** Too much waits to be sent: what the waiting responses hold, or what the socket was given. */
  private get behind (): boolean { return this.held > this.socket.writableHighWaterMark }

  private readonly onDrain = (): void => {
    if (!this.stopped || this.behind) return
    this.stopped = false
    this.socket.resume()
  }

  /** A reader wants request bytes: read on, unless too much waits to be sent. */
  private readonly resumeUnlessStopped = (): void => {
    if (!this.stopped) this.socket.resume()
  }

  /** The whole of `chunk`, however many requests it holds: only what is not read yet can be put off. */
  private parse (chunk: Uint8Array): void {
    let rest = chunk
    while (rest.length > 0) {
      // Node's parser stays closed: what arrives later is refused as what came with the request is.
      if (this.parser === null && this.closes && this.refusesAfterClose(rest)) return
      this.parser ??= this.newParser()
      const parser = this.parser
      try {
        parser.write(rest)
      } catch (error) {
        // An app's body listener threw. The parser has read on, so the connection does too.
        throwUncaught(error)
      }
      if (this.gone || this.upgraded || this.failure !== null) return
      if (!parser.finished) {
        if (parser.midMessage) this.startRequestClock()
        return
      }
      rest = parser.takeRest()
      this.parser = null
      if (this.closes && this.refusesAfterClose(rest)) return
      this.settle()
      if (this.ending) return
    }
  }

  /** The request read last asked for the connection to close. */
  private closes = false

  /** Node's parser reads on after a request that closes its connection only to refuse what is there, past blank lines. */
  private refusesAfterClose (bytes: Uint8Array): boolean {
    if (this.host.insecureHTTPParser === true) return false
    if (!bytes.some((byte) => byte !== 13 && byte !== 10)) return false
    this.clientError(codedError(Error, 'HPE_CLOSED_CONNECTION', 'Parse Error: Data after `Connection: close`'))
    return true
  }

  private newParser (): HttpRequestParser {
    return new HttpRequestParser({
      onHead: (head) => this.onHead(head),
      onBody: (chunk) => {
        const req = this.reading?.req
        if (req !== undefined && !req.destroyed && !req._pushBody(chunk)) this.socket.pause()
      },
      onTrailers: (pairs) => this.reading?.req._setTrailers(pairs),
      onComplete: () => {
        const req = this.reading?.req
        this.reading = null
        this.stopTimer('requestTimer')
        req?._pushEnd()
        // A body that ended while its reader was behind left the socket paused, with the next request behind it.
        this.resumeUnlessStopped()
      },
      onError: (error) => this.clientError(error),
      isUpgrade: (head) => this.isUpgrade(head),
      onUpgrade: (head, rest) => this.onUpgrade(head, rest)
    }, { maxHeaderSize: this.host.maxHeaderSize, joinDuplicateHeaders: this.host.joinDuplicateHeaders, insecure: this.host.insecureHTTPParser })
  }

  private requestOf (head: ParsedRequestHead): IncomingMessage {
    const req = new this.host.requestClasses.IncomingMessage(this.socket)
    req.joinDuplicateHeaders = this.host.joinDuplicateHeaders === true
    setHead(req, head, this.host.maxHeadersCount)
    return req
  }

  private isUpgrade (head: ParsedRequestHead): boolean {
    if (head.method === 'CONNECT') return true
    if (head.headers.upgrade === undefined || !CONNECTION_UPGRADE.test(String(head.headers.connection ?? ''))) return false
    if (this.host.shouldUpgradeCallback === undefined) return this.host.listenerCount('upgrade') > 0
    this.upgradeRequest = this.requestOf(fromOwnPage(head))
    return Boolean(this.host.shouldUpgradeCallback(this.upgradeRequest))
  }

  private onHead (head: ParsedRequestHead): void {
    this.stopTimer('headersTimer')
    if (this.keepAliveSet) {
      this.keepAliveSet = false
      this.socket.setTimeout(this.host.timeout)
    }
    const { host, socket } = this
    const req = this.upgradeRequest ?? this.requestOf(head)
    this.upgradeRequest = null
    req._onRead = this.resumeUnlessStopped
    if (!this.stopped && (socket.writableNeedDrain || this.held >= socket.writableHighWaterMark)) {
      this.stopped = true
      socket.pause()
    }
    const res = new host.requestClasses.ServerResponse(req, { highWaterMark: socket.writableHighWaterMark, rejectNonStandardBodyWrites: host.rejectNonStandardBodyWrites === true })
    res[kUniqueHeaders] = host[kUniqueHeaders]
    res.shouldKeepAlive = keepsConnectionAlive(head)
    this.closes = !res.shouldKeepAlive
    res._keepAliveTimeout = host.keepAliveTimeout
    const most = typeof host.maxRequestsPerSocket === 'number' && host.maxRequestsPerSocket > 0 ? host.maxRequestsPerSocket : 0
    res._maxRequestsPerSocket = most
    res._onPendingData = (delta) => { this.held += delta; this.onDrain() }
    const exchange: Exchange = { req, res, message: born('HTTPINCOMINGMESSAGE', { type: 'HTTPINCOMINGMESSAGE', socket }, (socket as { made?: object }).made) }
    this.exchanges.push(exchange)
    this.reading = exchange
    if ((socket as HeldSocket)._httpMessage) this.waiting.push(res)
    else res.assignSocket(socket)
    res.once('finish', () => { this.onResponseFinish(exchange) })

    const raise = (event: string, ...args: unknown[]): void => { this.raise(exchange.message, event, ...args) }
    if (head.httpVersion !== '1.1') { raise('request', req, res); return }
    if (host.requireHostHeader && head.headers.host === undefined) {
      res.writeHead(400, ['Connection', 'close'])
      res.end()
      return
    }
    if (most > 0) res.maxRequestsOnConnectionReached = most <= ++this.requests
    const expect = head.headers.expect
    if (most > 0 && most < this.requests) {
      raise('dropRequest', req, socket)
      res.writeHead(503)
      res.end()
    } else if (expect === undefined) raise('request', req, res)
    else if (/(?:^|\W)100-continue(?:$|\W)/i.test(String(expect))) {
      res._expect_continue = true
      if (host.listenerCount('checkContinue') > 0) { raise('checkContinue', req, res); return }
      res.writeContinue()
      raise('request', req, res)
    } else if (host.listenerCount('checkExpectation') > 0) raise('checkExpectation', req, res)
    else { res.writeHead(417); res.end() }
  }

  /** An app listener that throws is the process's uncaught exception, and leaves this connection parsed as before. */
  private raise (message: object | undefined, event: string, ...args: unknown[]): void {
    callIn(message ?? this.made, () => { this.host.emit(event, ...args) })
  }

  /** The oldest response is out: the next one gets the socket, and a connection with none left closes or waits for a request. */
  private onResponseFinish (exchange: Exchange): void {
    const { req, res } = exchange
    const at = this.exchanges.indexOf(exchange)
    if (at !== -1) this.exchanges.splice(at, 1)
    gone(exchange.message)
    // A small body arrives with its head, and may be read before a first `_read`: its reader keeps it all the same.
    if (!req._consuming && req.readableFlowing !== true && !req.readableDidRead) req._dump()
    res.detachSocket()
    if (res._last) { this.destroySoon(); return }
    const next = this.waiting.shift()
    if (next === undefined) this.settle()
    else if (!this.gone) next.assignSocket(this.socket)
  }

  /** Every request read is answered: close when the server is closing, else wait for the next one as long as Node does. */
  private settle (): void {
    if (this.exchanges.length > 0 || this.reading !== null || this.gone || this.upgraded || this.ending) return
    if (this.host.stopping) { this.destroySoon(); return }
    const { keepAliveTimeout, keepAliveTimeoutBuffer: buffer } = this.host
    if (!(keepAliveTimeout > 0) || typeof this.socket.setTimeout !== 'function') return
    this.socket.setTimeout(keepAliveTimeout + (typeof buffer === 'number' && buffer >= 0 && Number.isFinite(buffer) ? buffer : 1000))
    this.keepAliveSet = true
  }

  private onUpgrade (head: ParsedRequestHead, rest: Uint8Array): void {
    this.upgraded = true
    this.clearTimers()
    const event = head.method === 'CONNECT' ? 'connect' : 'upgrade'
    const socket = this.socket
    for (const [name, listener] of [['data', this.onData], ['end', this.onEnd], ['error', this.onError], ['timeout', this.onTimeout], ['drain', this.onDrain], ['close', this.onClose]] as const) {
      socket.removeListener(name, listener)
    }
    Reflect.deleteProperty(socket, 'setEncoding')
    this.host.connectionClosed(this)
    if (typeof socket.setTimeout === 'function') socket.setTimeout(0)
    // Node hands the socket over unread: nothing is delivered until the app attaches a listener or resumes it.
    const state = (socket as unknown as { _readableState?: { flowing: boolean | null } })._readableState
    if (state !== undefined) state.flowing = null
    const req = this.upgradeRequest ?? this.requestOf(fromOwnPage(head))
    this.upgradeRequest = null
    req.upgrade = true
    req._pushEnd()
    if (this.host.listenerCount(event) === 0) { socket.destroy(); return }
    this.raise(undefined, event, req, socket, Buffer.from(rest))
  }

  /** Node's: the app is told and has the socket; nobody listening, the peer is answered unless a response's head went out, and the socket fails with it. */
  private clientError (error: Error & { code?: string }): void {
    if (this.gone) return
    this.failure = error
    this.clearTimers()
    this.ignoreErrors()
    if (this.host.listenerCount('clientError') > 0) { this.raise(undefined, 'clientError', error, this.socket); return }
    const { socket } = this
    this.ending = true
    if (socket.writable && (socket as HeldSocket)._httpMessage?._headerSent !== true) socket.write(refusalFor(error.code))
    socket.destroy(error)
  }

  /** The socket's own errors past the first are nobody's: they never reach 'clientError', nor the process. */
  private ignoreErrors (): void {
    this.socket.removeListener('error', this.onError)
    if (this.socket.listenerCount('error') === 0) this.socket.on('error', () => {})
  }

  /** The peer's FIN: a request cut off part-way is an error, and the socket ends, which aborts what is not answered. */
  private readonly onEnd = (): void => {
    if (this.gone || this.upgraded) return
    if (this.failure === null && this.parser?.midMessage === true) { this.clientError(codedError(Error, 'HPE_INVALID_EOF_STATE', 'Parse Error')); return }
    const last = this.exchanges.at(-1)?.res
    if (this.host.httpAllowHalfOpen === true && last !== undefined) last._last = true
    else this.socket.end()
  }

  private readonly onError = (error: Error): void => { this.clientError(error) }

  /** Node's order: the request while it is still arriving, the response, then the server; nobody handling it closes the socket. */
  private readonly onTimeout = (): void => {
    const handledByRequest = this.reading?.req.emit('timeout', this.socket) === true
    const handledByResponse = (this.socket as HeldSocket)._httpMessage?.emit('timeout', this.socket) === true
    const handledByServer = this.host.emit('timeout', this.socket)
    if (!handledByRequest && !handledByResponse && !handledByServer) this.socket.destroy()
  }

  private readonly onClose = (): void => {
    this.gone = true
    this.clearTimers()
    for (const { req, message } of this.exchanges.splice(0)) {
      req.destroy(connResetError('aborted'))
      gone(message)
    }
    this.host.connectionClosed(this)
  }

  /** The end of a connection Node closes once its writes are flushed. */
  private destroySoon (): void {
    this.ending = true
    this.clearTimers()
    const socket = this.socket
    socket.end(() => socket.destroy())
  }

  /** Node measures the first request's headers from the connection's start, so a connection that never speaks is answered 408. */
  private startHeadersClock (): void {
    if (this.headersTimer === undefined && this.host.headersTimeout > 0) this.headersTimer = setTimeout(() => this.expire(), this.host.headersTimeout)
  }

  private startRequestClock (): void {
    if (this.reading === null) this.startHeadersClock()
    if (this.requestTimer === undefined && this.host.requestTimeout > 0) this.requestTimer = setTimeout(() => this.expire(), this.host.requestTimeout)
  }

  private expire (): void {
    this.clientError(codedError(Error, 'ERR_HTTP_REQUEST_TIMEOUT', 'Request timeout'))
  }

  private stopTimer (name: 'headersTimer' | 'requestTimer'): void {
    clearTimeout(this[name])
    this[name] = undefined
  }

  private clearTimers (): void {
    this.stopTimer('headersTimer')
    this.stopTimer('requestTimer')
  }
}
