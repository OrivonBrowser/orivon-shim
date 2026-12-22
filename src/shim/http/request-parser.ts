// The request half of the message parser (parser.ts). The server feeds it one connection's bytes; each request is a
// fresh parser, and `takeRest()` hands back what a pipelined client sent behind it. What it refuses, with llhttp's
// HPE_* names, the server answers with 400 (431 for an oversized head, 413 for oversized chunk extensions).

import { HTTPParser } from '../llhttp/http-parser.js'
import { HttpMessageParser, combineHeaders, type EngineHead, type HttpBodyCallbacks, type ParserLimits } from './parser.js'

export { MAX_HEADER_SIZE } from './parser.js'

export interface ParsedRequestHead {
  readonly method: string
  readonly url: string
  readonly httpVersion: string
  readonly headers: Readonly<Record<string, string | readonly string[]>>
  readonly rawHeaders: readonly string[]
}

export interface HttpRequestParserCallbacks extends HttpBodyCallbacks {
  onHead(head: ParsedRequestHead): void
  /**
   * Asked once per head that asks to upgrade (CONNECT, or `Upgrade` with
   * `Connection: upgrade`). True hands the connection over: parsing stops and
   * `onUpgrade` receives the bytes that followed the head. Absent or false,
   * it is an ordinary request, as Node treats one nobody listens for.
   */
  isUpgrade?(head: ParsedRequestHead): boolean
  onUpgrade?(head: ParsedRequestHead, rest: Uint8Array): void
}

export class HttpRequestParser extends HttpMessageParser {
  constructor (private readonly cb: HttpRequestParserCallbacks, options: ParserLimits = {}) {
    super(HTTPParser.REQUEST, cb, options)
  }

  protected override head (read: EngineHead): number {
    const { headers, rawHeaders } = combineHeaders(read.pairs, this.joinDuplicates)
    const head: ParsedRequestHead = { method: read.method, url: read.url, httpVersion: read.httpVersion, headers, rawHeaders }
    if (read.upgrade && this.cb.isUpgrade?.(head) === true) {
      this.handOver = (rest) => { this.cb.onUpgrade?.(head, rest) }
      return 2
    }
    this.cb.onHead(head)
    return 0
  }
}
