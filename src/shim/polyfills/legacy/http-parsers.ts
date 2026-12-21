// `parsers`, `freeParser` and the four callbacks of Node's `_http_common`, over `HTTPParser` (../../llhttp/): each parser
// of the pool builds the IncomingMessage of the message it reads and pushes the body into it. Node's own `http` server
// and client use this pool; this package's `http` reads with parsers of its own, so only a caller's parsers are here.

import { HTTPParser } from '../../llhttp/http-parser.js'
import { ALL_METHODS } from '../../llhttp/methods.js'
import { IncomingMessage } from '../../http/message.js'
import { combineHeaders } from '../../http/parser.js'
import { DISCRETE_HEADERS } from '../../http/request-parser.js'
import { kIncomingMessage } from '../../http/server-symbols.js'
import { readStart, readStop } from './http-incoming.js'
import { kSkipPendingData } from './http-common-symbols.js'

const MAX_HEADER_PAIRS = 2000

interface Parser extends HTTPParser {
  _headers: string[]
  _url: string
  _consumed: boolean
  socket: (Record<PropertyKey, unknown> & { server?: Record<PropertyKey, unknown> & { joinDuplicateHeaders?: boolean }, parser?: unknown }) | null
  incoming: (IncomingMessage & { [kSkipPendingData]?: boolean, _dumped?: boolean, joinDuplicateHeaders?: boolean | null }) | null
  outgoing: unknown
  maxHeaderPairs: number
  joinDuplicateHeaders: boolean | null
  onIncoming: ((incoming: IncomingMessage, shouldKeepAlive: boolean) => number) | null
}

/** Name and value pairs into a message's `headers` and `rawHeaders`, a request's single-valued names keeping the first. */
function combined (pairs: readonly string[], request: boolean): { headers: Record<string, string | string[]>, rawHeaders: string[] } {
  const lines: string[] = []
  for (let i = 0; i + 1 < pairs.length; i += 2) lines.push(`${pairs[i]!}: ${pairs[i + 1]!}`)
  return combineHeaders(lines, request ? { discrete: DISCRETE_HEADERS, cookieJoin: '; ' } : {})
}

function parserOnHeaders (this: Parser, headers: string[], url: string): void {
  // Once the header limit is passed, no more are collected.
  if (this.maxHeaderPairs <= 0 || this._headers.length < this.maxHeaderPairs) this._headers.push(...headers)
  this._url += url
}

function parserOnHeadersComplete (
  this: Parser, versionMajor: number, versionMinor: number, headers: string[] | undefined, method: number | undefined,
  url: string | undefined, statusCode: number, statusMessage: string, upgrade: boolean, shouldKeepAlive: boolean
): number {
  if (headers === undefined) {
    headers = this._headers
    this._headers = []
  }
  if (url === undefined) {
    url = this._url
    this._url = ''
  }
  const { socket } = this
  const Message = (socket?.server?.[kIncomingMessage] as typeof IncomingMessage | undefined) || IncomingMessage
  const incoming = this.incoming = new Message(socket as never) as NonNullable<Parser['incoming']>
  incoming.joinDuplicateHeaders = socket?.server?.joinDuplicateHeaders || this.joinDuplicateHeaders
  const count = this.maxHeaderPairs > 0 ? Math.min(headers.length, this.maxHeaderPairs) : headers.length
  const request = typeof method === 'number'
  const head = {
    httpVersion: `${String(versionMajor)}.${String(versionMinor)}`,
    ...combined(headers.slice(0, count), request)
  }
  if (request) {
    incoming._setRequestHead({ ...head, method: ALL_METHODS[method] ?? '', url })
  } else {
    incoming._setHead({ ...head, statusCode, statusMessage })
    incoming.url = url
  }
  incoming.upgrade = upgrade
  return this.onIncoming!(incoming, shouldKeepAlive)
}

function parserOnBody (this: Parser, body: Uint8Array): void {
  const stream = this.incoming
  // A message already taken away drops the rest of its body.
  if (stream === null || stream[kSkipPendingData] === true) return
  if (stream._dumped !== true && !stream.push(body)) readStop(this.socket as never)
}

function parserOnMessageComplete (this: Parser): void {
  const stream = this.incoming
  if (stream !== null && stream[kSkipPendingData] !== true) {
    stream.complete = true
    if (this._headers.length > 0) {
      const lines: string[] = []
      for (let i = 0; i + 1 < this._headers.length; i += 2) lines.push(`${this._headers[i]!}: ${this._headers[i + 1]!}`)
      stream._setTrailers(lines)
      this._headers = []
      this._url = ''
    }
    stream.push(null)
  }
  // Go on to read the next message.
  readStart(this.socket as never)
}

function cleanParser (parser: Parser): void {
  parser._headers = []
  parser._url = ''
  parser.socket = null
  parser.incoming = null
  parser.outgoing = null
  parser.maxHeaderPairs = MAX_HEADER_PAIRS
  parser[HTTPParser.kOnMessageBegin] = null
  parser[HTTPParser.kOnExecute] = null
  parser[HTTPParser.kOnTimeout] = null
  parser._consumed = false
  parser.onIncoming = null
  parser.joinDuplicateHeaders = null
}

function parsersCb (): Parser {
  const parser = new HTTPParser() as Parser
  cleanParser(parser)
  parser[HTTPParser.kOnHeaders] = parserOnHeaders
  parser[HTTPParser.kOnHeadersComplete] = parserOnHeadersComplete
  parser[HTTPParser.kOnBody] = parserOnBody
  parser[HTTPParser.kOnMessageComplete] = parserOnMessageComplete
  return parser
}

/** Node's internal free list: what `parsers` is. */
class FreeList<T> {
  readonly name: string
  readonly ctor: (this: FreeList<T>, ...args: unknown[]) => T
  max: number
  readonly list: T[]

  constructor (name: string, max: number, ctor: (this: FreeList<T>, ...args: unknown[]) => T) {
    this.name = name
    this.ctor = ctor
    this.max = max
    this.list = []
  }

  alloc (...args: unknown[]): T {
    return this.list.length > 0 ? this.list.pop()! : this.ctor.apply(this, args)
  }

  free (item: T): boolean {
    if (this.list.length >= this.max) return false
    this.list.push(item)
    return true
  }
}
Object.defineProperty(FreeList, 'name', { value: 'FreeList' })

export const parsers = new FreeList<Parser>('parsers', 1000, parsersCb)

export function freeParser (parser?: Parser | null, req?: { parser?: unknown } | null, socket?: { parser?: unknown } | null): void {
  if (parser) {
    if (parser._consumed) parser.unconsume()
    cleanParser(parser)
    parser.remove()
    // A parser the pool has no room for is closed once its stack has unwound.
    if (!parsers.free(parser)) setTimeout(() => { parser.close() })
    else parser.free()
  }
  if (req) req.parser = null
  if (socket) socket.parser = null
}
Object.defineProperty(freeParser, 'name', { value: 'freeParser' })
