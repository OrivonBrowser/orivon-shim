// Node's `ZlibBase`: the stream class every zlib-style stream (deflate, brotli, zstd) stands on, ported from
// Node 24.11.1's lib/zlib.js. It is a function constructor over the page's `stream` Transform, as Node's is, so a
// class that `extends` it and one that `Reflect.apply`s it both work. It knows nothing of any codec: it drives a
// handle that has Node's binding surface, so each codec supplies its handle and its own options.
//
// The handle contract (Node's `ZCtx`): `write(flushFlag, input, inOff, inLen, out, outOff, outLen)` does the work and
// later calls the stream's `processCallback` with `this` the handle; `writeSync` does the same and returns once the
// work is done; both leave the unused output and input counts in the stream's `_writeState` (a `Uint32Array(2)` the
// codec's constructor makes and hands both to the handle and to `this._writeState` before calling `ZlibBase`);
// `reset()` and `close()`; and `onerror(message, errno, code)`, which `ZlibBase` sets and the handle calls on a
// failure. `processCallback` is what a codec passes its handle as the completion callback.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { Buffer } from 'buffer'
import { finished, Transform } from 'stream'
import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

/** Node's `buffer.kMaxLength` (2^53 - 1), the largest `maxOutputLength` a stream accepts. */
const kMaxLength = Number.MAX_SAFE_INTEGER

/** Node's `zlib.constants` values that the stream class itself reads: the flush levels and the stream modes. */
const Z_NO_FLUSH = 0
const Z_PARTIAL_FLUSH = 1
const Z_SYNC_FLUSH = 2
const Z_FULL_FLUSH = 3
const Z_FINISH = 4
const Z_BLOCK = 5
const Z_MIN_CHUNK = 64
const Z_DEFAULT_CHUNK = 16 * 1024
const DEFLATE = 1
const BROTLI_DECODE = 8
const BROTLI_ENCODE = 9
const ZSTD_COMPRESS = 10
const ZSTD_DECOMPRESS = 11
const BROTLI_OPERATION_PROCESS = 0
const BROTLI_OPERATION_EMIT_METADATA = 3
const ZSTD_E_CONTINUE = 0
const ZSTD_E_END = 2

/** The key that ties a handle to the stream that owns it (Node's `owner_symbol`). */
export const ownerSymbol: unique symbol = Symbol('owner_symbol')

/** The mark on the zero-length buffers that carry a flush through `write()` (Node's `kFlushFlag`). */
const kFlushFlag = Symbol('kFlushFlag')
/** Where a handle's failure is kept so a synchronous run can throw it (Node's `kError`). */
const kError = Symbol('kError')

/** What a codec's handle answers: the surface of Node's `ZCtx`. */
export interface ZlibHandle {
  [ownerSymbol]?: ZlibBaseStream | undefined
  onerror?: ((this: ZlibHandle, message: string, errno: number, code: string) => void) | undefined
  /** The input of the write in flight, held for `processCallback` to resubmit while output space runs out. */
  buffer: Uint8Array | null
  /** The completion callback of the write in flight. */
  cb: ((error?: Error | null) => void) | undefined
  availOutBefore: number
  availInBefore: number
  inOff: number
  flushFlag: number
  write: (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number) => void
  writeSync: (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number) => void
  reset: () => void
  close: () => void
}

/** The flush levels a stream class takes by default, and the one `flush()` uses. */
export interface ZlibDefaultFlush {
  readonly flush: number
  readonly finishFlush: number
  readonly fullFlush: number
}

/** The options `ZlibBase` reads; a codec reads its own beside them. */
export interface ZlibBaseOptions {
  chunkSize?: unknown
  flush?: unknown
  finishFlush?: unknown
  maxOutputLength?: unknown
  info?: boolean
  rejectGarbageAfterEnd?: boolean
  encoding?: unknown
  objectMode?: unknown
  writableObjectMode?: unknown
  [key: string]: unknown
}

type Callback = (error?: Error | null) => void

/** The part of a Transform the class uses, plus the fields it adds. */
export interface ZlibBaseStream {
  _handle: ZlibHandle | null
  _writeState: Uint32Array
  _outBuffer: Uint8Array
  _outOffset: number
  _chunkSize: number
  _defaultFlushFlag: number
  _finishFlushFlag: number
  _defaultFullFlushFlag: number
  _info: boolean | undefined
  _maxOutputLength: number
  _rejectGarbageAfterEnd: boolean
  [kError]: Error | null
  bytesWritten: number
  readonly _closed: boolean
  readonly destroyed: boolean
  readonly writableLength: number
  readonly writableEnded?: boolean | undefined
  readonly writableFinished?: boolean | undefined
  _writableState?: { ending?: boolean, finished?: boolean } | undefined
  _read: (size?: number) => void
  write: (chunk: unknown, encoding?: unknown, callback?: Callback) => boolean
  end: (chunk?: unknown) => this
  push: (chunk: unknown) => boolean
  destroy: (error?: Error | null) => this
  on: (event: string, listener: (...args: any[]) => void) => this
  once: (event: string, listener: (...args: any[]) => void) => this
  removeAllListeners: (event?: string) => this
  reset: () => void
  flush: (kind?: number | Callback, callback?: Callback) => void
  close: (callback?: Callback) => void
  _transform: (chunk: Uint8Array, encoding: string, callback: Callback) => void
  _processChunk: (chunk: Uint8Array, flushFlag: number, callback?: Callback) => Uint8Array | undefined
  // The fields `zlibBuffer` puts on its engine.
  buffers?: Uint8Array[] | null | undefined
  nread?: number | undefined
  cb?: ((error: Error | null, result?: Uint8Array | { buffer: Uint8Array, engine: ZlibBaseStream }) => void) | undefined
}

export interface ZlibBaseConstructor {
  new (opts: ZlibBaseOptions | undefined, mode: number, handle: ZlibHandle, defaults: ZlibDefaultFlush): ZlibBaseStream
  (this: ZlibBaseStream, opts: ZlibBaseOptions | undefined, mode: number, handle: ZlibHandle, defaults: ZlibDefaultFlush): void
  readonly prototype: ZlibBaseStream
}

const INTERNAL_ASSERTION_TAIL = '\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\n' +
  'Please open an issue with this stack trace at https://github.com/nodejs/node/issues\n'

/** Node's `assert` of `internal/assert`: a failure is an `ERR_INTERNAL_ASSERTION` with Node's wording. */
function assertInternal (value: unknown, message: string): asserts value {
  if (!value) throw codedError(Error, 'ERR_INTERNAL_ASSERTION', `${message}${INTERNAL_ASSERTION_TAIL}`)
}

/**
 * `Buffer.allocUnsafe` as Node's: the range check on the size is Node's, and the memory comes from the engine's own
 * allocation (`new Uint8Array`), so a size it cannot give is the engine's `RangeError`, where the page's `buffer` package
 * words that refusal its own way.
 */
function allocateOutput (size: number): Uint8Array {
  if (size > kMaxLength) throw outOfRangeError('size', `>= 0 && <= ${kMaxLength}`, size)
  return Buffer.from(new Uint8Array(size).buffer)
}

/** `ArrayBuffer` or `SharedArrayBuffer`, whichever realm made it. */
export function isAnyArrayBuffer (value: unknown): value is ArrayBuffer | SharedArrayBuffer {
  const tag = Object.prototype.toString.call(value)
  return tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]'
}

/** Node's `validateFiniteNumber`: false for `undefined` and `NaN` (the caller's default applies), true for a finite number, a throw for the rest. */
function validateFiniteNumber (value: unknown, name: string, option = true): value is number {
  if (value === undefined) return false
  if (Number.isFinite(value)) return true
  if (Number.isNaN(value)) return false
  if (typeof value !== 'number') throw option ? invalidOption(name, 'of type number', value) : invalidArgType(name, 'of type number', value)
  throw outOfRangeError(option ? `options.${name}` : name, 'a finite number', value)
}

/** Node's `checkRangesOrGetDefault`, for an `options.<name>` property, or with `option` false for an argument called `<name>`. */
export function checkRangesOrGetDefault (value: unknown, name: string, lower: number, upper: number, defaultValue: number, option = true): number {
  if (!validateFiniteNumber(value, name, option)) return defaultValue
  if (value < lower || value > upper) throw outOfRangeError(option ? `options.${name}` : name, `>= ${lower} and <= ${upper}`, value)
  return value
}

/** The input of a one-shot call as bytes: a string is encoded, an ArrayBuffer wrapped, a view kept; anything else is Node's `ERR_INVALID_ARG_TYPE`. */
function oneShotInput (buffer: unknown): Uint8Array {
  if (typeof buffer === 'string') return Buffer.from(buffer)
  if (ArrayBuffer.isView(buffer)) return buffer as Uint8Array
  if (isAnyArrayBuffer(buffer)) return Buffer.from(buffer as ArrayBuffer)
  throw invalidArgType('buffer', 'of type string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer', buffer)
}

function zlibBufferOnData (this: ZlibBaseStream, chunk: Uint8Array): void {
  if (this.buffers === null || this.buffers === undefined) this.buffers = [chunk]
  else this.buffers.push(chunk)
  this.nread = (this.nread ?? 0) + chunk.length
  if (this.nread > this._maxOutputLength) {
    this.close()
    this.removeAllListeners('end')
    this.cb?.(bufferTooLarge(this._maxOutputLength))
  }
}

function zlibBufferOnError (this: ZlibBaseStream, error: Error): void {
  this.removeAllListeners('end')
  this.cb?.(error)
}

function zlibBufferOnEnd (this: ZlibBaseStream): void {
  let buf: Uint8Array
  if (this.nread === 0 || this.buffers === null || this.buffers === undefined) buf = Buffer.alloc(0)
  else buf = this.buffers.length === 1 ? this.buffers[0]! : Buffer.concat(this.buffers, this.nread)
  this.close()
  if (this._info === true) this.cb?.(null, { buffer: buf, engine: this })
  else this.cb?.(null, buf)
}

function bufferTooLarge (limit: number): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_BUFFER_TOO_LARGE', `Cannot create a Buffer larger than ${limit} bytes`)
}

/** `zlib.brotliCompress(buffer, options, callback)` and its kin: the stream is fed the input at once and collects what it pushes. */
export function zlibBuffer (engine: ZlibBaseStream, buffer: unknown, callback: unknown): void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
  let input = buffer
  // Streams do not take non-Uint8Array views: a Buffer over the same memory stands in.
  if (ArrayBuffer.isView(input) && Object.prototype.toString.call(input) !== '[object Uint8Array]') {
    input = Buffer.from(input.buffer as ArrayBuffer, input.byteOffset, input.byteLength)
  } else if (isAnyArrayBuffer(input)) {
    input = Buffer.from(input as ArrayBuffer)
  }
  // `end(undefined)` and `end(null)` end the stream with no data; any other input that is no bytes is the stream's own refusal.
  if (input !== undefined && input !== null && typeof input !== 'string' && !ArrayBuffer.isView(input)) {
    throw invalidArgType('chunk', 'of type string or an instance of Buffer, TypedArray, or DataView', input)
  }
  engine.buffers = null
  engine.nread = 0
  engine.cb = callback as ZlibBaseStream['cb']
  engine.on('data', zlibBufferOnData)
  engine.on('error', zlibBufferOnError)
  engine.on('end', zlibBufferOnEnd)
  engine.end(input)
}

/** `zlib.brotliCompressSync(buffer, options)` and its kin. */
export function zlibBufferSync (engine: ZlibBaseStream, buffer: unknown): Uint8Array | { buffer: Uint8Array, engine: ZlibBaseStream } {
  const input = oneShotInput(buffer)
  const output = processChunkSync(engine, input, engine._finishFlushFlag)
  if (engine._info === true) return { buffer: output, engine }
  return output
}

/** The handle's `onerror`: the stream is destroyed with Node's error shape, and the error kept for a synchronous run to throw. */
function zlibOnError (this: ZlibHandle, message: string, errno: number, code: string): void {
  const self = this[ownerSymbol]
  if (self === undefined) return
  // There is no way to cleanly recover. Continuing only obscures problems.
  const error = Object.assign(new Error(message), { errno, code })
  self.destroy(error)
  self[kError] = error
}

// [lowest, highest] flush level a stream may be given, by codec family: zlib, Brotli, Zstd.
const FLUSH_BOUND = [
  [Z_NO_FLUSH, Z_BLOCK],
  [BROTLI_OPERATION_PROCESS, BROTLI_OPERATION_EMIT_METADATA],
  [ZSTD_E_CONTINUE, ZSTD_E_END]
] as const

/**
 * The base class for all zlib-style streams (Node's `ZlibBase`). `this._writeState` must already be set by the
 * codec's constructor, which has handed the same array to its handle.
 */
function ZlibBaseImpl (this: ZlibBaseStream, opts: ZlibBaseOptions | undefined, mode: number, handle: ZlibHandle, defaults: ZlibDefaultFlush): void {
  let { flush, finishFlush } = defaults
  let chunkSize = Z_DEFAULT_CHUNK
  let maxOutputLength = kMaxLength
  // The class is not exported to user land, the mode should only be passed in by a codec.
  assertInternal(typeof mode === 'number', 'typeof mode === \'number\'')
  assertInternal(mode >= DEFLATE && mode <= ZSTD_DECOMPRESS, 'mode >= DEFLATE && mode <= ZSTD_DECOMPRESS')

  let bounds: readonly [number, number] = FLUSH_BOUND[0]
  if (mode === BROTLI_ENCODE || mode === BROTLI_DECODE) bounds = FLUSH_BOUND[1]
  else if (mode === ZSTD_COMPRESS || mode === ZSTD_DECOMPRESS) bounds = FLUSH_BOUND[2]

  let options = opts
  if (options) {
    const requested = options.chunkSize
    if (!validateFiniteNumber(requested, 'chunkSize')) {
      chunkSize = Z_DEFAULT_CHUNK
    } else if (requested < Z_MIN_CHUNK) {
      throw outOfRangeError('options.chunkSize', `>= ${Z_MIN_CHUNK}`, requested)
    } else {
      chunkSize = requested
    }

    flush = checkRangesOrGetDefault(options.flush, 'flush', bounds[0], bounds[1], flush)
    finishFlush = checkRangesOrGetDefault(options.finishFlush, 'finishFlush', bounds[0], bounds[1], finishFlush)
    maxOutputLength = checkRangesOrGetDefault(options.maxOutputLength, 'maxOutputLength', 1, kMaxLength, kMaxLength)

    // A stream of bytes whatever the caller asked: the output is Buffers, the input is bytes.
    if (options.encoding || options.objectMode || options.writableObjectMode) {
      options = { ...options, encoding: null, objectMode: false, writableObjectMode: false }
    }
  }

  Reflect.apply(Transform as unknown as (...args: unknown[]) => void, this, [{ autoDestroy: true, ...options }])
  this[kError] = null
  this.bytesWritten = 0
  this._handle = handle
  handle[ownerSymbol] = this
  // Used by processCallback() and zlibOnError()
  handle.onerror = zlibOnError
  this._outBuffer = allocateOutput(chunkSize)
  this._outOffset = 0

  this._chunkSize = chunkSize
  this._defaultFlushFlag = flush
  this._finishFlushFlag = finishFlush
  this._defaultFullFlushFlag = defaults.fullFlush
  this._info = options?.info
  this._maxOutputLength = maxOutputLength

  this._rejectGarbageAfterEnd = options?.rejectGarbageAfterEnd === true
}

// The function is `ZlibBaseImpl` here only because `ZlibBase` is the name of its typed export.
Object.defineProperty(ZlibBaseImpl, 'name', { value: 'ZlibBase', configurable: true })
export const ZlibBase = ZlibBaseImpl as unknown as ZlibBaseConstructor
Object.setPrototypeOf(ZlibBaseImpl.prototype, Transform.prototype)
Object.setPrototypeOf(ZlibBaseImpl, Transform)

const proto = ZlibBase.prototype as unknown as Record<string, unknown>

// orivon:locked-global -- the prototype of a class this module defines, never a page global; Node defines `_closed` as a getter with no setter
Object.defineProperty(ZlibBase.prototype, '_closed', {
  configurable: true,
  enumerable: true,
  get (this: ZlibBaseStream) { return !this._handle }
})

proto.reset = function (this: ZlibBaseStream): void {
  assertInternal(this._handle, 'zlib binding closed')
  return this._handle.reset()
}

/** The Transform's flush step, called when the last chunk has been written. */
proto._flush = function (this: ZlibBaseStream, callback: Callback): void {
  this._transform(Buffer.alloc(0), '', callback)
}

/** Forces the Transform's own compatible behaviour: the final flush runs in `_flush`. */
proto._final = function (callback: Callback): void {
  callback()
}

// If a flush is scheduled while another flush is still pending, a way to figure out which one is the "stronger" is
// needed; this is used to choose the flush level of the last chunk. Roughly:
// Z_NO_FLUSH < Z_BLOCK < Z_PARTIAL_FLUSH < Z_SYNC_FLUSH < Z_FULL_FLUSH < Z_FINISH
const flushiness: number[] = []
const kFlushFlagList = [Z_NO_FLUSH, Z_BLOCK, Z_PARTIAL_FLUSH, Z_SYNC_FLUSH, Z_FULL_FLUSH, Z_FINISH]
for (let i = 0; i < kFlushFlagList.length; i++) flushiness[kFlushFlagList[i]!] = i

function maxFlush (a: number, b: number): number {
  return flushiness[a]! > flushiness[b]! ? a : b
}

/** The Buffer class the page's `stream` hands to `_transform`, found by writing a string to a probe stream: a bundle gives the stream package and this module one class, but a stream package loaded on its own (a test) may have its own, and it replaces a chunk of any other class with a copy that has lost the mark a flush carries. */
let streamBufferClass: { from: (buffer: ArrayBuffer) => Uint8Array } | undefined
function streamBuffer (): NonNullable<typeof streamBufferClass> {
  if (streamBufferClass === undefined) {
    let found: unknown
    const probe = new (Transform as unknown as new (options: object) => { write: (chunk: string) => void, destroy: () => void })({
      transform (chunk: { constructor: unknown }, _encoding: string, callback: () => void) {
        found = chunk.constructor
        callback()
      }
    })
    probe.write('x')
    probe.destroy()
    streamBufferClass = (typeof found === 'function' && typeof (found as { from?: unknown }).from === 'function' ? found : Buffer) as NonNullable<typeof streamBufferClass>
  }
  return streamBufferClass
}

// The zero-length buffers `flush()` writes to put a flush into the write sequence, made on first use, one per level.
const kFlushBuffers: Array<(Uint8Array & { [kFlushFlag]?: number }) | undefined> = []
function flushBuffer (level: unknown): Uint8Array | undefined {
  if (typeof level !== 'number' || !kFlushFlagList.includes(level)) return undefined
  let marker = kFlushBuffers[level]
  if (marker === undefined) {
    marker = streamBuffer().from(new ArrayBuffer(0)) as Uint8Array & { [kFlushFlag]?: number }
    marker[kFlushFlag] = level
    kFlushBuffers[level] = marker
  }
  return marker
}

proto.flush = function (this: ZlibBaseStream, kind?: number | Callback, callback?: Callback): void {
  let level = kind
  let done = callback
  if (typeof level === 'function' || (level === undefined && !done)) {
    done = level as Callback | undefined
    level = this._defaultFullFlushFlag
  }

  if (isWritableFinished(this)) {
    if (done !== undefined) process.nextTick(done)
  } else if (isWritableEnded(this)) {
    if (done !== undefined) this.once('end', done)
  } else {
    this.write(flushBuffer(level), '', done)
  }
}

/** The stream's `writableEnded`, from the state when the page's `stream` has no getter for it. */
function isWritableEnded (stream: ZlibBaseStream): boolean {
  return stream.writableEnded ?? stream._writableState?.ending === true
}

/** The stream's `writableFinished`, from the state when the page's `stream` has no getter for it. */
function isWritableFinished (stream: ZlibBaseStream): boolean {
  return stream.writableFinished ?? stream._writableState?.finished === true
}

proto.close = function (this: ZlibBaseStream, callback?: Callback): void {
  if (callback !== undefined) (finished as unknown as (stream: unknown, callback: Callback) => void)(this, callback)
  this.destroy()
}

proto._destroy = function (this: ZlibBaseStream, error: Error | null, callback: Callback): void {
  closeEngine(this)
  callback(error)
}

proto._transform = function (this: ZlibBaseStream, chunk: Uint8Array & { [kFlushFlag]?: number }, _encoding: string, callback: Callback): void {
  let flushFlag = this._defaultFlushFlag
  // A 'fake' zero-length chunk carries information about flushes from the public API to the stream implementation.
  if (typeof chunk[kFlushFlag] === 'number') flushFlag = chunk[kFlushFlag]

  // For the last chunk, also apply `_finishFlushFlag`.
  if (isWritableEnded(this) && this.writableLength === chunk.byteLength) {
    flushFlag = maxFlush(flushFlag, this._finishFlushFlag)
  }
  processChunk(this, chunk, flushFlag, callback)
}

/** Left for backwards compatibility, as in Node: with a callback it is `processChunk`, without it `processChunkSync`. */
proto._processChunk = function (this: ZlibBaseStream, chunk: Uint8Array, flushFlag: number, callback?: Callback): Uint8Array | undefined {
  if (typeof callback === 'function') processChunk(this, chunk, flushFlag, callback)
  else return processChunkSync(this, chunk, flushFlag)
  return undefined
}

/** Runs the handle over `chunk` until the input is used up, collecting every output block; the stream is closed afterwards. */
export function processChunkSync (self: ZlibBaseStream, chunk: Uint8Array, flushFlag: number): Uint8Array {
  let availInBefore = chunk.byteLength
  let availOutBefore = self._chunkSize - self._outOffset
  let inOff = 0
  let availOutAfter: number
  let availInAfter: number

  const buffers: Uint8Array[] = []
  let nread = 0
  let inputRead = 0
  const state = self._writeState
  const handle = self._handle
  let buffer = self._outBuffer
  let offset = self._outOffset
  const chunkSize = self._chunkSize

  let error: Error | undefined
  self.on('error', function onError (er: Error) {
    error = er
  })

  assertInternal(handle, 'zlib binding closed')
  while (true) {
    handle.writeSync(flushFlag,
      chunk, // in
      inOff, // in_off
      availInBefore, // in_len
      buffer, // out
      offset, // out_off
      availOutBefore) // out_len
    if (error !== undefined) throw error
    else if (self[kError] !== null) throw self[kError]

    availOutAfter = state[0]!
    availInAfter = state[1]!

    const inDelta = availInBefore - availInAfter
    inputRead += inDelta

    const have = availOutBefore - availOutAfter
    if (have > 0) {
      const out = buffer.slice(offset, offset + have)
      offset += have
      buffers.push(out)
      nread += out.byteLength

      if (nread > self._maxOutputLength) {
        closeEngine(self)
        throw bufferTooLarge(self._maxOutputLength)
      }
    } else {
      assertInternal(have === 0, 'have should not go down')
    }

    // Exhausted the output buffer, or used all the input: create a new one.
    if (availOutAfter === 0 || offset >= chunkSize) {
      availOutBefore = chunkSize
      offset = 0
      buffer = allocateOutput(chunkSize)
    }

    if (availOutAfter === 0) {
      // Not actually done. Need to reprocess. Also update the availInBefore to the availInAfter value, so that if we
      // have to hit it a third (fourth, etc.) time, it'll have the correct byte counts.
      inOff += inDelta
      availInBefore = availInAfter
    } else {
      break
    }
  }

  self.bytesWritten = inputRead
  closeEngine(self)

  if (nread === 0) return Buffer.alloc(0)

  return buffers.length === 1 ? buffers[0]! : Buffer.concat(buffers, nread)
}

function processChunk (self: ZlibBaseStream, chunk: Uint8Array, flushFlag: number, cb: Callback): void {
  const handle = self._handle
  if (handle === null) {
    process.nextTick(cb)
    return
  }

  handle.buffer = chunk
  handle.cb = cb
  handle.availOutBefore = self._chunkSize - self._outOffset
  handle.availInBefore = chunk.byteLength
  handle.inOff = 0
  handle.flushFlag = flushFlag

  handle.write(flushFlag,
    chunk, // in
    0, // in_off
    handle.availInBefore, // in_len
    self._outBuffer, // out
    self._outOffset, // out_off
    handle.availOutBefore) // out_len
}

/** The callback a codec gives its handle: `this` is the handle, and the work of its last `write` is in the stream's `_writeState`. */
export function processCallback (this: ZlibHandle): void {
  // This callback's context (`this`) is the `_handle` (ZCtx) object. It is important to null out the values once they
  // are no longer needed since `_handle` can stay in memory long after the buffer is needed.
  const handle = this
  const self = this[ownerSymbol]!
  const state = self._writeState

  if (self.destroyed) {
    this.buffer = null
    this.cb?.()
    return
  }

  const availOutAfter = state[0]!
  const availInAfter = state[1]!

  const inDelta = handle.availInBefore - availInAfter
  self.bytesWritten += inDelta

  const have = handle.availOutBefore - availOutAfter
  let streamBufferIsFull = false
  if (have > 0) {
    const out = self._outBuffer.slice(self._outOffset, self._outOffset + have)
    self._outOffset += have
    streamBufferIsFull = !self.push(out)
  } else {
    assertInternal(have === 0, 'have should not go down')
  }

  if (self.destroyed) {
    this.cb?.()
    return
  }

  // Exhausted the output buffer, or used all the input: create a new one.
  if (availOutAfter === 0 || self._outOffset >= self._chunkSize) {
    handle.availOutBefore = self._chunkSize
    self._outOffset = 0
    self._outBuffer = allocateOutput(self._chunkSize)
  }

  if (availOutAfter === 0) {
    // Not actually done. Need to reprocess. Also update the availInBefore to the availInAfter value, so that if we
    // have to hit it a third (fourth, etc.) time, it'll have the correct byte counts.
    handle.inOff += inDelta
    handle.availInBefore = availInAfter

    if (!streamBufferIsFull) {
      this.write(handle.flushFlag,
        this.buffer!, // in
        handle.inOff, // in_off
        handle.availInBefore, // in_len
        self._outBuffer, // out
        self._outOffset, // out_off
        self._chunkSize) // out_len
    } else {
      const oldRead = self._read
      self._read = (size?: number) => {
        self._read = oldRead
        this.write(handle.flushFlag,
          this.buffer!, // in
          handle.inOff, // in_off
          handle.availInBefore, // in_len
          self._outBuffer, // out
          self._outOffset, // out_off
          self._chunkSize) // out_len
        self._read(size)
      }
    }
    return
  }

  if (availInAfter > 0) {
    // More input was written but output space is free: the library was not interested in more data, so the input
    // stream has ended early. This applies to streams that do not check data past the end of what was consumed;
    // that is, everything except Gunzip and Unzip.

    if (self._rejectGarbageAfterEnd) {
      const error = Object.assign(new Error('Trailing junk found after the end of the compressed stream'), { code: 'ERR_TRAILING_JUNK_AFTER_STREAM_END' })
      self.destroy(error)
      this.cb?.(error)
      return
    }

    self.push(null)
  }

  // Finished with the chunk.
  this.buffer = null
  this.cb?.()
}

/** Closes the stream's handle (a failure may already have nulled it) and drops it. */
function closeEngine (engine: ZlibBaseStream): void {
  engine._handle?.close()
  engine._handle = null
}

/** The stream class of a convenience method: `new ctor(options)`. */
type StreamClass = new (options?: unknown) => ZlibBaseStream

/** `zlib.xCompress` and its kin, built over a stream class as Node builds them: the one-shot forms. */
export function createConvenienceMethod (ctor: StreamClass, sync: boolean): (...args: unknown[]) => unknown {
  if (sync) {
    return function syncBufferWrapper (buffer: unknown, opts?: unknown) {
      return zlibBufferSync(new ctor(opts), buffer)
    }
  }
  return function asyncBufferWrapper (buffer: unknown, opts?: unknown, callback?: unknown) {
    let options = opts
    let done = callback
    if (typeof options === 'function') {
      done = options
      options = {}
    }
    return zlibBuffer(new ctor(options), buffer, done)
  }
}

/** The descriptor of `zlib.createXxx`: enumerable and configurable, not writable, its function named `value` as Node's is. */
export function createProperty (ctor: StreamClass): PropertyDescriptor {
  return {
    configurable: true,
    enumerable: true,
    value: function (options?: unknown) {
      return new ctor(options)
    }
  }
}

const warnedInstantiation = new Set<string>()

/** Node's `deprecateInstantiation`: a class called without `new` warns once per deprecation code, then is constructed. */
export function deprecateInstantiation (target: StreamClass, code: string, ...args: unknown[]): unknown {
  if (!warnedInstantiation.has(code)) {
    warnedInstantiation.add(code)
    const warn = (globalThis as { process?: { emitWarning?: (warning: string, type: string, code: string) => void } }).process?.emitWarning
    warn?.call(globalThis.process, `Instantiating ${target.name} without the 'new' keyword has been deprecated.`, 'DeprecationWarning', code)
  }
  return Reflect.construct(target, args)
}
