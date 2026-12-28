// OutgoingMessage: the header store and the write/end machinery a server
// response stands on -- Node's own base of ServerResponse, with the same
// underscore-named internals (`_header`, `_hasBody`, `_last`, `_implicitHeader`)
// that middleware reaches for. Not a stream.Writable: Node's is a legacy
// `Stream` with write()/end()/'drain'/'finish', and that is the shape kept.
//
// The message goes out over the socket the server hands it. Its head is written
// with the first bytes that follow it (one socket write for a small response),
// chunk framing is added when no length was given, and `write()` answers the
// socket's own backpressure: false once the socket is behind, 'drain' when it
// catches up.

import { Stream, type Duplex } from 'stream'
import { Buffer } from 'buffer'
import { HeaderBag, type HeaderValue } from './headers.js'
import { validateHeaderName, validateHeaderValue } from './header-validation.js'
import { CODING_CHUNKED, CONNECTION_CLOSE, INVALID_LINE_CONTENT } from './header-tokens.js'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { invalidArgValue } from '../net/validators.js'
import { toBytesJoined } from '../stream-bytes.js'
import { frameHere, queueFromEventLoop } from '../uncaught.js'
import { inFrame, inThisFrame } from '../net/frames.js'
import { kHighWaterMark, kUniqueHeaders } from './outgoing-options.js'
import { adoptable, callable } from '../callable-class.js'

export type OutgoingSocket = Duplex & { cork?: () => void, uncork?: () => void, setTimeout?: (msecs: number, callback?: () => void) => unknown }
type WriteCallback = (error?: Error | null) => void

/** A write made before there is a socket, as Node holds it in `outputData`: the head is a latin1 string, which a proxy agent rewrites. */
export interface QueuedWrite { data: string | Uint8Array, callback: WriteCallback | undefined }

/** Below this a head and its body go out as one socket write; above it the body is not copied. */
const COALESCE_LIMIT = 64 * 1024
const LAST_CHUNK = '0\r\n'
const NOOP = (): void => {}

/** The array form of `headers`: flat name and value pairs, or `[name, value]` entries. */
function headerPairs (headers: ReadonlyArray<string | readonly [string, HeaderValue]>): Array<{ name: string, value: HeaderValue }> {
  if (!Array.isArray(headers[0]) && headers.length % 2 !== 0) throw invalidArgValue('headers', headers)
  const pairs: Array<readonly [unknown, unknown]> = Array.isArray(headers[0])
    ? headers as ReadonlyArray<readonly [string, HeaderValue]> as Array<readonly [string, HeaderValue]>
    : Array.from({ length: headers.length / 2 }, (_, i) => [headers[i * 2], headers[i * 2 + 1]] as const)
  return pairs.map(([name, value]) => {
    validateHeaderName(name as string)
    validateHeaderValue(name as string, value as HeaderValue)
    return { name: name as string, value: value as HeaderValue }
  })
}

export function headersSentError (verb: 'set' | 'remove' | 'append' | 'write' | 'render'): Error {
  return codedError(Error, 'ERR_HTTP_HEADERS_SENT', `Cannot ${verb} headers after they are sent to the client`)
}

function headerName (name: unknown): string {
  if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name)
  return name
}

function lengthMismatch (written: number, declared: number): Error {
  return codedError(Error, 'ERR_HTTP_CONTENT_LENGTH_MISMATCH', `Response body's content-length of ${String(written)} byte(s) does not match the content-length of ${String(declared)} byte(s) set in header`)
}

function encodeChunk (chunk: string | Uint8Array, encoding: BufferEncoding | undefined): Uint8Array {
  if (typeof chunk !== 'string') return chunk
  return encoding === undefined || encoding === 'utf8' || (encoding as string) === 'utf-8'
    ? new TextEncoder().encode(chunk)
    : Buffer.from(chunk, encoding)
}

function checkChunk (chunk: unknown): asserts chunk is string | Uint8Array {
  if (chunk === null) throw codedError(TypeError, 'ERR_STREAM_NULL_VALUES', 'May not write null values to stream')
  if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
    const received = typeof chunk === 'object' ? `an instance of ${(chunk as object).constructor?.name ?? 'Object'}` : `type ${typeof chunk} (${String(chunk)})`
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received ${received}`)
  }
}

/** What Node 24's `stream.getDefaultHighWaterMark(false)` answers: the size a message with no socket holds before it asks the writer to wait. */
const DEFAULT_HIGH_WATER_MARK = 65536

interface HeaderState { connection: boolean, contentLength: boolean, transferEncoding: boolean, date: boolean, trailer: boolean }

// The two fields keyed by a symbol, declared apart: a class member that starts with `[` would continue the line before it.
interface HttpOutgoingMessage {
  /** Node's `highWaterMark` option, answered as `writableHighWaterMark` while the message has no socket. */
  [kHighWaterMark]: number;
  /** The names of the headers whose array values go out as one line joined by `; `, as Node's `uniqueHeaders` option says. Unset until a server gives it. */
  [kUniqueHeaders]: ReadonlySet<string> | null | undefined;
}

class HttpOutgoingMessage extends adoptable(Stream) {
  sendDate = false
  shouldKeepAlive = true
  useChunkedEncodingByDefault = true
  chunkedEncoding = false
  finished = false
  strictContentLength = false
  writable = true
  destroyed = false
  socket: OutgoingSocket | null = null
  /** The head as it will be written, set once headers are stored; `headersSent` is whether it exists. */
  _header: string | null = null
  _headerSent = false
  _hasBody = true
  /** The connection closes once this message is written. */
  _last = false
  _closed = false
  /** Milliseconds advertised as `Keep-Alive: timeout=`, when the server keeps the connection. */
  _keepAliveTimeout = 0
  /** What was written before a socket was assigned, flushed by `_flushOutput`. */
  outputData: QueuedWrite[] = []
  outputSize = 0
  protected readonly headerBag = new HeaderBag()
  // Node's own names: `stream.finished` tells an outgoing message by them, and waits for its 'close'.
  _contentLength: number | null = null
  _removedContLen = false
  _removedTE = false
  _removedConnection = false
  /** A `Keep-Alive` header of the app's own: none is added beside it. */
  _defaultKeepAlive = true
  /** The server's `maxRequestsPerSocket`, advertised as `max=`, and whether this message is the last one it allows. */
  _maxRequestsPerSocket = 0
  maxRequestsOnConnectionReached = false
  /** Told what is held for a socket, and what a socket took of it: a server stops reading once too much waits. */
  _onPendingData: (delta: number) => void = NOOP
  private readonly rejectsBody: boolean
  private failure: Error | null | undefined = null
  private corked = 0
  private bodyBytes = 0
  private trailer = ''
  protected pendingWrites = 0
  protected needDrain = false
  protected finishEmitted = false
  private lastChunkQueued = false
  /** The context end() was called in, which 'finish' and the 'close' after it are told in. */
  private endedIn: object | undefined
  protected readonly onSocketDrain = (): void => {
    if (!this.needDrain) return
    this.needDrain = false
    this.emit('drain')
  }

  constructor (options?: { highWaterMark?: number, rejectNonStandardBodyWrites?: boolean }) {
    super()
    this.rejectsBody = options?.rejectNonStandardBodyWrites === true
    this[kHighWaterMark] = options?.highWaterMark ?? DEFAULT_HIGH_WATER_MARK
  }

  get connection (): OutgoingSocket | null { return this.socket }
  set connection (socket: OutgoingSocket | null) { this.socket = socket }
  get errored (): Error | null | undefined { return this.failure }
  get closed (): boolean { return this._closed }
  get writableObjectMode (): boolean { return false }
  get writableCorked (): number { return this.corked }
  get headersSent (): boolean { return this._header !== null }
  get writableEnded (): boolean { return this.finished }
  get writableLength (): number { return this.outputSize + (this.socket?.writableLength ?? 0) }
  get writableHighWaterMark (): number { return this.socket === null ? this[kHighWaterMark] : this.socket.writableHighWaterMark }
  get writableNeedDrain (): boolean { return !this.destroyed && !this.finished && this.needDrain }
  // It stays true through 'close': what went out whole is not undone by the message closing.
  get writableFinished (): boolean { return this.finishEmitted || (this.finished && this.pendingWrites === 0 && !this.destroyed) }

  /** The socket this message goes out on, and what was held for it. */
  assignSocket (socket: OutgoingSocket): void {
    this.socket = socket
    socket.on('drain', this.onSocketDrain)
    for (let n = 0; n < this.corked; n++) socket.cork?.()
    this.emit('socket', socket)
    this._flush()
  }

  /** The socket now belongs to whoever takes it; nothing more is written to it. */
  detachSocket (_socket?: OutgoingSocket): void {
    this.socket?.removeListener('drain', this.onSocketDrain)
    this.socket = null
  }

  /** Writes what was held, once the socket is this message's. */
  _flush (): void {
    if (this.socket === null || !this.socket.writable) return
    const flushed = this._flushOutput()
    if (this.finished) this.checkFinished()
    else if (this.needDrain && flushed) {
      this.needDrain = false
      this.emit('drain')
    }
  }

  _implicitHeader (): void {
    throw codedError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'The _implicitHeader() method is not implemented')
  }

  setHeader (name: string, value: HeaderValue): this {
    if (this._header !== null) throw headersSentError('set')
    validateHeaderName(name)
    validateHeaderValue(name, value)
    this.headerBag.set(name, value)
    return this
  }

  appendHeader (name: string, value: HeaderValue): this {
    if (this._header !== null) throw headersSentError('append')
    validateHeaderName(name)
    validateHeaderValue(name, value)
    this.headerBag.append(name, value)
    return this
  }

  /** Node's `setHeaders` takes a `Headers` or a `Map`. A `Headers` gives each `set-cookie` on its own, so they are set together. */
  setHeaders (headers: Iterable<readonly [string, HeaderValue]>): this {
    if (this._header !== null) throw headersSentError('set')
    const given = headers as { keys?: unknown, get?: unknown } | null | undefined
    if (!given || Array.isArray(given) || typeof given.keys !== 'function' || typeof given.get !== 'function') {
      throw invalidArgType('headers', 'an instance of Headers or Map', headers)
    }
    const cookies: string[] = []
    for (const [name, value] of headers) {
      if (name === 'set-cookie') cookies.push(...(Array.isArray(value) ? value as string[] : [value as string]))
      else this.setHeader(name, value)
    }
    if (cookies.length > 0) this.setHeader('set-cookie', cookies)
    return this
  }

  _renderHeaders (): Record<string, HeaderValue> {
    if (this._header !== null) throw headersSentError('render')
    return Object.fromEntries(this.headerBag.entries().map(({ name, value }) => [name, value]))
  }

  getHeader (name: string): HeaderValue | undefined { return this.headerBag.get(headerName(name)) }
  hasHeader (name: string): boolean { return this.headerBag.has(headerName(name)) }
  getHeaderNames (): string[] { return this.headerBag.names() }
  getRawHeaderNames (): string[] { return this.headerBag.rawNames() }
  getHeaders (): Record<string, HeaderValue> { return this.headerBag.toObject() }

  removeHeader (name: string): void {
    headerName(name)
    if (this._header !== null) throw headersSentError('remove')
    switch (name.toLowerCase()) {
      case 'content-length': this._removedContLen = true; break
      case 'transfer-encoding': this._removedTE = true; break
      // Node's removed connection header: none is added, and the message still says whether it keeps the connection.
      case 'connection': this._removedConnection = true; break
      case 'date': this.sendDate = false; break
    }
    this.headerBag.remove(name)
  }

  /** Takes an object, or `[name, value]` entries. */
  addTrailers (headers: Record<string, HeaderValue> | ReadonlyArray<readonly [string, HeaderValue]>): void {
    let trailer = ''
    for (const [name, value] of Array.isArray(headers) ? headers as ReadonlyArray<readonly [string, HeaderValue]> : Object.entries(headers as Record<string, HeaderValue>)) {
      validateHeaderName(name, 'Trailer name')
      validateHeaderValue(name, value)
      // As Node: an array of several goes out one line each, unless `uniqueHeaders` names it.
      if (Array.isArray(value) && value.length > 1 && this[kUniqueHeaders]?.has(name.toLowerCase()) !== true) for (const one of value as string[]) trailer += `${name}: ${String(one)}\r\n`
      else trailer += `${name}: ${Array.isArray(value) ? (value as string[]).join('; ') : String(value)}\r\n`
    }
    this.trailer = trailer
  }

  /** Builds and stores the head: the header bag, then Date, Connection and the body framing Node adds when the app did not. */
  _storeHeader (firstLine: string, headers?: ReadonlyArray<string | readonly [string, HeaderValue]>): void {
    if (INVALID_LINE_CONTENT.test(firstLine.slice(0, -2))) throw codedError(TypeError, 'ERR_INVALID_CHAR', 'Invalid character in the message line')
    const state: HeaderState = { connection: false, contentLength: false, transferEncoding: false, date: false, trailer: false }
    let head = firstLine
    for (const { name, value } of headers === undefined ? this.headerBag.entries() : headerPairs(headers)) {
      if (Array.isArray(value) && (this[kUniqueHeaders]?.has(name.toLowerCase()) === true || (value.length > 1 && name.toLowerCase() === 'cookie'))) head += `${name}: ${(value as string[]).join('; ')}\r\n`
      else for (const one of Array.isArray(value) ? value as string[] : [value]) head += `${name}: ${String(one)}\r\n`
      this.noteHeader(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value), state)
    }
    if (!state.date && this.sendDate) head += `Date: ${new Date().toUTCString()}\r\n`
    // A 204 or a 304 has no body to frame: Node drops the coding the app asked for, and closes the connection.
    const status = (this as { statusCode?: unknown }).statusCode
    if (this.chunkedEncoding && (status === 204 || status === 304)) {
      this.chunkedEncoding = false
      this.shouldKeepAlive = false
    }
    if (this._removedConnection) this._last = !this.shouldKeepAlive
    else if (!state.connection) head += this.connectionLine(state)
    head += this.framingLine(state)
    if (!this.chunkedEncoding && state.trailer) throw codedError(Error, 'ERR_HTTP_TRAILER_INVALID', 'Trailers are invalid with this transfer encoding')
    this._header = `${head}\r\n`
  }

  private noteHeader (lower: string, value: string, state: HeaderState): void {
    switch (lower) {
      case 'connection':
        state.connection = true
        this._removedConnection = false
        if (CONNECTION_CLOSE.test(value)) this._last = true
        else this.shouldKeepAlive = true
        break
      case 'transfer-encoding':
        state.transferEncoding = true
        this._removedTE = false
        if (CODING_CHUNKED.test(value)) this.chunkedEncoding = true
        break
      case 'content-length':
        state.contentLength = true
        this._removedContLen = false
        this._contentLength = Number(value)
        break
      case 'date': state.date = true; break
      case 'trailer': state.trailer = true; break
      case 'keep-alive': this._defaultKeepAlive = false; break
    }
  }

  private connectionLine (state: HeaderState): string {
    // Node keeps a client's connection when it has an agent, whatever the request's framing.
    if (!(this.shouldKeepAlive && (state.contentLength || this.useChunkedEncodingByDefault || (this as { agent?: unknown }).agent !== undefined && (this as { agent?: unknown }).agent !== null))) {
      this._last = true
      return 'Connection: close\r\n'
    }
    if (this.maxRequestsOnConnectionReached) return 'Connection: close\r\n'
    if (!(this._keepAliveTimeout > 0 && this._defaultKeepAlive)) return 'Connection: keep-alive\r\n'
    const max = Math.trunc(this._maxRequestsPerSocket) > 0 ? `, max=${String(this._maxRequestsPerSocket)}` : ''
    return `Connection: keep-alive\r\nKeep-Alive: timeout=${String(Math.floor(this._keepAliveTimeout / 1000))}${max}\r\n`
  }

  private framingLine (state: HeaderState): string {
    if (state.contentLength || state.transferEncoding) return ''
    if (!this._hasBody) { this.chunkedEncoding = false; return '' }
    if (!this.useChunkedEncodingByDefault) { this._last = true; return '' }
    if (!state.trailer && !this._removedContLen && typeof this._contentLength === 'number') return `Content-Length: ${String(this._contentLength)}\r\n`
    if (!this._removedTE) { this.chunkedEncoding = true; return 'Transfer-Encoding: chunked\r\n' }
    this._last = true
    return ''
  }

  /** Puts the head on the wire now, without waiting for the first byte of the body. */
  flushHeaders (): void {
    if (this._header === null) this._implicitHeader()
    this.sendHead(null, undefined)
  }

  write (chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | WriteCallback, callback?: WriteCallback): boolean {
    const [encoding, done] = typeof encodingOrCallback === 'function' ? [undefined, encodingOrCallback] : [encodingOrCallback, callback]
    // Told in the caller's context: a held write is flushed from whatever brought the socket.
    return this.writeBody(chunk, encoding, inThisFrame(done) ?? NOOP, false)
  }

  end (chunk?: string | Uint8Array | WriteCallback | null, encodingOrCallback?: BufferEncoding | WriteCallback, callback?: WriteCallback): this {
    // As Node: any falsy chunk, `false` and `0` among them, is no body.
    const data = typeof chunk === 'function' ? null : chunk || null
    const done = [chunk, encodingOrCallback, callback].find((argument): argument is WriteCallback => typeof argument === 'function')
    const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined
    if (this.finished) {
      if (data !== null) this.writeBody(data, encoding, done ?? NOOP, true)
      else if (done !== undefined) {
        if (this.outputSize === 0) done(codedError(Error, 'ERR_STREAM_ALREADY_FINISHED', 'Cannot call end after a stream was finished'))
        else this.on('finish', done)
      }
      return this
    }
    if (data !== null) this.writeBody(data, encoding, NOOP, true)
    else if (this._header === null) { this._contentLength = 0; this._implicitHeader() }
    if (done !== undefined) this.once('finish', done)
    if (this.countsBody() && this.bodyBytes !== this._contentLength) throw lengthMismatch(this.bodyBytes, this._contentLength as number)
    this.finished = true
    this.endedIn = frameHere()
    this.sendEnd()
    while (this.corked > 0) this.uncork()
    return this
  }

  private writeBody (chunk: unknown, encoding: BufferEncoding | undefined, callback: WriteCallback, fromEnd: boolean): boolean {
    checkChunk(chunk)
    const failure = this.finished
      ? codedError(Error, 'ERR_STREAM_WRITE_AFTER_END', 'write after end')
      : this.destroyed ? codedError(Error, 'ERR_STREAM_DESTROYED', 'Cannot call write after a stream was destroyed') : null
    if (failure !== null) {
      queueFromEventLoop(() => { callback(failure); if (!this.destroyed) this.emit('error', failure) })
      return false
    }
    const bytes = encodeChunk(chunk, encoding)
    if (this.strictContentLength) {
      const total = this.bodyBytes + bytes.length
      const limit = this._contentLength as number
      if (this.countsBody() && (fromEnd ? total !== limit : total > limit)) throw lengthMismatch(total, limit)
      this.bodyBytes = total
    }
    if (this._header === null) {
      this._contentLength = fromEnd ? bytes.length : null
      this._implicitHeader()
    }
    if (!this._hasBody && this.rejectsBody) throw codedError(Error, 'ERR_HTTP_BODY_NOT_ALLOWED', 'Adding content for this request method or response status is not allowed.')
    if (!this._hasBody) { queueFromEventLoop(() => { callback() }); return true }
    // An empty chunk sends the head, as Node's does.
    if (bytes.length === 0) return this.emptyWriteSendsHead() ? this.sendHead(null, callback) : (queueFromEventLoop(() => { callback() }), true)
    this.frameBody(fromEnd ? bytes.length : null)
    if (!this.chunkedEncoding) return this.sendHead(bytes, callback)
    // The last chunk rides with the body of an end(): one socket write for a whole small response.
    if (fromEnd) { this.lastChunkQueued = true; return this.sendHead(toBytesJoined([this.frameChunk(bytes), this.lastChunk()]), callback) }
    return this.sendHead(this.frameChunk(bytes), callback)
  }

  /** A request's chance to say where a body ends when its head does not; `length` is null while it is not known. */
  protected frameBody (_length: number | null): void {}

  /** False while the head on the wire could no longer frame the body that may follow. */
  protected emptyWriteSendsHead (): boolean { return true }

  /** Node's `strictContentLength`: the body is held to the length the head declares. */
  private countsBody (): boolean {
    return this.strictContentLength && this._contentLength !== null && this._hasBody && !this._removedContLen && !this.chunkedEncoding && !this.hasHeader('transfer-encoding')
  }

  private lastChunk (): Uint8Array {
    // latin1, as the head is.
    return Buffer.from(`${LAST_CHUNK}${this.trailer}\r\n`, 'latin1')
  }

  private frameChunk (bytes: Uint8Array): Uint8Array {
    return toBytesJoined([`${bytes.length.toString(16)}\r\n`, bytes, '\r\n'])
  }

  private sendEnd (): void {
    if (this.chunkedEncoding && this._hasBody && !this.lastChunkQueued) this.sendHead(this.lastChunk(), undefined)
    else this.sendHead(null, undefined)
    queueFromEventLoop(() => { this.checkFinished() })
  }

  /** Writes `body`, preceded by the head when it has not gone out yet. */
  private sendHead (body: Uint8Array | null, callback: WriteCallback | undefined): boolean {
    const parts: Uint8Array[] = []
    if (this.socket === null && !this.destroyed) {
      if (!this._headerSent && this._header !== null) {
        this._headerSent = true
        const below = this.hold(this._header, body === null ? callback : undefined)
        if (body === null) return below
      }
      if (body !== null) return this.hold(body, callback)
    }
    if (!this._headerSent && this._header !== null) {
      this._headerSent = true
      parts.push(Buffer.from(this._header, 'latin1'))
    }
    if (body !== null) parts.push(body)
    if (parts.length === 0) { if (callback !== undefined) queueFromEventLoop(() => { callback() }); return true }
    if (parts.length === 2 && (parts[1] as Uint8Array).length > COALESCE_LIMIT) {
      const [head, rest] = parts as [Uint8Array, Uint8Array]
      this.writeSocket(head, undefined)
      return this.writeSocket(rest, callback)
    }
    return this.writeSocket(parts.length === 1 ? parts[0] as Uint8Array : toBytesJoined(parts), callback)
  }

  /** Node's: the head, when it has not gone out, and `data` behind it. */
  _send (data: string | Uint8Array, encoding?: BufferEncoding | null, callback?: WriteCallback | null): boolean {
    return this.sendHead(data.length === 0 ? null : encodeChunk(data, encoding ?? undefined), callback ?? undefined)
  }

  /** Text straight onto the socket, outside the message: an interim `100 Continue` status line. */
  _writeRaw (text: string, callback?: WriteCallback): boolean {
    return this.writeSocket(Buffer.from(text, 'latin1'), callback)
  }

  private writeSocket (bytes: Uint8Array, callback: WriteCallback | undefined): boolean {
    const socket = this.socket
    if (socket === null && !this.destroyed) return this.hold(bytes, callback)
    if (socket === null || socket.destroyed) {
      if (callback !== undefined) queueFromEventLoop(() => { callback(codedError(Error, 'ERR_STREAM_DESTROYED', 'Cannot call write after a stream was destroyed')) })
      return false
    }
    // The socket has ended: what comes now goes nowhere, and the message closes with it instead of finishing.
    if (socket.writable === false) return this.hold(bytes, callback)
    this.pendingWrites++
    const flushed = socket.write(bytes, (error?: Error | null) => {
      this.pendingWrites--
      callback?.(error)
      this.checkFinished()
    })
    if (!flushed) this.needDrain = true
    return flushed
  }

  private hold (data: string | Uint8Array, callback: WriteCallback | undefined): boolean {
    this.outputData.push({ data, callback })
    this.outputSize += data.length
    this._onPendingData(data.length)
    const below = this.outputSize < this.writableHighWaterMark
    if (!below) this.needDrain = true
    return below
  }

  /** Writes what was held to the socket just assigned; true when the socket took it all without asking to wait. */
  protected _flushOutput (): boolean {
    const held = this.outputData
    const size = this.outputSize
    this.outputData = []
    this.outputSize = 0
    let flushed = true
    for (const { data, callback } of held) flushed = this.writeSocket(typeof data === 'string' ? Buffer.from(data, 'latin1') : data, callback)
    if (size > 0) this._onPendingData(-size)
    return flushed
  }

  /** 'finish' once end() ran and every byte has reached the socket, then the socket is let go and 'close' follows. */
  private checkFinished (): void {
    if (!this.finished || this.finishEmitted || this.pendingWrites > 0 || this.outputData.length > 0 || this.destroyed) return
    this.finishEmitted = true
    inFrame(this.endedIn, () => {
      this.emit('prefinish')
      this.emit('finish')
      this.afterFinish()
    })
  }

  /** A server's response lets its socket go once it is written; a client keeps it for the answer. */
  protected afterFinish (): void {
    this.detachSocket()
    queueFromEventLoop(() => { this._socketClosed() })
  }

  /** The connection is gone, or the response is complete: 'close' once. */
  _socketClosed (): void {
    if (this._closed) return
    this._closed = true
    this.destroyed = true
    this.emit('close')
  }

  destroy (error?: Error): this {
    if (this.destroyed) return this
    this.destroyed = true
    this.failure = error
    if (this.socket !== null) this.socket.destroy(error)
    else this.once('socket', (socket: OutgoingSocket) => { socket.destroy(error) })
    return this
  }

  setTimeout (msecs: number, callback?: () => void): this {
    if (callback) this.on('timeout', callback)
    if (this.socket === null) this.once('socket', (socket: OutgoingSocket) => { socket.setTimeout?.(msecs) })
    else this.socket.setTimeout?.(msecs)
    return this
  }

  cork (): void { this.corked++; this.socket?.cork?.() }
  uncork (): void { this.corked--; this.socket?.uncork?.() }
}
export const OutgoingMessage = callable(HttpOutgoingMessage, 'OutgoingMessage', 1)
export type OutgoingMessage = HttpOutgoingMessage
