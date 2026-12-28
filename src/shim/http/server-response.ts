// ServerResponse: an OutgoingMessage that speaks the status line, for one
// request. The server builds it with the request it answers; the request
// decides whether a body is allowed (HEAD) and which framing an HTTP/1.0
// client can take.

import { OutgoingMessage, headersSentError, type OutgoingSocket } from './outgoing-message.js'
import { inspectedString, invalidArgType } from '../arg-errors.js'
import { STATUS_CODES } from './status-codes.js'
import { validateHeaderName, validateHeaderValue } from './header-validation.js'
import { CODING_CHUNKED, INVALID_HEADER_CONTENT, LINK_HEADER } from './header-tokens.js'
import { codedError } from '../node-errors.js'
import type { HeaderValue } from './headers.js'
import type { IncomingMessage } from './message.js'
import { callable } from '../callable-class.js'

type HeaderInput = Record<string, HeaderValue | undefined> | readonly HeaderValue[] | readonly (readonly [string, HeaderValue])[]
type WriteCallback = (error?: Error | null) => void


/** The `link` of an early hint, one or a list, as the value of one `Link` header. */
function linkHeader (link: unknown): string {
  const links: unknown[] = Array.isArray(link) ? link : [link]
  for (const one of links) {
    if (typeof one !== 'string' || !LINK_HEADER.test(one)) {
      const received = typeof one === 'string' ? inspectedString(one) : String(one)
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'hints' must be an array or string of format "</styles.css>; rel=preload; as=style". Received ${received}`)
    }
  }
  const value = links.join(', ')
  // The pattern's `<...>` part takes any character; the line this goes out on does not.
  validateHeaderValue('link', value)
  return value
}

class HttpServerResponse extends OutgoingMessage {
  statusCode = 200
  statusMessage: string | undefined = undefined
  readonly req: IncomingMessage
  _sent100 = false
  /** The client waits for `100 Continue`: a final status without it closes the connection, whose next bytes may be the body. */
  _expect_continue = false
  private readonly onSocketClose = (): void => { this._socketClosed() }

  constructor (req: IncomingMessage, options?: { highWaterMark?: number, rejectNonStandardBodyWrites?: boolean }) {
    super(options)
    this.req = req
    this.sendDate = true
    if (req.method === 'HEAD') this._hasBody = false
    // An HTTP/1.0 client is answered in HTTP/1.1 syntax, but only chunked when it says it can take it.
    if (req.httpVersionMajor < 1 || req.httpVersionMinor < 1) {
      this.useChunkedEncodingByDefault = CODING_CHUNKED.test(String(req.headers.te ?? ''))
      this.shouldKeepAlive = false
    }
  }

  override assignSocket (socket: OutgoingSocket): void {
    const held = socket as { _httpMessage?: unknown }
    if (held._httpMessage) throw codedError(Error, 'ERR_HTTP_SOCKET_ASSIGNED', 'ServerResponse has an already assigned socket')
    held._httpMessage = this
    socket.on('close', this.onSocketClose)
    super.assignSocket(socket)
  }

  override detachSocket (): void {
    const socket = this.socket
    if (socket !== null) {
      socket.removeListener('close', this.onSocketClose)
      ;(socket as { _httpMessage?: unknown })._httpMessage = null
    }
    super.detachSocket()
  }

  override _implicitHeader (): void {
    this.writeHead(this.statusCode)
  }

  writeHead (statusCode: number, headers?: HeaderInput): this
  writeHead (statusCode: number, statusMessage?: string, headers?: HeaderInput): this
  writeHead (statusCode: number, reasonOrHeaders?: string | HeaderInput, maybeHeaders?: HeaderInput): this {
    if (this._header !== null) throw headersSentError('write')
    const code = Number(statusCode) | 0
    if (code < 100 || code > 999) {
      throw codedError(RangeError, 'ERR_HTTP_INVALID_STATUS_CODE', `Invalid status code: ${typeof statusCode === 'object' ? JSON.stringify(statusCode) : String(statusCode)}`)
    }
    let headers = maybeHeaders
    if (typeof reasonOrHeaders === 'string') {
      this.statusMessage = reasonOrHeaders
    } else {
      this.statusMessage ||= STATUS_CODES[code] ?? 'unknown'
      headers ??= reasonOrHeaders
    }
    this.statusCode = code
    if (headers !== undefined && headers !== null) this.applyHeaders(headers)
    if (INVALID_HEADER_CONTENT.test(this.statusMessage as string)) throw codedError(TypeError, 'ERR_INVALID_CHAR', 'Invalid character in statusMessage')
    if (code === 204 || code === 304 || (code >= 100 && code <= 199)) this._hasBody = false
    if (this._expect_continue && !this._sent100) this.shouldKeepAlive = false
    this._storeHeader(`HTTP/1.1 ${String(code)} ${this.statusMessage}\r\n`)
    return this
  }

  /** An object sets each header; a flat array of name, value pairs (or an array of pairs) keeps explicit duplicates but replaces what was set before. */
  private applyHeaders (headers: HeaderInput): void {
    if (!Array.isArray(headers)) {
      for (const [name, value] of Object.entries(headers as Record<string, HeaderValue | undefined>)) {
        if (value !== undefined) this.setHeader(name, value)
      }
      return
    }
    const pairs = headers.length > 0 && Array.isArray(headers[0])
      ? headers as readonly (readonly [string, HeaderValue])[]
      : this.pairUp(headers as readonly HeaderValue[])
    for (const [name] of pairs) this.headerBag.remove(name)
    for (const [name, value] of pairs) this.appendHeader(name, value)
  }

  private pairUp (flat: readonly HeaderValue[]): [string, HeaderValue][] {
    if (flat.length % 2 !== 0) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', "The argument 'headers' is invalid. Received an odd number of header entries")
    const pairs: [string, HeaderValue][] = []
    for (let i = 0; i < flat.length; i += 2) {
      validateHeaderName(flat[i])
      validateHeaderValue(String(flat[i]), flat[i + 1])
      pairs.push([String(flat[i]), flat[i + 1] as HeaderValue])
    }
    return pairs
  }

  writeContinue (callback?: WriteCallback): void {
    this._writeRaw('HTTP/1.1 100 Continue\r\n\r\n', callback)
    this._sent100 = true
  }

  writeProcessing (callback?: WriteCallback): void {
    this._writeRaw('HTTP/1.1 102 Processing\r\n\r\n', callback)
  }

  /** Nothing is sent for hints with no link, as in Node. */
  writeEarlyHints (hints: Record<string, HeaderValue>, callback?: WriteCallback): void {
    if (hints === null || typeof hints !== 'object' || Array.isArray(hints)) throw invalidArgType('hints', 'of type object', hints)
    if (hints.link === undefined || hints.link === null) return
    const link = linkHeader(hints.link)
    if (link === '') return
    let lines = `HTTP/1.1 103 Early Hints\r\nLink: ${link}\r\n`
    for (const [name, value] of Object.entries(hints)) {
      if (name === 'link') continue
      validateHeaderName(name)
      validateHeaderValue(name, value)
      for (const one of Array.isArray(value) ? value as string[] : [value]) lines += `${name}: ${String(one)}\r\n`
    }
    this._writeRaw(`${lines}\r\n`, callback)
  }
}
export const ServerResponse = callable(HttpServerResponse, 'ServerResponse', 2)
export type ServerResponse = HttpServerResponse
