// `HTTPParser`, the binding object of Node's `_http_common`, over llhttp: the collecting of the URL, status text and
// headers, the header-size and chunk-extension limits, the callbacks under the numbered properties and the errors are
// those of Node's src/node_http_parser.cc. A parser reads what a caller hands `execute`; it consumes no socket.

import { Buffer } from 'buffer'
import { invalidArgType } from '../arg-errors.js'
import { llhttpEngine, withCallbacks, type LlhttpCallbacks, type LlhttpExports } from './engine.js'

const REQUEST = 1
const RESPONSE = 2
const kOnMessageBegin = 0
const kOnHeaders = 1
const kOnHeadersComplete = 2
const kOnBody = 3
const kOnMessageComplete = 4

const LENIENT = [
  'headers', 'chunked_length', 'keep_alive', 'transfer_encoding', 'version', 'data_after_close',
  'optional_lf_after_cr', 'optional_crlf_after_chunk', 'optional_cr_before_lf', 'spaces_after_chunk_size'
] as const

/** Node's `max_http_header_size` option, the limit of a parser given none. */
const DEFAULT_MAX_HEADER_SIZE = 16 * 1024
const MAX_CHUNK_EXTENSIONS = 16384
/** Header pairs held before they are handed to `kOnHeaders`. */
const MAX_HEADER_FIELDS = 32

// llhttp_errno_t.
const HPE_OK = 0
const HPE_PAUSED = 21
const HPE_PAUSED_UPGRADE = 22
const HPE_USER = 24

/** Answered by `kOnMessageComplete` for `http`'s own parsers: llhttp stops at the end of the message, as if paused. */
export const kStopAfterMessage = Symbol('kStopAfterMessage')

/** A callback of the app's, under one of the numbered properties. */
type Callback = (this: HTTPParser, ...args: unknown[]) => unknown

interface ParseError extends Error { bytesParsed: number, code: string, reason: string }

const freeStates = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<{ readonly exports: LlhttpExports, readonly pointer: number }>(({ exports, pointer }) => { exports.free(pointer) })
  : undefined

/** Without its trailing spaces and tabs, walked from the end: a pattern anchored there retries from every blank of an inner run. */
function trimTrailingBlanks (value: string): string {
  let end = value.length
  while (end > 0 && (value[end - 1] === ' ' || value[end - 1] === '\t')) end--
  return value.slice(0, end)
}

export class HTTPParser {
  declare static readonly REQUEST: number
  declare static readonly RESPONSE: number
  declare static readonly kOnMessageBegin: number
  declare static readonly kOnHeaders: number
  declare static readonly kOnHeadersComplete: number
  declare static readonly kOnBody: number
  declare static readonly kOnMessageComplete: number
  declare static readonly kOnExecute: number
  declare static readonly kOnTimeout: number
  declare static readonly kLenientNone: number
  declare static readonly kLenientAll: number;

  [index: number]: unknown

  #exports: LlhttpExports | undefined
  #pointer = 0
  #closed = false
  /** REQUEST or RESPONSE once initialized; 0 before. */
  #type = 0
  #maxHeaderSize = DEFAULT_MAX_HEADER_SIZE
  #headerBytes = 0
  #chunkExtensionBytes = 0
  #fields: string[] = []
  #values: string[] = []
  #url = ''
  #status = ''
  #flushed = false
  #userError: { code: string, reason: string } | undefined
  /** Set by a callback that threw, and thrown again once llhttp has returned. */
  #thrown: { value: unknown } | undefined
  #current: Uint8Array | undefined

  initialize (type: number, resource: object, maxHeaderSize = 0, lenient = 0): void {
    if (type !== REQUEST && type !== RESPONSE) throw invalidArgType('type', 'HTTPParser.REQUEST or HTTPParser.RESPONSE', type)
    if (typeof resource !== 'object' || resource === null) throw invalidArgType('resource', 'of type object', resource)
    if (this.#closed) return
    const exports = this.#allocate('_http_common.HTTPParser#initialize')
    exports.orivon_parser_init(this.#pointer, type)
    LENIENT.forEach((name, bit) => {
      if ((lenient & (1 << bit)) !== 0) exports[`llhttp_set_lenient_${name}`](this.#pointer, 1)
    })
    this.#type = type
    this.#maxHeaderSize = maxHeaderSize > 0 ? maxHeaderSize : DEFAULT_MAX_HEADER_SIZE
    this.#headerBytes = 0
    this.#url = ''
    this.#status = ''
    this.#fields = []
    this.#values = []
    this.#flushed = false
    this.#userError = undefined
    this.#thrown = undefined
  }

  /** The parsed byte count, or an `Error` with `code`, `reason` and `bytesParsed`; a callback's own exception is thrown. */
  execute (data: ArrayBufferView): number | ParseError | undefined {
    if (!ArrayBuffer.isView(data)) throw invalidArgType('buffer', 'an instance of Buffer, TypedArray, or DataView', data)
    if (this.#closed) return undefined
    return this.#run(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  }

  finish (): ParseError | undefined {
    if (this.#closed) return undefined
    return this.#run(undefined) as ParseError | undefined
  }

  pause (): void {
    if (!this.#closed) this.#allocate('_http_common.HTTPParser#pause').llhttp_pause(this.#pointer)
  }

  resume (): void {
    if (!this.#closed) this.#allocate('_http_common.HTTPParser#resume').llhttp_resume(this.#pointer)
  }

  getCurrentBuffer (): Buffer | undefined {
    if (this.#closed) return undefined
    return Buffer.from(this.#current ?? new Uint8Array(0))
  }

  close (): void {
    if (this.#closed) return
    this.#closed = true
    if (this.#exports !== undefined && this.#pointer !== 0) {
      freeStates?.unregister(this)
      this.#exports.free(this.#pointer)
      this.#pointer = 0
    }
  }

  /** Node ends the parser's async resource here; a page has none. */
  free (): void {}

  /** Leaves the list a server sweeps, which this package does not keep. */
  remove (): void {}

  /** Node's C++ reads a socket's handle itself. No socket here has one. */
  consume (handle: unknown): void {
    throw invalidArgType('stream', 'a stream with a native handle', handle)
  }

  unconsume (): void {}

  #allocate (api: string): LlhttpExports {
    if (this.#exports === undefined) {
      const exports = llhttpEngine(api)
      this.#pointer = exports.orivon_parser_new()
      if (this.#pointer === 0) throw new RangeError('Array buffer allocation failed: the HTTP parser has no room')
      this.#exports = exports
      freeStates?.register(this, { exports, pointer: this.#pointer }, this)
    }
    return this.#exports
  }

  #run (data: Uint8Array | undefined): number | ParseError | undefined {
    const exports = this.#allocate('_http_common.HTTPParser#execute')
    // A parser used before initialize() reads requests, as Node's does.
    if (this.#type === 0) this.initialize(REQUEST, {})
    const length = data?.length ?? 0
    let pointer = 0
    if (data !== undefined) {
      pointer = exports.malloc(Math.max(length, 1))
      if (pointer === 0) throw new RangeError('Array buffer allocation failed: the HTTP parser has no room for the input')
      new Uint8Array(exports.memory.buffer).set(data, pointer)
    }
    const before = this.#current
    this.#current = data
    this.#thrown = undefined
    let error: number
    let parsed = length
    // A parser already stopped by an error or a pause reads nothing; llhttp's error position is then an old input's.
    const stopped = exports.llhttp_get_errno(this.#pointer) !== HPE_OK
    try {
      error = withCallbacks(this.#callbacks, () => data === undefined
        ? exports.llhttp_finish(this.#pointer)
        : exports.llhttp_execute(this.#pointer, pointer, length))
      if (error !== HPE_OK) {
        parsed = data === undefined || stopped ? 0 : Math.min(Math.max(exports.llhttp_get_error_pos(this.#pointer) - pointer, 0), length)
        if (error === HPE_PAUSED_UPGRADE) {
          error = HPE_OK
          exports.llhttp_resume_after_upgrade(this.#pointer)
        }
      }
    } finally {
      this.#current = before
      if (pointer !== 0) exports.free(pointer)
    }
    const thrown = this.#thrown as { value: unknown } | undefined
    if (thrown !== undefined) {
      this.#thrown = undefined
      throw thrown.value
    }
    if (error !== HPE_OK && exports.llhttp_get_upgrade(this.#pointer) === 0) return this.#parseError(error, parsed)
    return data === undefined ? undefined : parsed
  }

  #parseError (error: number, parsed: number): ParseError {
    const exports = this.#exports!
    const custom = error === HPE_USER ? this.#userError : undefined
    return Object.assign(new Error('Parse Error'), {
      bytesParsed: parsed,
      code: custom?.code ?? this.#cString(exports.llhttp_errno_name(error)),
      reason: custom?.reason ?? this.#cString(exports.llhttp_get_error_reason(this.#pointer))
    })
  }

  #cString (pointer: number): string {
    if (pointer === 0) return ''
    const memory = new Uint8Array(this.#exports!.memory.buffer)
    return this.#latin1(pointer, memory.indexOf(0, pointer) - pointer)
  }

  #latin1 (at: number, length: number): string {
    const bytes = new Uint8Array(this.#exports!.memory.buffer, at, length)
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode(...bytes.subarray(i, i + 0x2000))
    return text
  }

  /** Calls one of the app's callbacks, if the property holds a function. A throw is kept and answered with `failed`. */
  #call (index: number, args: unknown[], failed: number, code?: { code: string, reason: string }): { value: unknown } | number {
    const callback = this[index]
    if (typeof callback !== 'function') return HPE_OK
    try {
      return { value: (callback as Callback).apply(this, args) }
    } catch (error) {
      this.#thrown ??= { value: error }
      if (code !== undefined) this.#userError = code
      return failed
    }
  }

  #track (length: number): number {
    this.#headerBytes += length
    if (this.#headerBytes < this.#maxHeaderSize) return HPE_OK
    this.#userError = { code: 'HPE_HEADER_OVERFLOW', reason: 'Header overflow' }
    return HPE_USER
  }

  /** The pairs held, each value without its trailing blanks. */
  #headers (): string[] {
    const out: string[] = []
    for (let i = 0; i < this.#values.length; i++) out.push(this.#fields[i]!, trimTrailingBlanks(this.#values[i]!))
    return out
  }

  #flush (): void {
    if (typeof this[kOnHeaders] !== 'function') return
    this.#call(kOnHeaders, [this.#headers(), this.#url], HPE_OK)
    this.#url = ''
    this.#flushed = true
  }

  readonly #callbacks: LlhttpCallbacks = {
    messageBegin: () => {
      this.#fields = []
      this.#values = []
      this.#chunkExtensionBytes = 0
      this.#url = ''
      this.#status = ''
      this.#call(kOnMessageBegin, [], HPE_OK)
      return HPE_OK
    },
    url: (at, length) => {
      const code = this.#track(length)
      if (code === HPE_OK) this.#url += this.#latin1(at, length)
      return code
    },
    status: (at, length) => {
      const code = this.#track(length)
      if (code === HPE_OK) this.#status += this.#latin1(at, length)
      return code
    },
    headerField: (at, length) => {
      const code = this.#track(length)
      if (code !== HPE_OK) return code
      if (this.#fields.length === this.#values.length) {
        // A new name. Node flushes when the last slot is about to be taken.
        if (this.#fields.length + 1 === MAX_HEADER_FIELDS) {
          this.#flush()
          this.#fields = []
          this.#values = []
        }
        this.#fields.push('')
      }
      this.#fields[this.#fields.length - 1] += this.#latin1(at, length)
      return HPE_OK
    },
    headerValue: (at, length) => {
      const code = this.#track(length)
      if (code !== HPE_OK) return code
      if (this.#values.length !== this.#fields.length) this.#values.push('')
      this.#values[this.#values.length - 1] += this.#latin1(at, length)
      return HPE_OK
    },
    chunkExtension: (_at, length) => {
      this.#chunkExtensionBytes += length
      if (this.#chunkExtensionBytes <= MAX_CHUNK_EXTENSIONS) return HPE_OK
      this.#userError = { code: 'HPE_CHUNK_EXTENSIONS_OVERFLOW', reason: 'Chunk extensions overflow' }
      return HPE_USER
    },
    headersComplete: () => {
      const exports = this.#exports!
      this.#headerBytes = 0
      if (typeof this[kOnHeadersComplete] !== 'function') return HPE_OK
      const pointer = this.#pointer
      const request = this.#type === REQUEST
      let headers: string[] | undefined
      let url: string | undefined
      if (this.#flushed) this.#flush()
      else {
        headers = this.#headers()
        if (request) url = this.#url
      }
      this.#fields = []
      this.#values = []
      const result = this.#call(kOnHeadersComplete, [
        exports.llhttp_get_http_major(pointer),
        exports.llhttp_get_http_minor(pointer),
        headers,
        request ? exports.llhttp_get_method(pointer) : undefined,
        url,
        request ? undefined : exports.llhttp_get_status_code(pointer),
        request ? undefined : this.#status,
        exports.llhttp_get_upgrade(pointer) !== 0,
        exports.llhttp_should_keep_alive(pointer) !== 0
      ], -1)
      if (typeof result === 'number') return result
      return Math.trunc(Number(result.value)) || 0
    },
    body: (at, length) => {
      if (length === 0 || typeof this[kOnBody] !== 'function') return HPE_OK
      // Copied: the input is freed when execute() returns.
      const chunk = Buffer.from(new Uint8Array(this.#exports!.memory.buffer, at, length).slice())
      const result = this.#call(kOnBody, [chunk], HPE_USER, { code: 'HPE_JS_EXCEPTION', reason: 'JS Exception' })
      return typeof result === 'number' ? result : HPE_OK
    },
    messageComplete: () => {
      if (this.#fields.length > 0) this.#flush()
      const result = this.#call(kOnMessageComplete, [], -1)
      if (typeof result === 'number') return result
      return result.value === kStopAfterMessage ? HPE_PAUSED : HPE_OK
    },
    chunkHeader: () => {
      this.#headerBytes = 0
      this.#chunkExtensionBytes = 0
      return HPE_OK
    },
    chunkComplete: () => {
      this.#headerBytes = 0
      return HPE_OK
    }
  }
}

Object.assign(HTTPParser, {
  REQUEST,
  RESPONSE,
  kOnMessageBegin,
  kOnHeaders,
  kOnHeadersComplete,
  kOnBody,
  kOnMessageComplete,
  kOnExecute: 5,
  kOnTimeout: 6,
  kLenientNone: 0,
  kLenientHeaders: 1,
  kLenientChunkedLength: 2,
  kLenientKeepAlive: 4,
  kLenientTransferEncoding: 8,
  kLenientVersion: 16,
  kLenientDataAfterClose: 32,
  kLenientOptionalLFAfterCR: 64,
  kLenientOptionalCRLFAfterChunk: 128,
  kLenientOptionalCRBeforeLF: 256,
  kLenientSpacesAfterChunkSize: 512,
  kLenientAll: 1023
})
Object.defineProperty(HTTPParser, 'name', { value: 'HTTPParser' })
