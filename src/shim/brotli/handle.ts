// The handle a Brotli stream drives: Node's `BrotliEncoder` and `BrotliDecoder` binding objects, over the reference
// library in WebAssembly. It has the surface `ZlibBase` expects (polyfills/zlib-base.ts) and does what Node's C++
// does around the library's streaming calls: the same operations, the same error texts, codes and numbers, and the same
// handling of a close that comes while a write is in flight.

import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { ownerSymbol, type ZlibBaseStream, type ZlibHandle } from '../polyfills/zlib-base.js'
import { brotliEngineNow, loadBrotliEngine, type BrotliEngine } from './engine.js'
import { handleFrame } from '../async-context/handle-frame.js'

export const BROTLI_DECODE = 8
export const BROTLI_ENCODE = 9

const OPERATION_PROCESS = 0
const OPERATION_FINISH = 2
const DECODER_RESULT_ERROR = 0
const DECODER_RESULT_NEEDS_MORE_INPUT = 2
const DECODER_NO_ERROR = 0
const Z_BUF_ERROR = -5
/** What a stream's `init` is given for a parameter it does not set: the array is filled with it first. */
const UNSET = 0xFFFFFFFF

/** The first parameter of the library's decoder that does not exist (`BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION` and `BROTLI_DECODER_PARAM_LARGE_WINDOW` are the two it has), and the encoder's one switch that takes only 0 or 1 (`BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING`). */
const DECODER_PARAMETERS = 2
const ENCODER_SWITCH = 4

/** How much input one call into the library is given; a larger write is fed in slices, so the module's memory holds a slice, never the whole input. */
const SLICE_BYTES = 1 << 20

type Failure = readonly [message: string, errno: number, code: string]

/** One call's outcome: the counts the stream reads from its `_writeState`, or what failed. */
interface Outcome {
  readonly failure?: Failure
  readonly availOut: number
  readonly availIn: number
}

/** What a throw from inside the engine (an allocation it cannot satisfy, a module that stopped itself) is, as the error of the stream. */
function failureOfThrown (error: unknown): Failure {
  const given = (error as { code?: unknown } | null)?.code
  const code = typeof given === 'string' ? given : error instanceof RangeError ? 'ERR_MEMORY_ALLOCATION_FAILED' : 'ERR_INTERNAL_ASSERTION'
  return [error instanceof Error ? error.message : String(error), -1, code]
}

function initializationFailed (): Error & { code: string } {
  return codedError(Error, 'ERR_ZLIB_INITIALIZATION_FAILED', 'Initialization failed')
}

/** Whether the library refuses a parameter the stream was given, whatever else is set: a decoder has no parameter from `DECODER_PARAMETERS` on, and the encoder's switch is 0 or 1. */
function refusedByLibrary (mode: number, params: Uint32Array): boolean {
  for (let key = 0; key < params.length; key++) {
    const value = params[key] as number
    if (value === UNSET) continue
    if (mode === BROTLI_ENCODE ? key === ENCODER_SWITCH && value > 1 : key >= DECODER_PARAMETERS) return true
  }
  return false
}

/** Runs `task` after the current one, as the completion of work done on another thread arrives. */
function later (task: () => void): void {
  if (typeof setImmediate === 'function') setImmediate(task)
  else setTimeout(task, 0)
}

/** The library's instance of a handle, and what is needed to destroy it. */
interface LiveInstance {
  engine: BrotliEngine | undefined
  state: number
  readonly mode: number
}

function destroyInstance (instance: LiveInstance): void {
  if (instance.state === 0 || instance.engine === undefined) return
  if (instance.mode === BROTLI_ENCODE) instance.engine.exports.BrotliEncoderDestroyInstance(instance.state)
  else instance.engine.exports.BrotliDecoderDestroyInstance(instance.state)
  instance.state = 0
}

/** A stream nobody closed has its instance freed when the handle is collected, as Node frees the C++ object. */
const abandoned = new FinalizationRegistry<LiveInstance>(destroyInstance)

/** The handle of one stream: an encoder when `mode` is `BROTLI_ENCODE`, a decoder when it is `BROTLI_DECODE`. */
export class BrotliHandle implements ZlibHandle {
  [ownerSymbol]?: ZlibBaseStream | undefined
  onerror: ZlibHandle['onerror']
  buffer: Uint8Array | null = null
  cb: ZlibHandle['cb']
  availOutBefore = 0
  availInBefore = 0
  inOff = 0
  flushFlag = 0

  /** The library's instance (a pointer into the module, 0 before it is made and after it is destroyed) and the engine it lives in; held apart from the handle so a collected handle's instance can still be destroyed. */
  private readonly instance: LiveInstance
  private writeState: Uint32Array | undefined
  private completion: ((this: ZlibHandle) => void) | undefined
  /** Set while the engine is loading asynchronously: what waits for it chains on this. */
  private ready: Promise<void> | undefined
  private inFlight = false
  private pendingClose = false
  private closed = false
  private readonly frame = handleFrame('ZLIB', this)

  constructor (readonly mode: number) {
    this.instance = { engine: undefined, state: 0, mode }
    abandoned.register(this, this.instance)
  }

  /** Node's `init`: makes the library's instance, sets the parameters (a refusal is `ERR_ZLIB_INITIALIZATION_FAILED`) and keeps the state array and the completion callback. */
  init (params: Uint32Array, writeState: Uint32Array, completion: (this: ZlibHandle) => void): void {
    this.writeState = writeState
    this.completion = completion
    const engine = brotliEngineNow()
    if (engine !== undefined) {
      this.start(engine, params)
      return
    }
    // The platform does not compile the module at this point: wait for it. A parameter the library refuses is refused
    // now, as Node's constructor does, because it does not depend on the engine.
    if (refusedByLibrary(this.mode, params)) throw initializationFailed()
    const kept = Uint32Array.from(params)
    this.ready = loadBrotliEngine().then((loaded) => {
      if (this.closed) return
      this.start(loaded, kept)
    }).catch((error: unknown) => {
      this.instance.state = 0
      const failure: Failure = error instanceof Error && (error as { code?: unknown }).code === 'ERR_ZLIB_INITIALIZATION_FAILED'
        ? ['Initialization failed', -1, 'ERR_ZLIB_INITIALIZATION_FAILED']
        : [`the Brotli engine could not be started: ${error instanceof Error ? error.message : String(error)}`, -1, 'ERR_ZLIB_INITIALIZATION_FAILED']
      this.emitError(failure)
    })
  }

  private start (engine: BrotliEngine, params: Uint32Array): void {
    this.instance.engine = engine
    const exports = engine.exports
    const encoder = this.mode === BROTLI_ENCODE
    this.instance.state = encoder ? exports.BrotliEncoderCreateInstance(0, 0, 0) : exports.BrotliDecoderCreateInstance(0, 0, 0)
    if (this.instance.state === 0) throw initializationFailed()
    for (let key = 0; key < params.length; key++) {
      const value = params[key] as number
      if (value === UNSET) continue
      const accepted = encoder ? exports.BrotliEncoderSetParameter(this.instance.state, key, value) : exports.BrotliDecoderSetParameter(this.instance.state, key, value)
      if (accepted === 0) {
        this.destroyState()
        throw initializationFailed()
      }
    }
  }

  private destroyState (): void {
    destroyInstance(this.instance)
  }

  /**
   * Node's `params(level, strategy)` as `Zlib.prototype.params` reaches it. The binding of a Brotli stream does nothing
   * with it (the library's parameters are set when the stream is made), and the stream calls back as for any codec.
   */
  params (_level: number, _strategy: number): void {}

  /** Node's `reset`: a fresh instance with the library's defaults; the parameters the stream was made with are not set again. */
  reset (): void {
    if (this.instance.engine === undefined) {
      this.ready = this.ready?.then(() => { this.reset() })
      return
    }
    this.destroyState()
    this.instance.state = this.mode === BROTLI_ENCODE ? this.instance.engine.exports.BrotliEncoderCreateInstance(0, 0, 0) : this.instance.engine.exports.BrotliDecoderCreateInstance(0, 0, 0)
    if (this.instance.state === 0) this.emitError(['Initialization failed', -1, 'ERR_ZLIB_INITIALIZATION_FAILED'])
  }

  /** Node's `close`: at once, or when the write in flight has called back. */
  close (): void {
    if (this.inFlight) {
      this.pendingClose = true
      return
    }
    this.closeNow()
  }

  private closeNow (): void {
    this.pendingClose = false
    this.closed = true
    this.destroyState()
    this.frame.end()
  }

  private emitError (failure: Failure): void {
    this.inFlight = false
    this.onerror?.call(this, failure[0], failure[1], failure[2])
    if (this.pendingClose) this.closeNow()
  }

  /** Node's `write`: the work is done now and its completion is reported on a later turn, as the thread pool's would be. */
  write (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    this.inFlight = true
    const run = (): void => {
      let outcome: Outcome
      try {
        outcome = this.process(flushFlag, input, inOff, inLen, out, outOff, outLen)
      } catch (error) {
        // Nothing may escape a later turn of the loop: the stream is told, as it is of any failure of the library.
        outcome = { failure: failureOfThrown(error), availOut: 0, availIn: 0 }
      }
      later(() => { this.frame.call(() => {
        if (outcome.failure !== undefined) {
          this.emitError(outcome.failure)
          return
        }
        this.inFlight = false
        this.completion?.call(this)
        if (this.pendingClose) this.closeNow()
      }) })
    }
    if (this.instance.engine === undefined && this.ready !== undefined) {
      void this.ready.then(() => { if (this.instance.state !== 0) run() })
      return
    }
    run()
  }

  /** Node's `writeSync`: the work is done before it returns, and a failure is reported to `onerror` at once. */
  writeSync (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    if (this.instance.engine === undefined) {
      const api = this.mode === BROTLI_ENCODE ? 'zlib.brotliCompressSync' : 'zlib.brotliDecompressSync'
      throw refuseShim(api, 'not-built',
        `${api} needs the Brotli engine, and this page does not compile a module of its size synchronously. ` +
        'The engine starts by itself on the first asynchronous use (a stream, or a call with a callback); once that call has finished, the synchronous forms work.')
    }
    this.inFlight = true
    const outcome = this.process(flushFlag, input, inOff, inLen, out, outOff, outLen)
    if (outcome.failure !== undefined) {
      this.emitError(outcome.failure)
      return
    }
    this.inFlight = false
  }

  /** Feeds the input to the library in slices until the output space or the input is used up, copies what it wrote to `out` and fills the stream's `_writeState`. */
  private process (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): Outcome {
    const engine = this.instance.engine as BrotliEngine
    const exports = engine.exports
    const encoder = this.mode === BROTLI_ENCODE
    // The input is bytes, whatever view it came in: a codec reads `byteLength` bytes from `byteOffset`.
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    const cell = engine.cells / 4
    const outPointer = engine.output.ensure(outLen)
    let consumed = 0
    let produced = 0
    let encoderOk = 1
    let decoderResult = DECODER_RESULT_NEEDS_MORE_INPUT
    for (;;) {
      const sliceLen = Math.min(inLen - consumed, SLICE_BYTES)
      const last = consumed + sliceLen === inLen
      const inPointer = engine.input.ensure(sliceLen)
      engine.memoryBytes().set(bytes.subarray(inOff + consumed, inOff + consumed + sliceLen), inPointer)
      const words = engine.memoryWords()
      words[cell] = sliceLen
      words[cell + 1] = inPointer
      words[cell + 2] = outLen - produced
      words[cell + 3] = outPointer + produced
      if (encoder) {
        encoderOk = exports.BrotliEncoderCompressStream(this.instance.state, last ? flushFlag : OPERATION_PROCESS, engine.cells, engine.cells + 4, engine.cells + 8, engine.cells + 12, 0)
      } else {
        decoderResult = exports.BrotliDecoderDecompressStream(this.instance.state, engine.cells, engine.cells + 4, engine.cells + 8, engine.cells + 12, 0)
      }
      const after = engine.memoryWords()
      const used = sliceLen - (after[cell] as number)
      consumed += used
      const availOut = after[cell + 2] as number
      produced = outLen - availOut
      if (encoder ? encoderOk === 0 : decoderResult === DECODER_RESULT_ERROR) break
      // Another slice follows only when this one was taken whole and there is output space left; a decoder that has
      // finished its stream stops at once and leaves the rest of the input unread.
      const wholeSliceTaken = used === sliceLen
      const moreToFeed = consumed < inLen && availOut > 0 && wholeSliceTaken && (encoder || decoderResult === DECODER_RESULT_NEEDS_MORE_INPUT)
      if (!moreToFeed) break
    }
    out.set(engine.memoryBytes().subarray(outPointer, outPointer + produced), outOff)

    const failure = this.failureOf(encoder, encoderOk, decoderResult, flushFlag)
    if (failure !== undefined) return { failure, availOut: 0, availIn: 0 }
    const writeState = this.writeState as Uint32Array
    writeState[0] = outLen - produced
    writeState[1] = inLen - consumed
    return { availOut: outLen - produced, availIn: inLen - consumed }
  }

  /** Node's `GetErrorInfo`: what the last call's result means as an error, if it does. */
  private failureOf (encoder: boolean, encoderOk: number, decoderResult: number, flushFlag: number): Failure | undefined {
    if (encoder) return encoderOk === 0 ? ['Compression failed', -1, 'ERR_BROTLI_COMPRESSION_FAILED'] : undefined
    const engine = this.instance.engine as BrotliEngine
    if (decoderResult === DECODER_RESULT_ERROR) {
      const code = engine.exports.BrotliDecoderGetErrorCode(this.instance.state)
      if (code !== DECODER_NO_ERROR) return ['Decompression failed', code, `ERR_${engine.cString(engine.exports.BrotliDecoderErrorString(code))}`]
    }
    // The decoder still needs input although the caller said it is finished: the stream was cut short.
    if (flushFlag === OPERATION_FINISH && decoderResult === DECODER_RESULT_NEEDS_MORE_INPUT) return ['unexpected end of file', Z_BUF_ERROR, 'Z_BUF_ERROR']
    return undefined
  }
}
