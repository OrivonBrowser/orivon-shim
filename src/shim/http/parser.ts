// HTTP/1.x messages as `http`'s own client and server read them: the framing is llhttp's (../llhttp/), the parser
// Node embeds, so what is accepted and every HPE_* code are Node's. This file turns its callbacks into one message's
// head, body, trailers and end, and stops at the end of that message: what follows stays with the caller
// (`takeRest`). It knows nothing about sockets or orivon.*. HttpResponseParser is here; the request half is
// request-parser.ts.
//
// Headers combine by Node's rules, the same for a request and a response: the names of DISCRETE_HEADERS keep their
// first value, `cookie` joins with "; ", `set-cookie` collects into an array and every other name joins with ", ".
// `joinDuplicateHeaders` joins the first group with ", " too.

import { Buffer } from 'buffer'
import { HTTPParser, kStopAfterMessage } from '../llhttp/http-parser.js'
import { ALL_METHODS } from '../llhttp/methods.js'

/** Node's `http.maxHeaderSize`. */
export const MAX_HEADER_SIZE = 16 * 1024

/** Headers Node keeps only the first value of when a message repeats them. */
const DISCRETE_HEADERS: ReadonlySet<string> = new Set([
  'age', 'authorization', 'content-length', 'content-type', 'etag', 'expires', 'from', 'host',
  'if-modified-since', 'if-unmodified-since', 'last-modified', 'location', 'max-forwards',
  'proxy-authorization', 'referer', 'retry-after', 'server', 'user-agent'
])

/** The bytes handed to llhttp at a time: it copies its input, and a pipelined backlog is read once per request. */
const SLICE = 16 * 1024
const EMPTY = new Uint8Array(0)

export interface ParsedResponseHead {
  readonly httpVersion: string
  readonly statusCode: number
  readonly statusMessage: string
  readonly headers: Readonly<Record<string, string | readonly string[]>>
  readonly rawHeaders: readonly string[]
}

export interface HttpBodyCallbacks {
  onBody(chunk: Uint8Array): void
  onComplete(): void
  /** The trailer section of a chunked body, as name and value pairs, delivered just before onComplete. */
  onTrailers?(pairs: readonly string[]): void
  onError(error: Error & { code: string }): void
}

export interface HttpResponseParserCallbacks extends HttpBodyCallbacks {
  onHead(head: ParsedResponseHead): void
  /** A 1xx other than 101 (100 Continue, 103 Early Hints); parsing carries on to the final response. */
  onInformation?(head: ParsedResponseHead): void
  /**
   * A 101 that upgrades the connection, or any response to CONNECT: the
   * connection now speaks another protocol, so parsing stops and `rest`
   * holds the bytes that followed the head. Without this callback such a
   * response is treated as an ordinary bodyless one.
   */
  onUpgrade?(head: ParsedResponseHead, rest: Uint8Array): void
}

/** Exported for http/client.ts's request-body assembly -- same idea, same function (Rule 3). */
export function concatBytes (a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

/** Name and value pairs to a lowercase-keyed bag and the ordered raw list, as Node's IncomingMessage builds them. */
export function combineHeaders (pairs: readonly string[], joinDuplicates = false): { headers: Record<string, string | string[]>, rawHeaders: string[] } {
  const headers: Record<string, string | string[]> = {}
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const name = pairs[i]!.toLowerCase()
    const value = pairs[i + 1]!
    // Node's assignment to this name changes no property of the object.
    if (name === '__proto__') continue
    const existing = Object.hasOwn(headers, name) ? headers[name] : undefined
    if (name === 'set-cookie') {
      headers[name] = existing === undefined ? [value] : [...(existing as string[]), value]
    } else if (existing === undefined) {
      headers[name] = value
    } else if (joinDuplicates || !DISCRETE_HEADERS.has(name)) {
      headers[name] = `${existing as string}${name === 'cookie' ? '; ' : ', '}${value}`
    }
  }
  return { headers, rawHeaders: pairs.slice() }
}

/** What llhttp has read by the end of a head. */
export interface EngineHead {
  readonly httpVersion: string
  readonly pairs: readonly string[]
  readonly method: string
  readonly url: string
  readonly statusCode: number
  readonly statusMessage: string
  readonly upgrade: boolean
}

export interface ParserLimits {
  readonly maxHeaderSize?: number | undefined
  readonly joinDuplicateHeaders?: boolean | undefined
  /** Node's `insecureHTTPParser`: llhttp's lenient flags, all of them. */
  readonly insecure?: boolean | undefined
}

/** One message of a connection. */
export abstract class HttpMessageParser {
  private engine: HTTPParser | undefined
  private done = false
  /** Done because the message ended, not because it failed. */
  private completed = false
  private started = false
  private running = false
  private readonly input: Uint8Array[] = []
  private rest: Uint8Array = EMPTY
  private pairs: string[] = []
  private url = ''
  /** A callback's exception, thrown again once llhttp has returned. */
  private thrown: { value: unknown } | undefined
  /** Set by a head that hands the connection over, and called with the bytes behind it. */
  protected handOver: ((rest: Uint8Array) => void) | undefined
  /** Set by a 1xx head: its end is not the end of the response. */
  protected informational = false
  protected readonly joinDuplicates: boolean

  constructor (private readonly type: number, private readonly bodyCb: HttpBodyCallbacks, private readonly limits: ParserLimits) {
    this.joinDuplicates = limits.joinDuplicateHeaders === true
  }

  write (chunk: Uint8Array): void {
    if (this.done) return
    this.input.push(chunk)
    // A callback that writes is served after llhttp has returned: it is not re-entrant.
    if (this.running) return
    this.running = true
    try {
      while (!this.done && this.input.length > 0) this.feed(this.input.shift()!)
      if (this.done) {
        if (this.completed) this.rest = this.input.reduce(concatBytes, this.rest)
        this.input.length = 0
        this.close()
      }
    } finally {
      this.running = false
    }
    this.afterExecute()
  }

  /** The connection's readable side ended: a body that runs to the end of the connection is complete, anything else is cut off. */
  end (): void {
    if (this.done) return
    this.engine?.finish()
    if (!this.done) this.fail(Object.assign(new Error('orivon-node-shim: the connection ended before the message was complete (premature EOF)'), { code: 'HPE_PREMATURE_EOF' }))
    this.close()
    this.afterExecute()
  }

  /** Node's `joinDuplicateHeaders`, as this message was read. */
  get joinsDuplicates (): boolean { return this.joinDuplicates }

  /** True once the message is complete or has failed: further bytes are ignored until `takeRest()`. */
  get finished (): boolean { return this.done }

  /** True while a message is part-way: some of its head or body has arrived and the rest has not. */
  get midMessage (): boolean { return !this.done && this.started }

  /** The bytes read past the end of the message, which belong to whatever follows it on the connection. */
  takeRest (): Uint8Array {
    const rest = this.rest
    this.rest = EMPTY
    return rest
  }

  /** The head is read; answers llhttp's `on_headers_complete`: 0, 1 for no body, 2 for no body and an upgrade. */
  protected abstract head (head: EngineHead): number

  private fail (error: Error & { code: string }): void {
    this.done = true
    this.bodyCb.onError(error)
  }

  private feed (chunk: Uint8Array): void {
    let engine: HTTPParser
    try {
      engine = this.start()
    } catch (error) {
      // A page whose policy refuses WebAssembly: the message fails, by the engine's own name for it.
      this.fail(error as Error & { code: string })
      return
    }
    for (let at = 0; at < chunk.length && !this.done; at += SLICE) {
      const slice = chunk.subarray(at, at + SLICE)
      const result = engine.execute(slice)!
      const parsed = typeof result === 'number' ? result : result.bytesParsed
      if (this.completed) {
        this.rest = chunk.subarray(at + parsed)
      } else if (typeof result !== 'number') {
        this.fail(Object.assign(result, { message: `Parse Error: ${result.reason}`, rawPacket: Buffer.from(chunk), bytesParsed: at + parsed }))
      } else if (parsed < slice.length) {
        // llhttp reports no error on a message that asks to upgrade, and reads nothing more of it.
        this.fail(Object.assign(new Error('Parse Error'), { code: 'HPE_INVALID_CONSTANT' }))
      }
    }
  }

  private afterExecute (): void {
    const thrown = this.thrown
    this.thrown = undefined
    if (thrown !== undefined) throw thrown.value
    const handOver = this.handOver
    if (handOver !== undefined && this.completed) {
      this.handOver = undefined
      handOver(this.takeRest())
    }
  }

  private guard<T> (step: () => T, otherwise: T): T {
    try {
      return step()
    } catch (error) {
      this.thrown ??= { value: error }
      return otherwise
    }
  }

  private close (): void {
    this.engine?.close()
    this.engine = undefined
  }

  private start (): HTTPParser {
    if (this.engine !== undefined) return this.engine
    const engine = new HTTPParser()
    engine.initialize(this.type, {}, this.limits.maxHeaderSize ?? MAX_HEADER_SIZE, this.limits.insecure === true ? HTTPParser.kLenientAll : HTTPParser.kLenientNone)
    engine[HTTPParser.kOnMessageBegin] = () => {
      this.started = true
      this.pairs = []
      this.url = ''
    }
    // Only a long header list, and trailers, come this way.
    engine[HTTPParser.kOnHeaders] = (pairs: string[], url: string) => {
      this.pairs.push(...pairs)
      this.url += url
    }
    engine[HTTPParser.kOnHeadersComplete] = (
      major: number, minor: number, pairs: string[] | undefined, method: number | undefined, url: string | undefined,
      statusCode: number | undefined, statusMessage: string | undefined, upgrade: boolean
    ) => {
      const head: EngineHead = {
        httpVersion: `${String(major)}.${String(minor)}`,
        pairs: pairs ?? this.pairs,
        method: method === undefined ? '' : ALL_METHODS[method] ?? '',
        url: url ?? this.url,
        statusCode: statusCode ?? 0,
        statusMessage: statusMessage ?? '',
        upgrade
      }
      this.pairs = []
      return this.guard(() => this.head(head), 0)
    }
    engine[HTTPParser.kOnBody] = (chunk: Uint8Array) => { this.guard(() => this.bodyCb.onBody(chunk), undefined) }
    engine[HTTPParser.kOnMessageComplete] = () => {
      if (this.informational) {
        this.informational = false
        this.started = false
        return undefined
      }
      this.done = this.completed = true
      if (this.handOver === undefined) {
        this.guard(() => {
          if (this.pairs.length > 0) this.bodyCb.onTrailers?.(this.pairs)
          this.bodyCb.onComplete()
        }, undefined)
      }
      return kStopAfterMessage
    }
    this.engine = engine
    return engine
  }
}

export class HttpResponseParser extends HttpMessageParser {
  private readonly method: string

  constructor (private readonly cb: HttpResponseParserCallbacks, options: ParserLimits & { readonly method: string }) {
    super(HTTPParser.RESPONSE, cb, options)
    this.method = options.method.toUpperCase()
  }

  protected override head (read: EngineHead): number {
    const { headers, rawHeaders } = combineHeaders(read.pairs, this.joinDuplicates)
    const { httpVersion, statusCode, statusMessage } = read
    const head: ParsedResponseHead = { httpVersion, statusCode, statusMessage, headers, rawHeaders }
    const connect = this.method === 'CONNECT'

    const { onUpgrade } = this.cb
    if (onUpgrade !== undefined && (connect || read.upgrade)) {
      this.handOver = (rest) => { onUpgrade.call(this.cb, head, rest) }
      return 2
    }
    if (statusCode >= 100 && statusCode < 200 && statusCode !== 101) {
      this.informational = true
      this.cb.onInformation?.(head)
      return 1
    }
    this.cb.onHead(head)
    return connect ? 2 : this.method === 'HEAD' ? 1 : 0
  }
}
