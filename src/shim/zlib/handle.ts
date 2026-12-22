// The handle a gzip or deflate stream drives: Node's `binding.Zlib`, ported from Node 24.11.1's src/node_zlib.cc
// (`ZlibContext` under `CompressionStream`) over a `Codec`. The gzip header `Unzip` looks for, the dictionary inflate
// asks for, the further members and zero padding of a gzip file, and every error text, code and number are Node's.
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

import { ownerSymbol, type ZlibBaseStream, type ZlibHandle } from '../polyfills/zlib-base.js'
import type { Codec } from './codec.js'
import { newCodec } from './codecs.js'
import { handleFrame } from '../async-context/handle-frame.js'

export const DEFLATE = 1
export const INFLATE = 2
export const GZIP = 3
export const GUNZIP = 4
export const DEFLATERAW = 5
export const INFLATERAW = 6
export const UNZIP = 7
const NONE = 0

const Z_NO_FLUSH = 0
const Z_FINISH = 4
const Z_OK = 0
const Z_STREAM_END = 1
const Z_NEED_DICT = 2
const Z_BUF_ERROR = -5
const Z_DATA_ERROR = -3

const STATUS_NAMES: Record<number, string> = {
  0: 'Z_OK', 1: 'Z_STREAM_END', 2: 'Z_NEED_DICT', [-1]: 'Z_ERRNO', [-2]: 'Z_STREAM_ERROR',
  [-3]: 'Z_DATA_ERROR', [-4]: 'Z_MEM_ERROR', [-5]: 'Z_BUF_ERROR', [-6]: 'Z_VERSION_ERROR'
}

type Failure = readonly [message: string, errno: number, code: string]

/** Runs `task` after the current one, as the completion of work done on another thread arrives. */
function later (task: () => void): void {
  if (typeof setImmediate === 'function') setImmediate(task)
  else setTimeout(task, 0)
}

export class ZlibNativeHandle implements ZlibHandle {
  [ownerSymbol]?: ZlibBaseStream | undefined
  onerror: ZlibHandle['onerror']
  buffer: Uint8Array | null = null
  cb: ZlibHandle['cb']
  availOutBefore = 0
  availInBefore = 0
  inOff = 0
  flushFlag = 0

  private codec: Codec | undefined
  private writeState: Uint32Array | undefined
  private completion: ((this: ZlibHandle) => void) | undefined
  private level = 0
  private windowBits = 0
  private memLevel = 0
  private strategy = 0
  private dictionary: Uint8Array | undefined
  private err = Z_OK
  private flush = Z_NO_FLUSH
  private gzipIdBytesRead = 0
  private inFlight = false
  private pendingClose = false
  /** The input of the last write and where it got to, while it left no output space: the next write of the rest goes on from there. */
  private pending: { input: Uint8Array, inOff: number, inLen: number } | undefined
  private readonly frame = handleFrame('ZLIB', this)

  constructor (private mode: number) {}

  init (windowBits: number, level: number, memLevel: number, strategy: number, writeState: Uint32Array, completion: (this: ZlibHandle) => void, dictionary: ArrayBufferView | undefined): void {
    this.writeState = writeState
    this.completion = completion
    this.level = level
    this.memLevel = memLevel
    this.strategy = strategy
    this.windowBits = windowBits
    if (this.mode === GZIP || this.mode === GUNZIP) this.windowBits += 16
    if (this.mode === UNZIP) this.windowBits += 32
    if (this.mode === DEFLATERAW || this.mode === INFLATERAW) this.windowBits *= -1
    // A copy, as Node's binding takes one.
    if (dictionary !== undefined && dictionary !== null && dictionary.byteLength > 0) {
      this.dictionary = new Uint8Array(dictionary.buffer, dictionary.byteOffset, dictionary.byteLength).slice()
    }
  }

  /** Node's `InitZlib`: the library's stream is made at the first use. True when this call made (or failed to make) it. */
  private start (): boolean {
    if (this.codec !== undefined || this.mode === NONE) return false
    const codec = newCodec()
    const deflating = this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW
    this.err = deflating ? codec.deflateInit2(this.level, this.windowBits, this.memLevel, this.strategy) : codec.inflateInit2(this.windowBits)
    if (this.err !== Z_OK) {
      this.dictionary = undefined
      this.mode = NONE
      return true
    }
    this.codec = codec
    this.setDictionary()
    return true
  }

  private failure (message: string): Failure {
    return [this.codec?.msg ?? message, this.err, STATUS_NAMES[this.err] ?? 'Z_UNKNOWN_ERROR']
  }

  private setDictionary (): Failure | undefined {
    if (this.dictionary === undefined) return undefined
    this.err = Z_OK
    // The other inflate modes are given theirs when `inflate` asks for it.
    if (this.mode === DEFLATE || this.mode === DEFLATERAW || this.mode === INFLATERAW) this.err = this.codec!.setDictionary(this.dictionary)
    return this.err === Z_OK ? undefined : this.failure('Failed to set dictionary')
  }

  /** Node's `ResetStream`. */
  private resetStream (): Failure | undefined {
    if (this.start() && this.err !== Z_OK) return this.failure('Failed to init stream before reset')
    this.err = Z_OK
    this.pending = undefined
    if (this.mode !== UNZIP && this.mode !== NONE) this.err = this.codec!.reset()
    if (this.err !== Z_OK) return this.failure('Failed to reset stream')
    return this.mode === NONE ? undefined : this.setDictionary()
  }

  /** `Unzip` reads the two gzip id bytes itself, across writes if it must, to know whether further members may follow. */
  private sniff (input: Uint8Array | null, inOff: number, inLen: number): void {
    if (input === null || inLen === 0) return
    let at = 0
    if (this.gzipIdBytesRead === 0) {
      if (input[inOff] !== 0x1f) {
        this.mode = INFLATE
        return
      }
      this.gzipIdBytesRead = 1
      at = 1
    }
    if (at === inLen) return
    if (input[inOff + at] === 0x8b) {
      this.gzipIdBytesRead = 2
      this.mode = GUNZIP
    } else {
      this.mode = INFLATE
    }
  }

  /** Node's `DoThreadPoolWork`. */
  private work (): void {
    const codec = this.codec!
    this.err = codec.process(this.flush)
    if (this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW) return
    if (this.mode !== INFLATERAW && this.err === Z_NEED_DICT && this.dictionary !== undefined) {
      this.err = codec.setDictionary(this.dictionary)
      if (this.err === Z_OK) this.err = codec.process(this.flush)
      // `inflateSetDictionary` and `inflate` both answer Z_DATA_ERROR: keep a bad dictionary apart from bad input.
      else if (this.err === Z_DATA_ERROR) this.err = Z_NEED_DICT
    }
    // Bytes left after a gzip member are another member or garbage; zero bytes are padding and are left.
    while (codec.availIn > 0 && this.mode === GUNZIP && this.err === Z_STREAM_END && codec.nextByte() !== 0) {
      this.resetStream()
      this.err = codec.process(this.flush)
    }
  }

  /** Node's `GetErrorInfo`: what the last status means as an error, if it does. */
  private errorOf (): Failure | undefined {
    switch (this.err) {
      case Z_OK:
      case Z_BUF_ERROR:
        return this.codec!.availOut !== 0 && this.flush === Z_FINISH ? this.failure('unexpected end of file') : undefined
      case Z_STREAM_END:
        return undefined
      case Z_NEED_DICT:
        return this.failure(this.dictionary === undefined ? 'Missing dictionary' : 'Bad dictionary')
      default:
        return this.failure('Zlib error')
    }
  }

  /** One write of the stream, done now: the counts go to its `_writeState`, or what failed is answered. */
  private run (flush: number, input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): Failure | undefined {
    this.flush = flush
    this.start()
    if (this.codec === undefined) return this.failure('Zlib error')
    const pending = this.pending
    const resumed = pending !== undefined && pending.input === input && pending.inOff === inOff && pending.inLen === inLen
    this.pending = undefined
    if (this.mode === UNZIP) this.sniff(input, inOff, inLen)
    this.codec.setBuffers(input, inOff, inLen, out, outOff, outLen, resumed)
    this.work()
    this.codec.commit()
    const failure = this.errorOf()
    if (failure !== undefined) return failure
    const { availIn, availOut } = this.codec
    if (availOut === 0 && input !== null) this.pending = { input, inOff: inOff + inLen - availIn, inLen: availIn }
    this.writeState![0] = availOut
    this.writeState![1] = availIn
    return undefined
  }

  /** What a throw from inside the library (memory it cannot have) is, as the error of the stream. */
  private guarded (...call: Parameters<ZlibNativeHandle['run']>): Failure | undefined {
    try {
      return this.run(...call)
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return [error instanceof Error ? error.message : String(error), -4, typeof code === 'string' ? code : 'ERR_MEMORY_ALLOCATION_FAILED']
    }
  }

  private emitError (failure: Failure): void {
    this.inFlight = false
    this.onerror?.call(this, failure[0], failure[1], failure[2])
    if (this.pendingClose) this.close()
  }

  /** Node's `write`: the work is done now and its completion reported on a later turn, as the thread pool's would be. */
  write (flush: number, input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    this.inFlight = true
    const failure = this.guarded(flush, input, inOff, inLen, out, outOff, outLen)
    later(() => { this.frame.call(() => {
      if (failure !== undefined) {
        this.emitError(failure)
        return
      }
      this.inFlight = false
      this.completion?.call(this)
      if (this.pendingClose) this.close()
    }) })
  }

  writeSync (flush: number, input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    this.inFlight = true
    const failure = this.guarded(flush, input, inOff, inLen, out, outOff, outLen)
    if (failure !== undefined) {
      this.emitError(failure)
      return
    }
    this.inFlight = false
  }

  /** Node's `params`: only the two deflate modes without a gzip wrapper change anything. */
  params (level: number, strategy: number): void {
    if (this.start() && this.err !== Z_OK) {
      this.emitError(this.failure('Failed to init stream before set parameters'))
      return
    }
    this.err = Z_OK
    if (this.mode === DEFLATE || this.mode === DEFLATERAW) this.err = this.codec!.deflateParams(level | 0, strategy | 0)
    if (this.err !== Z_OK && this.err !== Z_BUF_ERROR) this.emitError(this.failure('Failed to set parameters'))
  }

  reset (): void {
    const failure = this.resetStream()
    if (failure !== undefined) this.emitError(failure)
  }

  /** Node's `close`: at once, or when the write in flight has called back. */
  close (): void {
    if (this.inFlight) {
      this.pendingClose = true
      return
    }
    this.pendingClose = false
    this.codec?.end()
    this.codec = undefined
    this.pending = undefined
    this.dictionary = undefined
    this.buffer = null
    this.mode = NONE
    this.frame.end()
  }
}
