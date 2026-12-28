// The surface of Node's internalBinding('http2') (src/node_http2.cc) over the engine: the session and stream handles the
// ported JavaScript (core.js) drives, the shared state and settings buffers, and the callbacks it registers. nghttp2
// does the protocol (framing, HPACK, flow control, errors); this file does what Node's C++ does around it: the write
// scheduling, the socket's back-pressure, the queue of outbound data, headers, pings, settings and close.
//
// The transport is a Duplex (the shim's net.Socket or tls.TLSSocket, or whatever createConnection returned): its
// 'data' feeds nghttp2, what nghttp2 wants to send is written to it, and it is paused while a write is in flight. A
// write it takes without back-pressure completes at once, as libuv's try_write does.

import { Buffer } from 'buffer'
import { observed, record } from '../polyfills/perf-entries.js'
import { frameHere, fromEventLoop } from '../uncaught.js'
import { Turns } from './turns.js'
import { HeaderText } from './header-text.js'
import { frameParts } from './frames-out.js'
import { destroyResource, inResource, resourceFrame, resourceId } from './resources.js'
import constantsFile from '../polyfills/http2-constants.generated.json' with { type: 'json' }
import { loadedHttp2Engine, setNghttp2Host, type Nghttp2Engine } from './engine.js'

const MAX_ADDITIONAL_SETTINGS = 10
const MAX_HEADER_LIST_SIZE_LIMIT = 16777215
const DEFAULT_MAX_HEADER_PAIRS = 128
const DEFAULT_MAX_SESSION_MEMORY = 10000000
const DEFAULT_MAX_OUTSTANDING = 10
/** What Node counts for one stream against maxSessionMemory. */
const STREAM_BYTES = 400
const SESSION_TYPE_SERVER = 0

const UV_EOF = -4095
const UV_EPIPE = -32
const UV_ECANCELED = -125

const ERR_INVALID_ARGUMENT = -501
const ERR_PROTO = -505
const ERR_DEFERRED = -508
const ERR_STREAM_CLOSED = -510
const ERR_STREAM_CLOSING = -511
const ERR_SESSION_CLOSING = -530
const ERR_SETTINGS_EXPECTED = -536
const ERR_FATAL = -900
const ERR_NOMEM = -901
const ERR_CALLBACK_FAILURE = -902
const ERR_TEMPORAL_CALLBACK_FAILURE = -521

const FRAME_DATA = 0
const FRAME_HEADERS = 1
const FRAME_PUSH_PROMISE = 5
const FRAME_GOAWAY = 7
const FLAG_END_STREAM = 0x1
const DATA_FLAG_EOF = 0x01
const DATA_FLAG_NO_END_STREAM = 0x02
const NV_FLAG_NO_INDEX = 0x01
const CANCEL = 8
const STREAM_STATE_IDLE = 1
const STREAM_STATE_CLOSED = 7
const ENHANCE_YOUR_CALM = 11

const OPTION_EMPTY_PAYLOAD = 0x1
const OPTION_GET_TRAILERS = 0x2

/** The indices of the settings buffer (IDX_SETTINGS_* of node_http2_state.h), in the order Node writes a SETTINGS frame. */
const SETTINGS: ReadonlyArray<readonly [index: number, id: number]> = [[0, 1], [1, 2], [4, 3], [2, 4], [3, 5], [5, 6], [6, 8]]
const SETTINGS_COUNT = 7
const DEFAULT_SETTINGS: readonly number[] = [4096, 1, 65535, 16384, 0xffffffff, 65535, 0]

const OPTION_PADDING_STRATEGY = 4
const OPTION_MAX_PAIRS = 5
const OPTION_MAX_PINGS = 6
const OPTION_MAX_SETTINGS_PENDING = 7
const OPTION_MAX_MEMORY = 8
const OPTION_FLAGS = 13

const STATE_HAS_REMOTE_SETTINGS_LISTENERS = 1 << 0
const STATE_REMOTE_SETTINGS_UP_TO_DATE = 1 << 1
const STATE_HAS_PING_LISTENERS = 1 << 2
const STATE_HAS_ALTSVC_LISTENERS = 1 << 3

const kBitfield = 0
const kSessionPriorityListenerCount = 1
const kSessionFrameErrorListenerCount = 2
const kSessionMaxInvalidFrames = 4
const kSessionMaxRejectedStreams = 8
const kSessionUint8FieldCount = 12

const settingsBuffer = new Uint32Array(SETTINGS_COUNT + 1 + 1 + 2 * MAX_ADDITIONAL_SETTINGS)
const optionsBuffer = new Uint32Array(OPTION_FLAGS + 1)
const sessionState = new Float64Array(9)
const streamState = new Float64Array(6)

type Callback = (this: any, ...args: any[]) => any
const callbacks: Record<string, Callback> = {}

/** One write of a stream's writable side, with its callback on the last piece. */
interface Outbound { data: Uint8Array, done?: (status: number) => void }

let nextSessionNumber = 1
let nextAsyncId = 1
const sessions = new Map<number, SessionHandle>()

const engine = (): Nghttp2Engine => loadedHttp2Engine()

/** Runs a callback of the ported JavaScript: what an app's listener throws is uncaught, never unwinds the engine. */
function run<T> (fn: () => T, fallback: T): T {
  let result = fallback
  fromEventLoop(() => { result = fn() })
  return result
}

/** A header block in Node's form (core.js buildNgHeaderString): its string and its count, written into the engine. */
function withHeaders<T> (list: readonly [string, number], use: (pointer: number, length: number, count: number) => T): T {
  const [text, count] = list
  const e = engine()
  const bytes = Buffer.from(text, 'latin1')
  const pointer = e.copyIn(bytes)
  try {
    return use(pointer, bytes.length, count)
  } finally {
    e.release(pointer)
  }
}

export class StreamHandle {
  [owner: symbol]: any
  onread: ((nread: number, buffer?: Buffer) => void) | undefined
  /** Set by a file piped into the stream: more data is wanted. */
  onwantswrite: (() => void) | undefined
  /** The context the stream was made in: its callbacks run there, as those of Node's handle do. */
  readonly frame = resourceFrame('HTTP2STREAM', this)
  readonly asyncId: number = resourceId(this.frame) ?? nextAsyncId++
  category: number
  destroyed = false
  writable = true
  private reading = false
  private hasTrailers = false
  private consumedWhilePaused = 0
  private readonly queue: Outbound[] = []
  private available = 0
  private headers: Array<{ name: string, value: string, flags: number }> = []
  private headersLength = 0
  private readonly maxHeaderPairs: number
  private readonly maxHeaderLength: number
  private closedCode = 0
  /** What this stream's `perf_hooks` entry reports: times are 0 until what they time happens. */
  private readonly startTime = performance.now()
  private bytesRead = 0
  private bytesWritten = 0
  private firstByte = 0
  private firstByteSent = 0
  private firstHeader = 0

  constructor (private readonly session: SessionHandle, private readonly number: number, category: number, options = 0) {
    this.category = category
    this.maxHeaderPairs = session.maxHeaderPairs === 0 ? DEFAULT_MAX_HEADER_PAIRS : session.maxHeaderPairs
    this.maxHeaderLength = Math.min(engine().exports.h2_local_setting(session.pointer, 6) >>> 0, MAX_HEADER_LIST_SIZE_LIMIT)
    if ((options & OPTION_GET_TRAILERS) !== 0) this.hasTrailers = true
    if ((options & OPTION_EMPTY_PAYLOAD) !== 0) this.shutdownData()
    session.addStream(this)
  }

  id (): number { return this.number }
  getAsyncId (): number { return this.asyncId }

  /** RST_STREAM, held back while data already queued has not been sent. */
  rstStream (code: number): void {
    if (this.destroyed || !this.session.alive) return
    this.closedCode = code
    if (this.session.inScope && code === CANCEL) { this.session.pendingRst.push(this.number); return }
    if (this.session.sendPendingData() !== 0) { this.session.pendingRst.push(this.number); return }
    this.flushRstStream()
  }

  flushRstStream (): void {
    if (this.destroyed || !this.session.alive) return
    this.session.scope(() => { engine().exports.h2_submit_rst_stream(this.session.pointer, this.number, this.closedCode) })
  }

  destroy (): void {
    if (this.destroyed) return
    if (this.session.pendingRst.includes(this.number)) this.flushRstStream()
    this.session.leave(this.number, { complete: !this.writable && this.queue.length === 0, code: this.closedCode })
    this.destroyed = true
    // What the stream still held is not read now: it stops counting against the session's memory.
    this.session.tracked -= this.available
    this.available = 0
    this.clearHeaders()
    this.session.removeStream(this.number)
    this.recordStatistics()
    destroyResource(this.frame)
    setImmediate(() => {
      for (const entry of this.queue.splice(0)) {
        const done = entry.done
        if (done !== undefined) fromEventLoop(() => { done(UV_ECANCELED) })
      }
    })
  }

  private recordStatistics (): void {
    const now = performance.now()
    const since = (at: number): number => at === 0 ? 0 : at - this.startTime
    this.session.streamEnded(now - this.startTime)
    if (!observed('http2')) return
    record('Http2Stream', 'http2', this.startTime, now - this.startTime, {
      bytesRead: this.bytesRead,
      bytesWritten: this.bytesWritten,
      id: this.number,
      timeToFirstByte: since(this.firstByte),
      timeToFirstByteSent: since(this.firstByteSent),
      timeToFirstHeader: since(this.firstHeader)
    })
  }

  /** DATA of the peer, counted as it is read off the socket. */
  countReceived (length: number): void {
    if (this.firstByte === 0) this.firstByte = performance.now()
    this.bytesRead += length
  }

  respond (headers: readonly [string, number], options: number): number {
    if (this.destroyed || !this.session.alive) return 0
    return this.session.scope(() => {
      if ((options & OPTION_GET_TRAILERS) !== 0) this.hasTrailers = true
      if (!this.writable) options |= OPTION_EMPTY_PAYLOAD
      return withHeaders(headers, (pointer, length, count) => engine().exports.h2_submit_response(
        this.session.pointer, this.number, pointer, length, count, (options & OPTION_EMPTY_PAYLOAD) !== 0 ? 0 : 1))
    })
  }

  info (headers: readonly [string, number]): number {
    if (this.destroyed || !this.session.alive) return 0
    return this.session.scope(() => withHeaders(headers, (pointer, length, count) =>
      engine().exports.h2_submit_headers(this.session.pointer, this.number, pointer, length, count)))
  }

  trailers (headers: readonly [string, number]): number {
    if (this.destroyed || !this.session.alive) return 0
    return this.session.scope(() => {
      // An empty trailers frame breaks some peers: an empty DATA frame that ends the stream says the same.
      if (headers[1] === 0) return engine().exports.h2_submit_end(this.session.pointer, this.number)
      return withHeaders(headers, (pointer, length, count) =>
        engine().exports.h2_submit_trailer(this.session.pointer, this.number, pointer, length, count))
    })
  }

  pushPromise (headers: readonly [string, number], options: number): StreamHandle | number {
    if (this.destroyed || !this.session.alive) return ERR_STREAM_CLOSED
    return this.session.scope(() => {
      const id = withHeaders(headers, (pointer, length, count) =>
        engine().exports.h2_submit_push_promise(this.session.pointer, this.number, pointer, length, count))
      return id > 0 ? new StreamHandle(this.session, id, 3, options) : id
    })
  }

  priority (parent: number, weight: number, exclusive: boolean, silent: boolean): void {
    if (this.destroyed || !this.session.alive) return
    this.session.scope(() => {
      engine().exports.h2_submit_priority(this.session.pointer, this.number, parent | 0, weight | 0, exclusive ? 1 : 0, silent ? 1 : 0)
    })
  }

  refreshState (): void {
    if (!this.session.alive) return
    const e = engine()
    const out = e.alloc(6 * 8)
    e.exports.h2_stream_state(this.session.pointer, this.number, out)
    const view = e.view()
    for (let i = 0; i < 6; i++) streamState[i] = view.getFloat64(out + i * 8, true)
    e.release(out)
  }

  readStart (): number {
    if (this.destroyed || !this.session.alive) return 0
    this.session.scope(() => {
      this.reading = true
      engine().exports.h2_consume_stream(this.session.pointer, this.number, this.consumedWhilePaused)
      this.consumedWhilePaused = 0
    })
    return 0
  }

  readStop (): number {
    this.reading = false
    return 0
  }

  /** The end of the writable side: the queued data goes, then END_STREAM (or the trailers). */
  shutdown (): number {
    if (this.destroyed || !this.session.alive) return UV_EPIPE
    this.session.scope(() => { this.shutdownData() })
    return 1
  }

  private shutdownData (): void {
    this.writable = false
    if (this.session.alive) engine().exports.h2_resume_data(this.session.pointer, this.number)
  }

  /** Queues `chunks` as DATA; `done` runs once they reached the socket, or with a status below zero when they cannot. */
  write (chunks: readonly Uint8Array[], done: (status: number) => void): number {
    if (!this.writable || this.destroyed || !this.session.alive) return UV_EOF
    return this.session.scope(() => {
      chunks.forEach((data, i) => {
        this.queue.push({ data, ...(i === chunks.length - 1 ? { done } : {}) })
        this.available += data.length
        this.session.tracked += data.length
      })
      if (chunks.length === 0) this.queue.push({ data: new Uint8Array(0), done })
      engine().exports.h2_resume_data(this.session.pointer, this.number)
      return 0
    })
  }

  /** The data provider of nghttp2: up to `length` bytes of the queue into `target`, with the flags that end the stream. */
  read (target: number, length: number, flagsPointer: number): number {
    if (this.firstByteSent === 0) this.firstByteSent = performance.now()
    while (this.queue.length > 0 && this.queue[0]!.data.length === 0) {
      const { done } = this.queue.shift()!
      if (done !== undefined) fromEventLoop(() => { done(0) })
    }
    let amount = 0
    if (this.queue.length > 0) {
      amount = Math.min(this.available, length)
      let at = 0
      while (at < amount) {
        const head = this.queue[0]!
        const take = Math.min(head.data.length, amount - at)
        engine().heap().set(head.data.subarray(0, take), target + at)
        at += take
        if (take === head.data.length) {
          this.queue.shift()
          if (head.done !== undefined) this.session.written.push(head.done)
        } else head.data = head.data.subarray(take)
      }
      this.available -= amount
      this.session.tracked -= amount
      this.bytesWritten += amount
    }
    if (amount === 0 && this.writable) {
      const wants = this.onwantswrite
      if (wants !== undefined) fromEventLoop(() => { wants() })
      if (this.available > 0 || !this.writable) return this.read(target, length, flagsPointer)
      return ERR_DEFERRED
    }
    if (this.available === 0 && !this.writable) {
      const view = engine().view()
      let flags = view.getUint32(flagsPointer, true) | DATA_FLAG_EOF
      if (this.hasTrailers) {
        flags |= DATA_FLAG_NO_END_STREAM
        this.hasTrailers = false
        view.setUint32(flagsPointer, flags, true)
        run(() => callbacks.streamTrailers!.call(this), undefined)
        return amount
      }
      view.setUint32(flagsPointer, flags, true)
    }
    return amount
  }

  startHeaders (category: number): void {
    this.session.tracked -= this.headersLength
    this.headersLength = 0
    this.headers = []
    this.category = category
  }

  addHeader (name: string, value: string, flags: number): boolean {
    if (name === '') return true
    const length = name.length + value.length + 32
    if (!this.session.hasMemory(length) || this.headers.length === this.maxHeaderPairs || this.headersLength + length > this.maxHeaderLength) return false
    if (this.firstHeader === 0) this.firstHeader = performance.now()
    this.headers.push({ name, value, flags })
    this.headersLength += length
    this.session.tracked += length
    return true
  }

  clearHeaders (): void {
    this.session.tracked -= this.headersLength
    this.headersLength = 0
    this.headers = []
  }

  /** The headers received so far as [name, value, ...], with the names sent never-indexed. */
  takeHeaders (): { headers: string[], sensitive: string[] } {
    const headers: string[] = []
    const sensitive: string[] = []
    for (const header of this.headers) {
      headers.push(header.name, header.value)
      if ((header.flags & NV_FLAG_NO_INDEX) !== 0) sensitive.push(header.name)
    }
    this.clearHeaders()
    return { headers, sensitive }
  }

  emitRead (nread: number, data?: Uint8Array): void {
    const onread = this.onread
    if (onread === undefined) return
    fromEventLoop(() => { onread.call(this, nread, data === undefined ? undefined : Buffer.from(data.buffer, data.byteOffset, data.byteLength)) })
  }

  received (id: number, length: number): void {
    if (this.reading) engine().exports.h2_consume_stream(this.session.pointer, id, length)
    else this.consumedWhilePaused += length
  }
}

/** A destroyed stream that nghttp2 still holds: whether all it wrote went, and the code it was closed with. */
interface Leftover { complete: boolean, code: number }

interface Ping { callback: Callback, start: number }

/** The callback of a ping or of settings, run as its resource's, which ends with it. */
function settledIn (frame: object | undefined, callback: Callback): Callback {
  if (resourceId(frame) === undefined) return callback
  return function (this: unknown, ...args: unknown[]) {
    inResource(frame, () => { Reflect.apply(callback, this, args) })
    destroyResource(frame)
  } as Callback
}

export class SessionHandle {
  [owner: symbol]: any
  ondone: (() => void) | null | undefined
  ongracefulclosecomplete: (() => void) | undefined
  chunksSentSinceLastWrite = 0
  private readonly frame = resourceFrame('HTTP2SESSION', this)
  readonly fields: Uint8Array
  readonly maxHeaderPairs: number
  readonly streams = new Map<number, StreamHandle>()
  readonly pendingRst: number[] = []
  readonly headerText = new HeaderText()
  /** Streams destroyed here that nghttp2 still holds open, with what it is to be told when it asks for their data. */
  private readonly left = new Map<number, Leftover>()
  /** The callbacks of the writes that went into the batch on its way to the socket. */
  written: Array<(status: number) => void> = []
  /** Bytes held outside nghttp2: streams, headers, queued data. */
  tracked = 0
  pointer: number
  inScope = false
  private writeScheduled = false
  private sending = false
  private writeInProgress = false
  /** Frames held for a turn because a stream closed while they were gathered, and whether one did. */
  private unwritten: Uint8Array[] = []
  private closedWhileSending = false
  private readingStopped = false
  private closing = false
  private destroyed = false
  private socket: any
  private onSocketData: ((chunk: any) => void) | undefined
  private gracefulClose = false
  /** Whether either end asked for the session to go: what ends it otherwise is nghttp2 finding the protocol broken. */
  private goawaySaid = false
  private rejectedStreams = 0
  private invalidFrames = 0
  private receiveError: string | undefined
  /** The callbacks of the bytes read, one to a turn. Nothing is written while they are being delivered. */
  private readonly turns = new Turns((event) => { this.enter(event) }, () => { this.drained() })
  private receiving = false
  /** Streams nghttp2 closed whose callback still waits for its turn: they no longer count against the peer's limit. */
  private closesWaiting = 0
  private flushTurns: (() => void) | undefined
  /** True until the ticks of callbacks delivered to a socket that is going away have run. */
  ticksOwed = false
  private readonly maxOutstandingPings: number
  private readonly maxOutstandingSettings: number
  private readonly maxMemory: number
  private readonly pings: Ping[] = []
  private readonly pendingSettings: Array<{ callback: Callback, start: number }> = []
  private readonly customLocal: Array<{ id: number, value: number }> = []
  private readonly customRemote: Array<{ id: number, value: number, unset: boolean }> = []
  private readonly number = nextSessionNumber++
  /** What the session's `perf_hooks` entry reports. */
  private readonly startTime = performance.now()
  private bytesRead = 0
  private bytesWritten = 0
  private framesReceived = 0
  framesSent = 0
  private maxConcurrentStreams = 0
  private pingRTT = 0
  private streamAverageDuration = 0
  private streamCount = 0
  private readonly type: 'server' | 'client'

  constructor (type: number) {
    const e = engine()
    const server = type === SESSION_TYPE_SERVER
    this.type = server ? 'server' : 'client'
    const options = e.copyIn(new Uint8Array(optionsBuffer.buffer))
    this.pointer = e.exports.h2_session_new(this.number, server ? 1 : 0, options) >>> 0
    e.release(options)
    if (this.pointer === 0) throw new Error('nghttp2 could not create a session')
    sessions.set(this.number, this)
    const flags = optionsBuffer[OPTION_FLAGS]!
    const given = (index: number): boolean => (flags & (1 << index)) !== 0
    const pairs = given(OPTION_MAX_PAIRS) ? optionsBuffer[OPTION_MAX_PAIRS]! : DEFAULT_MAX_HEADER_PAIRS
    this.maxHeaderPairs = Math.max(pairs, server ? 4 : 1)
    this.maxOutstandingPings = given(OPTION_MAX_PINGS) ? optionsBuffer[OPTION_MAX_PINGS]! : DEFAULT_MAX_OUTSTANDING
    this.maxOutstandingSettings = given(OPTION_MAX_SETTINGS_PENDING) ? optionsBuffer[OPTION_MAX_SETTINGS_PENDING]! : DEFAULT_MAX_OUTSTANDING
    this.maxMemory = given(OPTION_MAX_MEMORY) ? optionsBuffer[OPTION_MAX_MEMORY]! * 1000000 : DEFAULT_MAX_SESSION_MEMORY
    for (let i = 0; i < settingsBuffer[SETTINGS_COUNT + 1]!; i++) {
      this.customRemote.push({ id: settingsBuffer[SETTINGS_COUNT + 2 + i * 2]! & 0xffff, value: 0, unset: true })
    }
    this.fields = new Uint8Array(new ArrayBuffer(kSessionUint8FieldCount))
    new Uint32Array(this.fields.buffer, kSessionMaxInvalidFrames, 1)[0] = 1000
    new Uint32Array(this.fields.buffer, kSessionMaxRejectedStreams, 1)[0] = 100
  }

  /** False once the session is closed for good: nothing more is done with nghttp2's. */
  get alive (): boolean { return this.pointer !== 0 }

  hasMemory (amount: number): boolean {
    return this.tracked + (this.alive ? engine().exports.h2_memory(this.pointer) : 0) + amount <= this.maxMemory
  }

  addStream (stream: StreamHandle): void {
    this.streams.set(stream.id(), stream)
    this.tracked += STREAM_BYTES
    this.streamCount++
    this.maxConcurrentStreams = Math.max(this.maxConcurrentStreams, this.streams.size)
  }

  /** Node's average is the last stream's duration over the number of streams. */
  streamEnded (duration: number): void {
    this.streamAverageDuration = duration / this.streamCount
  }

  private recordStatistics (): void {
    if (!observed('http2')) return
    record('Http2Session', 'http2', this.startTime, performance.now() - this.startTime, {
      bytesWritten: this.bytesWritten,
      bytesRead: this.bytesRead,
      framesReceived: this.framesReceived,
      framesSent: this.framesSent,
      maxConcurrentStreams: this.maxConcurrentStreams,
      pingRTT: this.pingRTT,
      streamAverageDuration: this.streamAverageDuration,
      streamCount: this.streamCount,
      type: this.type
    })
  }

  leave (id: number, leftover: Leftover): void {
    if (!this.alive) return
    const e = engine()
    const out = e.alloc(6 * 8)
    e.exports.h2_stream_state(this.pointer, id, out)
    const state = e.view().getFloat64(out, true)
    e.release(out)
    if (state !== STREAM_STATE_IDLE && state !== STREAM_STATE_CLOSED) this.left.set(id, leftover)
  }

  removeStream (id: number): void {
    if (this.streams.delete(id)) this.tracked -= STREAM_BYTES
  }

  /** Node's Http2Scope: what `fn` submits is written on the next turn of the loop, unless a receive or an outer call writes it. */
  scope<T> (fn: () => T): T {
    if (this.inScope || this.writeScheduled) return fn()
    this.inScope = true
    try {
      return fn()
    } finally {
      this.inScope = false
      if (!this.writeScheduled) this.maybeScheduleWrite()
    }
  }

  private maybeScheduleWrite (): void {
    if (!this.alive || this.destroyed || this.turns.active || !engine().exports.h2_want_write(this.pointer)) return
    this.writeScheduled = true
    setImmediate(() => {
      if (!this.alive || !this.writeScheduled) return
      fromEventLoop(() => { this.sendPendingData() })
    })
  }

  consume (socket: any): void {
    this.socket = socket
    this.onSocketData = (chunk: any) => { this.onData(chunk) }
    socket.on('data', this.onSocketData)
    // What was read reaches the app before what the socket says next.
    this.flushTurns = () => {
      if (!this.turns.pending) return
      this.turns.flush()
      // Delivered without a turn between them, what they queued with nextTick has not run: the socket's end waits for it.
      this.ticksOwed = true
      process.nextTick(() => { this.ticksOwed = false })
    }
    for (const name of ['end', 'error', 'close']) socket.prependListener(name, this.flushTurns)
    // A socket an app paused (or one that was read before) still has to be read.
    if (typeof socket.resume === 'function') socket.resume()
  }

  /** Bytes the socket read. */
  private onData (chunk: any): void {
    if (!this.alive || this.destroyed) return
    const bytes: Uint8Array = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    if (bytes.length === 0) return
    this.bytesRead += bytes.length
    this.scope(() => { this.receiveBytes(bytes) })
    // The next read waits until what this one produced was delivered and answered.
    if (this.turns.active && !this.closing) this.stopReading()
    else this.maybeStopReading()
    this.maybeHangUp()
  }

  /**
   * A session nghttp2 ended by itself reads and writes no more, and no callback says so: its socket is closed. Node 24
   * leaves it open, for as long as the peer cares to.
   */
  private maybeHangUp (): void {
    if (!this.alive || this.closing || this.gracefulClose || this.goawaySaid || this.writeInProgress || this.turns.active) return
    const { h2_want_write: wantWrite, h2_want_read: wantRead } = engine().exports
    if (wantWrite(this.pointer) || wantRead(this.pointer)) return
    const socket = this.socket
    if (socket === undefined || socket.destroyed === true || socket.writableEnded === true) return
    socket.end(() => { socket.destroy() })
  }

  /** A callback of the ported JavaScript, in its turn when a read or an earlier callback is ahead of it. */
  private emit (event: () => void, frame: object | undefined = this.frame): void {
    const inFrame = (): void => { fromEventLoop(() => { inResource(frame, event) }, frame) }
    if (this.receiving || this.turns.pending) this.turns.deliver(inFrame)
    else inFrame()
  }

  /** One queued callback, held back from writing as Node's is inside a receive. */
  private enter (event: () => void): void {
    if (!this.alive || this.destroyed) return
    const held = this.inScope
    this.inScope = true
    try {
      event()
    } finally {
      this.inScope = held
    }
  }

  /** Everything read was delivered: what the callbacks answered is written, and reading goes on. */
  private drained (): void {
    if (!this.alive || this.destroyed) return
    fromEventLoop(() => {
      this.sendPendingData()
      // A close that waited for these callbacks may have nothing left to write that would report it.
      this.maybeNotifyGracefulClose()
      this.resumeReading()
      this.maybeHangUp()
    })
  }

  private receiveBytes (bytes: Uint8Array): void {
    const e = engine()
    const pointer = e.copyIn(bytes)
    this.receiveError = undefined
    let result: number
    this.receiving = true
    try {
      result = e.exports.h2_recv(this.pointer, pointer, bytes.length)
    } finally {
      this.receiving = false
      e.release(pointer)
    }
    if (result >= 0) {
      // Callbacks that were delivered are answered by what drained() writes.
      if (!this.destroyed && this.alive && !this.turns.active) this.sendPendingData()
      return
    }
    const custom = this.receiveError
    this.turns.deliver(() => { run(() => callbacks.error!.call(this, result, custom ?? null), undefined) })
  }

  /** Writes everything nghttp2 has to send to the socket; 1 when a write is already in progress. */
  sendPendingData (): number {
    if (this.destroyed || !this.alive) return 0
    this.writeScheduled = false
    if (this.sending) return 1
    this.sending = true
    const e = engine()
    const chunks = this.unwritten.splice(0)
    this.closedWhileSending = false
    const out = e.alloc(4)
    for (;;) {
      const length = e.exports.h2_send(this.pointer, out)
      if (length <= 0) break
      const at = e.view().getUint32(out, true)
      chunks.push(e.heap().slice(at, at + length))
    }
    e.release(out)
    const socket = this.socket
    if (socket === undefined || socket.destroyed === true || socket.writableEnded === true) {
      this.clearOutgoing(UV_ECANCELED)
      return 0
    }
    // Node runs the ticks of a close before it goes on gathering, so a GOAWAY sent as a response finishes leaves in the
    // same write as its end. Here the write waits for them.
    if (this.closedWhileSending && !this.closing && chunks.length > 0) {
      this.unwritten = chunks
      this.sending = false
      this.writeScheduled = true
      setImmediate(() => {
        if (this.alive && this.writeScheduled) fromEventLoop(() => { this.sendPendingData() })
      })
      return 0
    }
    if (chunks.length === 0) {
      this.clearOutgoing(0)
      return 0
    }
    this.chunksSentSinceLastWrite++
    this.writeInProgress = true
    const view = (chunk: Uint8Array): Buffer => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    // A socket of net's takes the batch as one buffer; any other takes each frame's parts, as Node writes them.
    const parts = typeof socket.setNoDelay === 'function'
      ? [chunks.length === 1 ? view(chunks[0]!) : Buffer.concat(chunks)]
      : chunks.flatMap(frameParts).map(view)
    const size = parts.reduce((sum, part) => sum + part.length, 0)
    this.bytesWritten += size
    let room = true
    let sync = true
    let syncStatus: number | undefined
    const written = (error?: Error | null): void => {
      const status = error === null || error === undefined ? 0 : UV_EPIPE
      if (sync) syncStatus = status
      // A write the socket had room for completed below; only a full one is waited for.
      else if (!room) this.afterWrite(status)
    }
    if (parts.length > 1) socket.cork?.()
    for (const part of parts.slice(0, -1)) socket.write(part)
    room = socket.write(parts.at(-1), written) !== false
    if (parts.length > 1) socket.uncork?.()
    sync = false
    if (room) {
      this.writeInProgress = false
      this.clearOutgoing(0)
      this.maybeNotifyGracefulClose()
      // A pair of streams delivers the peer's answer inside write(), where the write still counts as unfinished.
      this.resumeReading()
    } else if (syncStatus !== undefined) {
      this.afterWrite(syncStatus)
    }
    this.maybeStopReading()
    this.maybeHangUp()
    return 0
  }

  private clearOutgoing (status: number): void {
    this.sending = false
    const finished = this.written.splice(0)
    if (finished.length > 0) {
      const report = (): void => { for (const done of finished) fromEventLoop(() => { done(status < 0 ? status : 0) }) }
      // Node completes a write to a stream that is not a socket on a later turn, so a 'drain' cannot precede its reader.
      if (typeof this.socket?.setNoDelay === 'function') report()
      else setImmediate(report)
    }
    if (this.pendingRst.length > 0) {
      const pending = this.pendingRst.splice(0)
      this.sendPendingData()
      for (const id of pending) this.streams.get(id)?.flushRstStream()
    }
  }

  private afterWrite (status: number): void {
    this.maybeNotifyGracefulClose()
    this.writeInProgress = false
    this.clearOutgoing(status)
    this.resumeReading()
    if (this.destroyed) {
      this.finish()
      return
    }
    if (!this.writeScheduled) this.maybeScheduleWrite()
    this.maybeHangUp()
  }

  private resumeReading (): void {
    if (this.readingStopped && !this.writeInProgress && !this.turns.active && this.alive && engine().exports.h2_want_read(this.pointer)) this.startReading()
  }

  private stopReading (): void {
    this.readingStopped = true
    this.socket?.pause?.()
  }

  private startReading (): void {
    this.readingStopped = false
    this.socket?.resume?.()
  }

  private maybeStopReading (): void {
    if (this.readingStopped || this.closing || !this.alive) return
    if (!engine().exports.h2_want_read(this.pointer) || this.writeInProgress) this.stopReading()
  }

  private maybeNotifyGracefulClose (): void {
    if (!this.gracefulClose || !this.alive) return
    const { h2_want_write: wantWrite, h2_want_read: wantRead } = engine().exports
    if (!wantWrite(this.pointer) && !wantRead(this.pointer)) {
      const notify = this.ongracefulclosecomplete
      if (notify !== undefined) fromEventLoop(() => { notify() })
    }
  }

  private finish (): void {
    const done = this.ondone
    if (done !== null && done !== undefined) fromEventLoop(() => { done() })
    if (this.socket !== undefined) this.startReading()
    setImmediate(() => { this.free(); destroyResource(this.frame) })
  }

  private free (): void {
    if (this.pointer === 0 || this.sending) return
    engine().exports.h2_session_free(this.pointer)
    this.pointer = 0
    sessions.delete(this.number)
  }

  /** Node's Close: GOAWAY when the socket is still open, then nothing more. */
  destroy (code: number, socketClosed: boolean): void {
    if (this.closing || !this.alive) return
    this.closing = true
    if (this.socket !== undefined) this.stopReading()
    if (!socketClosed) {
      engine().exports.h2_terminate(this.pointer, code)
      this.sendPendingData()
    } else if (this.socket !== undefined) {
      this.socket.removeListener('data', this.onSocketData)
    }
    this.destroyed = true
    this.turns.clear()
    this.recordStatistics()
    if (!this.writeInProgress || this.socket === undefined) this.finish()
    for (const ping of this.pings.splice(0)) setImmediate(() => { fromEventLoop(() => { ping.callback(false, 0, undefined) }) })
  }

  hasPendingData (): boolean {
    if (!this.alive) return false
    return this.turns.pending || this.unwritten.length > 0 || engine().exports.h2_want_write(this.pointer) !== 0 || engine().exports.h2_want_read(this.pointer) !== 0
  }

  setGracefulClose (): void { this.gracefulClose = true }

  request (headers: readonly [string, number], options: number, parent: number, weight: number, exclusive: boolean): StreamHandle | number {
    if (!this.alive) return ERR_INVALID_ARGUMENT
    return this.scope(() => {
      const id = withHeaders(headers, (pointer, length, count) => engine().exports.h2_submit_request(
        this.pointer, parent, weight, exclusive ? 1 : 0, pointer, length, count, (options & OPTION_EMPTY_PAYLOAD) !== 0 ? 0 : 1))
      return id > 0 ? new StreamHandle(this, id, 3, options) : id
    })
  }

  goaway (code: number, lastStreamId: number, data: ArrayBufferView | undefined): void {
    if (this.destroyed || !this.alive) return
    this.goawaySaid = true
    this.scope(() => {
      const e = engine()
      const bytes = data === undefined ? new Uint8Array(0) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      const pointer = e.copyIn(bytes)
      e.exports.h2_submit_goaway(this.pointer, lastStreamId, code, pointer, bytes.length)
      e.release(pointer)
    })
  }

  setNextStreamID (id: number): boolean {
    return this.alive && engine().exports.h2_set_next_stream_id(this.pointer, id) >= 0
  }

  setLocalWindowSize (size: number): number {
    return this.alive ? engine().exports.h2_set_local_window_size(this.pointer, size) : ERR_NOMEM
  }

  updateChunksSent (): number { return this.chunksSentSinceLastWrite }

  refreshState (): void {
    if (!this.alive) return
    const e = engine()
    const out = e.alloc(9 * 8)
    e.exports.h2_session_state(this.pointer, out)
    const view = e.view()
    for (let i = 0; i < 9; i++) sessionState[i] = view.getFloat64(out + i * 8, true)
    e.release(out)
  }

  private refreshSettings (read: (session: number, id: number) => number, custom: ReadonlyArray<{ id: number, value: number, unset?: boolean }>): void {
    if (!this.alive) return
    for (const [index, id] of SETTINGS) settingsBuffer[index] = read(this.pointer, id) >>> 0
    let count = 0
    for (const entry of custom.slice(0, MAX_ADDITIONAL_SETTINGS)) {
      if (entry.unset === true) continue
      settingsBuffer[SETTINGS_COUNT + 2 + count * 2] = entry.id
      settingsBuffer[SETTINGS_COUNT + 3 + count * 2] = entry.value
      count++
    }
    settingsBuffer[SETTINGS_COUNT + 1] = count
  }

  localSettings (): void { this.refreshSettings((s, id) => engine().exports.h2_local_setting(s, id), this.customLocal) }
  remoteSettings (): void { this.refreshSettings((s, id) => engine().exports.h2_remote_setting(s, id), this.customRemote) }

  origin (origins: string, count: number): void {
    if (!this.alive) return
    this.scope(() => {
      const e = engine()
      const bytes = Buffer.from(origins, 'latin1')
      const pointer = e.copyIn(bytes)
      e.exports.h2_submit_origin(this.pointer, pointer, bytes.length, count)
      e.release(pointer)
    })
  }

  altsvc (streamId: number, origin: string, value: string): void {
    if (!this.alive) return
    this.scope(() => {
      const e = engine()
      const originBytes = Buffer.from(origin, 'latin1')
      const valueBytes = Buffer.from(value, 'latin1')
      const originPointer = e.copyIn(originBytes)
      const valuePointer = e.copyIn(valueBytes)
      e.exports.h2_submit_altsvc(this.pointer, streamId, originPointer, originBytes.length, valuePointer, valueBytes.length)
      e.release(originPointer)
      e.release(valuePointer)
    })
  }

  ping (payload: ArrayBufferView | undefined, callback: Callback): boolean {
    const start = performance.now()
    if (this.pings.length === this.maxOutstandingPings || !this.alive) {
      fromEventLoop(() => { callback(false, performance.now() - start, undefined) })
      return false
    }
    this.scope(() => {
      const e = engine()
      const data = new Uint8Array(8)
      if (payload === undefined) new DataView(data.buffer).setFloat64(0, start)
      else data.set(new Uint8Array(payload.buffer, payload.byteOffset, 8))
      const pointer = e.copyIn(data)
      e.exports.h2_submit_ping(this.pointer, pointer)
      e.release(pointer)
    })
    const frame = resourceFrame('HTTP2PING', {})
    this.pings.push({ callback: settledIn(frame, callback), start })
    return true
  }

  settings (callback: Callback): boolean {
    const start = performance.now()
    const entries: Array<[number, number]> = []
    const flags = settingsBuffer[SETTINGS_COUNT]!
    for (const [index, id] of SETTINGS) if ((flags & (1 << index)) !== 0) entries.push([id, settingsBuffer[index]!])
    for (let i = 0; i < settingsBuffer[SETTINGS_COUNT + 1]!; i++) {
      entries.push([settingsBuffer[SETTINGS_COUNT + 2 + i * 2]!, settingsBuffer[SETTINGS_COUNT + 3 + i * 2]!])
    }
    if (this.pendingSettings.length === this.maxOutstandingSettings || !this.alive) {
      fromEventLoop(() => { callback(false, performance.now() - start) })
      return false
    }
    this.pendingSettings.push({ callback: settledIn(resourceFrame('HTTP2SETTINGS', {}), callback), start })
    this.scope(() => {
      for (const [id, value] of entries) {
        if (id < SETTINGS_COUNT) continue
        const held = this.customLocal.find((entry) => entry.id === id)
        if (held !== undefined) held.value = value
        else if (this.customLocal.length < MAX_ADDITIONAL_SETTINGS) this.customLocal.push({ id, value })
      }
      const e = engine()
      const pairs = new Uint32Array(entries.length * 2)
      entries.forEach(([id, value], i) => { pairs[i * 2] = id; pairs[i * 2 + 1] = value })
      const pointer = e.copyIn(new Uint8Array(pairs.buffer))
      e.exports.h2_submit_settings(this.pointer, pointer, entries.length)
      e.release(pointer)
    })
    return true
  }

  // What nghttp2 reports, forwarded by the engine's imports.

  onBeginHeaders (id: number, category: number): number {
    const stream = this.streams.get(id)
    if (stream !== undefined) {
      if (!stream.destroyed) stream.startHeaders(category)
      return 0
    }
    const max = engine().exports.h2_local_setting(this.pointer, 3) >>> 0
    if (this.streams.size - this.closesWaiting < max && this.hasMemory(STREAM_BYTES)) {
      this.rejectedStreams = 0
      new StreamHandle(this, id, category)
      return 0
    }
    if (this.rejectedStreams++ > new Uint32Array(this.fields.buffer, kSessionMaxRejectedStreams, 1)[0]!) return ERR_CALLBACK_FAILURE
    engine().exports.h2_submit_rst_stream(this.pointer, id, ENHANCE_YOUR_CALM)
    return ERR_TEMPORAL_CALLBACK_FAILURE
  }

  onHeader (id: number, name: string, value: string, flags: number): number {
    const stream = this.streams.get(id)
    if (stream === undefined) return ERR_TEMPORAL_CALLBACK_FAILURE
    if (!stream.destroyed && !stream.addHeader(name, value, flags)) {
      stream.rstStream(ENHANCE_YOUR_CALM)
      return ERR_TEMPORAL_CALLBACK_FAILURE
    }
    return 0
  }

  private tooManyInvalid (): boolean {
    if (this.invalidFrames++ <= new Uint32Array(this.fields.buffer, kSessionMaxInvalidFrames, 1)[0]!) return false
    this.receiveError = 'ERR_HTTP2_TOO_MANY_INVALID_FRAMES'
    return true
  }

  /** Nonzero ends the session with an error. */
  onFrameReceive (type: number, flags: number, id: number, length: number): number {
    const stream = this.streams.get(id)
    this.framesReceived++
    if (type === FRAME_DATA) {
      if (stream !== undefined && !stream.destroyed && (flags & FLAG_END_STREAM) !== 0) this.emit(() => { stream.emitRead(UV_EOF) }, stream.frame)
      else if (length === 0 && this.tooManyInvalid()) return 1
      return 0
    }
    if ((type === FRAME_HEADERS || type === FRAME_PUSH_PROMISE) && stream !== undefined && !stream.destroyed) {
      const { headers, sensitive } = stream.takeHeaders()
      const { category } = stream
      this.emit(() => {
        if (!stream.destroyed) run(() => callbacks.headers!.call(this, stream, id, category, flags, headers, sensitive), undefined)
      }, stream.frame)
    }
    return 0
  }

  onGoaway (code: number, lastStreamId: number, data: Buffer | undefined): void {
    this.goawaySaid = true
    this.emit(() => { run(() => callbacks.goaway!.call(this, code, lastStreamId, data), undefined) })
  }

  onPing (ack: boolean, payload: Buffer): void {
    if (ack) {
      // In nanoseconds, as Node records it.
      const sent = this.pings[0]?.start
      if (sent !== undefined) this.pingRTT = Math.round((performance.now() - sent) * 1e6)
      this.emit(() => {
        const ping = this.pings.shift()
        if (ping === undefined) run(() => callbacks.error!.call(this, ERR_PROTO, null), undefined)
        else fromEventLoop(() => { ping.callback(true, performance.now() - ping.start, payload) })
      })
      return
    }
    if ((this.fields[kBitfield]! & STATE_HAS_PING_LISTENERS) !== 0) this.emit(() => { run(() => callbacks.ping!.call(this, payload), undefined) })
  }

  onSettings (ack: boolean, pairs: Array<[number, number]>): void {
    if (!ack) {
      this.fields[kBitfield] = this.fields[kBitfield]! & ~STATE_REMOTE_SETTINGS_UP_TO_DATE
      for (const [id, value] of pairs) {
        if (id < SETTINGS_COUNT) continue
        const held = this.customRemote.find((entry) => entry.id === id)
        if (held !== undefined) { held.value = value; held.unset = false }
      }
      if ((this.fields[kBitfield]! & STATE_HAS_REMOTE_SETTINGS_LISTENERS) !== 0) {
        this.emit(() => { run(() => callbacks.settings!.call(this), undefined) })
      }
      return
    }
    this.emit(() => {
      const pending = this.pendingSettings.shift()
      if (pending === undefined) run(() => callbacks.error!.call(this, ERR_PROTO, null), undefined)
      else fromEventLoop(() => { pending.callback(true, performance.now() - pending.start) })
    })
  }

  onPriority (id: number, parent: number, weight: number, exclusive: boolean): void {
    if (this.fields[kSessionPriorityListenerCount] === 0) return
    this.emit(() => { run(() => callbacks.priority!.call(this, id, parent, weight, exclusive), undefined) })
  }

  onAltSvc (id: number, origin: string, value: string): void {
    if ((this.fields[kBitfield]! & STATE_HAS_ALTSVC_LISTENERS) === 0) return
    this.emit(() => { run(() => callbacks.altsvc!.call(this, id, origin, value), undefined) })
  }

  onOrigin (origins: string[]): void {
    this.emit(() => { run(() => callbacks.origin!.call(this, origins), undefined) })
  }

  onInvalidFrame (code: number): number {
    if (this.tooManyInvalid()) return 1
    if (code < ERR_FATAL || code === ERR_STREAM_CLOSED || code === ERR_PROTO) {
      this.emit(() => { run(() => callbacks.error!.call(this, code, null), undefined) })
    }
    return 0
  }

  onFrameNotSent (id: number, type: number, code: number): void {
    if (code === ERR_SESSION_CLOSING || code === ERR_STREAM_CLOSED || code === ERR_STREAM_CLOSING) {
      const stream = this.streams.get(id)
      if (stream !== undefined && !stream.destroyed) stream.clearHeaders()
      if (type !== FRAME_GOAWAY) return
    }
    this.emit(() => { run(() => callbacks.frameError!.call(this, id, type, translateError(code)), undefined) })
  }

  onStreamClose (id: number, code: number): void {
    this.left.delete(id)
    const stream = this.streams.get(id)
    if (stream === undefined || stream.destroyed) return
    const close = (): void => {
      if (stream.destroyed) return
      const answer = run(() => callbacks.streamClose!.call(stream, code), false as unknown)
      if (answer === false || answer === undefined) stream.destroy()
    }
    // A reset the app asked for closes at once, and drops what still waits for the stream, as nghttp2 would.
    if (!this.receiving && (code !== 0 || !this.turns.pending)) {
      if (this.sending) this.closedWhileSending = true
      close()
      return
    }
    this.closesWaiting++
    this.turns.deliver(() => {
      this.closesWaiting--
      fromEventLoop(close, stream.frame)
    })
  }

  onDataChunk (id: number, data: Uint8Array): void {
    const stream = this.streams.get(id)
    if (stream === undefined || stream.destroyed) return
    stream.countReceived(data.length)
    // The window opens again as the chunk is delivered, so what waits for its turn still counts against it.
    this.emit(() => {
      if (stream.destroyed) return
      stream.emitRead(data.length, data)
      stream.received(id, data.length)
    }, stream.frame)
  }

  onError (code: number): void {
    if (code === ERR_SETTINGS_EXPECTED) this.emit(() => { run(() => callbacks.error!.call(this, ERR_PROTO, null), undefined) })
  }

  dataRead (id: number, target: number, length: number, flags: number): number {
    const stream = this.streams.get(id)
    if (stream !== undefined) return stream.read(target, length, flags)
    // A read of no bytes that ends nothing is taken for an empty frame and asked for again, without end.
    const left = this.left.get(id)
    engine().exports.h2_submit_rst_stream(this.pointer, id, left?.complete === true ? left.code : left?.code || CANCEL)
    if (left?.complete !== true) return ERR_DEFERRED
    const view = engine().view()
    view.setUint32(flags, view.getUint32(flags, true) | DATA_FLAG_EOF, true)
    return 0
  }
}

/** The HTTP/2 error code Node reports for an nghttp2 library error. */
function translateError (code: number): number {
  switch (code) {
    case ERR_STREAM_CLOSED: return 5
    case -523: return 9
    case -522: return 6
    case -524: return 3
    case -533: return 7
    case ERR_PROTO:
    case -531:
    case -532: return 1
    default: return 2
  }
}

const session = (user: number): SessionHandle => sessions.get(user)!

setNghttp2Host({
  on_begin_headers: (user, id, category) => session(user!).onBeginHeaders(id!, category!),
  on_header: (user, id, name, nameLength, value, valueLength, flags) => {
    const e = engine()
    const held = session(user!)
    const read = (pointer: number, length: number): string => e.latin1(pointer, length)
    return held.onHeader(id!, held.headerText.read(e.heap(), name!, nameLength!, read), held.headerText.read(e.heap(), value!, valueLength!, read), flags!)
  },
  on_frame_recv: (user, type, flags, id, length) => session(user!).onFrameReceive(type!, flags!, id!, length!),
  on_goaway: (user, code, last, data, length) => {
    session(user!).onGoaway(code! >>> 0, last!, length! > 0 ? Buffer.from(engine().bytes(data!, length!)) : undefined)
    return undefined
  },
  on_ping: (user, ack, payload) => { session(user!).onPing(ack !== 0, Buffer.from(engine().bytes(payload!, 8).buffer)); return undefined },
  on_settings: (user, ack, pairs, count) => {
    const view = engine().view()
    const read: Array<[number, number]> = []
    for (let i = 0; i < count!; i++) read.push([view.getUint32(pairs! + i * 8, true), view.getUint32(pairs! + i * 8 + 4, true)])
    session(user!).onSettings(ack !== 0, read)
    return undefined
  },
  on_priority: (user, id, parent, weight, exclusive) => { session(user!).onPriority(id!, parent!, weight!, exclusive !== 0); return undefined },
  on_altsvc: (user, id, origin, originLength, value, valueLength) => {
    session(user!).onAltSvc(id!, engine().latin1(origin!, originLength!), engine().latin1(value!, valueLength!))
    return undefined
  },
  on_origin: (user, pairs, count) => {
    const e = engine()
    const view = e.view()
    const origins: string[] = []
    for (let i = 0; i < count!; i++) origins.push(e.latin1(view.getUint32(pairs! + i * 8, true), view.getUint32(pairs! + i * 8 + 4, true)))
    session(user!).onOrigin(origins)
    return undefined
  },
  on_invalid_frame: (user, code) => session(user!).onInvalidFrame(code!),
  on_frame_not_send: (user, id, type, code) => { session(user!).onFrameNotSent(id!, type!, code!); return undefined },
  on_frame_send: (user) => { session(user!).framesSent++; return undefined },
  on_stream_close: (user, id, code) => { session(user!).onStreamClose(id!, code! >>> 0); return undefined },
  on_data_chunk: (user, id, data, length) => { session(user!).onDataChunk(id!, engine().bytes(data!, length!)); return undefined },
  on_error: (user, code) => { session(user!).onError(code!); return undefined },
  data_read: (user, id, target, length, flags) => session(user!).dataRead(id!, target!, length!, flags!)
})

const errorCodeNames: string[] = [
  'NGHTTP2_NO_ERROR', 'NGHTTP2_PROTOCOL_ERROR', 'NGHTTP2_INTERNAL_ERROR', 'NGHTTP2_FLOW_CONTROL_ERROR', 'NGHTTP2_SETTINGS_TIMEOUT',
  'NGHTTP2_STREAM_CLOSED', 'NGHTTP2_FRAME_SIZE_ERROR', 'NGHTTP2_REFUSED_STREAM', 'NGHTTP2_CANCEL', 'NGHTTP2_COMPRESSION_ERROR',
  'NGHTTP2_CONNECT_ERROR', 'NGHTTP2_ENHANCE_YOUR_CALM', 'NGHTTP2_INADEQUATE_SECURITY', 'NGHTTP2_HTTP_1_1_REQUIRED'
]

export class ShutdownWrap {
  oncomplete: ((this: ShutdownWrap, status: number) => void) | undefined
  callback: (() => void) | undefined
  handle: StreamHandle | undefined
}

export const binding = {
  /** The public constants, and those Node keeps hidden that core.js reads. */
  constants: {
    ...constantsFile.constants,
    NGHTTP2_HCAT_REQUEST: 0,
    NGHTTP2_HCAT_RESPONSE: 1,
    NGHTTP2_HCAT_PUSH_RESPONSE: 2,
    NGHTTP2_HCAT_HEADERS: 3,
    NGHTTP2_NV_FLAG_NONE: 0,
    NGHTTP2_NV_FLAG_NO_INDEX: NV_FLAG_NO_INDEX,
    NGHTTP2_ERR_DEFERRED: ERR_DEFERRED,
    NGHTTP2_ERR_STREAM_ID_NOT_AVAILABLE: -509,
    NGHTTP2_ERR_INVALID_ARGUMENT: ERR_INVALID_ARGUMENT,
    NGHTTP2_ERR_STREAM_CLOSED: ERR_STREAM_CLOSED,
    NGHTTP2_ERR_NOMEM: ERR_NOMEM,
    STREAM_OPTION_EMPTY_PAYLOAD: OPTION_EMPTY_PAYLOAD,
    STREAM_OPTION_GET_TRAILERS: OPTION_GET_TRAILERS
  },
  nameForErrorCode: errorCodeNames,
  kBitfield,
  kSessionPriorityListenerCount,
  kSessionFrameErrorListenerCount,
  kSessionMaxInvalidFrames,
  kSessionMaxRejectedStreams,
  kSessionUint8FieldCount,
  kSessionHasRemoteSettingsListeners: 0,
  kSessionRemoteSettingsIsUpToDate: 1,
  kSessionHasPingListeners: 2,
  kSessionHasAltsvcListeners: 3,
  settingsBuffer,
  optionsBuffer,
  sessionState,
  streamState,
  Http2Session: SessionHandle,
  refreshDefaultSettings (): void {
    let flags = 0
    for (const [index] of SETTINGS) { settingsBuffer[index] = DEFAULT_SETTINGS[index]!; flags |= 1 << index }
    settingsBuffer[SETTINGS_COUNT] = flags
    settingsBuffer[SETTINGS_COUNT + 1] = 0
  },
  nghttp2ErrorString (code: number): string {
    return engine().text(engine().exports.h2_strerror(code) >>> 0)
  },
  setCallbackFunctions (...functions: Callback[]): void {
    const names = ['error', 'priority', 'settings', 'ping', 'headers', 'frameError', 'goaway', 'altsvc', 'origin', 'streamTrailers', 'streamClose']
    names.forEach((name, i) => { callbacks[name] = functions[i]! })
  }
}

Object.defineProperty(SessionHandle, 'name', { value: 'Http2Session' })
Object.defineProperty(StreamHandle, 'name', { value: 'Http2Stream' })
