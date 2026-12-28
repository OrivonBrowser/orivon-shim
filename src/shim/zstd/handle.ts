// The handle of a zstd stream: the surface of Node's `ZstdCompress` and `ZstdDecompress` binding objects over a
// compression or decompression context of the WebAssembly engine. `ZlibBase` (../polyfills/zlib-base.ts) drives it as
// it drives Node's native handle: `init` once, then `write` (the result arrives later through the callback the stream
// gave `init`) or `writeSync`, each leaving the unused output and input counts in the stream's write state.
//
// A context is made when the engine is ready. Where the host refuses a synchronous compile, `init` cannot make it
// at once: the handle keeps the options, makes the context at its first asynchronous `write` (which loads the
// engine), and a `writeSync` then refuses by name.

import { codedError } from '../node-errors.js'
import { ownerSymbol, type ZlibBaseStream, type ZlibHandle } from '../polyfills/zlib-base.js'
import { loadZstdEngine, zstdEngineSync, type ZstdEngine } from './engine.js'
import { handleFrame } from '../async-context/handle-frame.js'

/** A size no input can have, standing for a pledge that is not a size (`NaN`, `Infinity`, 2^64 and over). */
const IMPOSSIBLE_SIZE = 0x8000000000000000n
/** A parameter of the init array that was not given (the stream class fills the array with -1). */
const UNSET = 0xFFFFFFFF
/** `ZSTD_reset_session_only`. */
const RESET_SESSION = 1

/** `ZSTD_ErrorCode`, as the names Node reports in an error's `code`. */
const ERROR_CODES: Readonly<Record<number, string>> = {
  1: 'ZSTD_error_GENERIC',
  10: 'ZSTD_error_prefix_unknown',
  12: 'ZSTD_error_version_unsupported',
  14: 'ZSTD_error_frameParameter_unsupported',
  16: 'ZSTD_error_frameParameter_windowTooLarge',
  20: 'ZSTD_error_corruption_detected',
  22: 'ZSTD_error_checksum_wrong',
  24: 'ZSTD_error_literals_headerWrong',
  30: 'ZSTD_error_dictionary_corrupted',
  32: 'ZSTD_error_dictionary_wrong',
  34: 'ZSTD_error_dictionaryCreation_failed',
  40: 'ZSTD_error_parameter_unsupported',
  41: 'ZSTD_error_parameter_combination_unsupported',
  42: 'ZSTD_error_parameter_outOfBound',
  44: 'ZSTD_error_tableLog_tooLarge',
  46: 'ZSTD_error_maxSymbolValue_tooLarge',
  48: 'ZSTD_error_maxSymbolValue_tooSmall',
  49: 'ZSTD_error_cannotProduce_uncompressedBlock',
  50: 'ZSTD_error_stabilityCondition_notRespected',
  60: 'ZSTD_error_stage_wrong',
  62: 'ZSTD_error_init_missing',
  64: 'ZSTD_error_memory_allocation',
  66: 'ZSTD_error_workSpace_tooSmall',
  70: 'ZSTD_error_dstSize_tooSmall',
  72: 'ZSTD_error_srcSize_wrong',
  74: 'ZSTD_error_dstBuffer_null',
  80: 'ZSTD_error_noForwardProgress_destFull',
  82: 'ZSTD_error_noForwardProgress_inputEmpty'
}

/**
 * Parameters Node's (64-bit, multi-threaded) build takes in a range this engine cannot hold: `[parameter, highest
 * Node takes]`. The first group is the compressor's, the second the decompressor's.
 */
const NODE_UPPER_BOUND: { readonly compress: ReadonlyArray<readonly [number, number]>, readonly decompress: ReadonlyArray<readonly [number, number]> } = {
  // windowLog 31 is a 2 GiB window, chainLog 30 and searchLog 30 a table of 4 GiB, which a 32-bit address space cannot
  // hold; ldmHashRateLog is bounded by the window.
  compress: [[101, 31], [103, 30], [104, 30], [164, 25]],
  decompress: [[100, 31]]
}

/** `ZSTD_c_nbWorkers`, `ZSTD_c_jobSize` and `ZSTD_c_overlapLog`: multi-threading's, taken as Node's build takes them and left at their defaults, as the engine has one thread. */
const THREADING_PARAMETERS: ReadonlySet<number> = new Set([400, 401, 402])

/** Runs `work` on a later turn of the event loop, as Node's thread pool delivers a result. */
const later: (work: () => void) => void = typeof setImmediate === 'function'
  ? (work) => { setImmediate(work) }
  : (work) => { setTimeout(work, 0) }

type Write = [flush: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number]

/** What `ZstdStream::Init` reads of the pledged size: only a number counts, a negative one throws, and the rest of the doubles become a 64-bit size. */
function pledgedSize (value: unknown): bigint | undefined {
  if (typeof value !== 'number') return undefined
  if (Math.trunc(value) < 0) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'pledgedSrcSize may not be negative')
  if (Number.isNaN(value) || value >= 18446744073709551616) return IMPOSSIBLE_SIZE
  return BigInt(Math.trunc(value))
}

/** What a stream holds in the engine's memory, apart from the handle so that it can be freed once the handle is collected. */
interface Held {
  readonly compress: boolean
  engine: ZstdEngine | undefined
  /** The context, `0` before the engine is ready and after `close()`. */
  ctx: number
  /** The ZSTD_outBuffer (12 bytes) and ZSTD_inBuffer (12 bytes) the library is called with. */
  io: number
  outPtr: number
  inPtr: number
}

/** Frees the context and the buffers held in the engine's memory. */
function release (held: Held): void {
  const engine = held.engine
  if (engine === undefined) return
  if (held.ctx !== 0) {
    if (held.compress) engine.exports.ZSTD_freeCCtx(held.ctx)
    else engine.exports.ZSTD_freeDCtx(held.ctx)
  }
  engine.free(held.io)
  engine.free(held.outPtr)
  engine.free(held.inPtr)
  held.ctx = held.io = held.outPtr = held.inPtr = 0
}

/** A stream nobody closed has its memory freed when the handle is collected, as Node frees the C++ object. */
const abandoned = new FinalizationRegistry<Held>(release)

export class ZstdHandle implements ZlibHandle {
  [ownerSymbol]: ZlibBaseStream | undefined
  onerror: ((this: ZlibHandle, message: string, errno: number, code: string) => void) | undefined
  buffer: Uint8Array | null = null
  readonly #frame = handleFrame('ZLIB', this)
  cb: ((error?: Error | null) => void) | undefined
  availOutBefore = 0
  availInBefore = 0
  inOff = 0
  flushFlag = 0

  readonly #compress: boolean
  readonly #held: Held
  #closed = false
  #writeState: Uint32Array | undefined
  #callback: ((this: ZstdHandle) => void) | undefined
  #pledged: bigint | undefined
  #params: Uint32Array | undefined
  #dictionary: Uint8Array | undefined
  #outCap = 0
  #inCap = 0
  /** The input the copy at `inPtr` was made from, and the offset and length the next call of the same write must have: set while a write has more to do. */
  #inSource: Uint8Array | null = null
  #inBase = 0
  #nextInOff = 0
  #nextInLen = 0

  constructor (compress: boolean) {
    this.#compress = compress
    this.#held = { compress, engine: undefined, ctx: 0, io: 0, outPtr: 0, inPtr: 0 }
    abandoned.register(this, this.#held, this)
  }

  /** `init(params, pledgedSrcSize, writeState, processCallback, dictionary)` of Node's `ZstdCompress` and `ZstdDecompress`. */
  init (params: Uint32Array, pledgedSrcSize: unknown, writeState: Uint32Array, processCallback: () => void, dictionary: ArrayBufferView | undefined): void {
    this.#writeState = writeState
    this.#callback = processCallback
    this.#pledged = pledgedSize(pledgedSrcSize)
    this.#params = new Uint32Array(params)
    if (dictionary !== undefined) this.#dictionary = new Uint8Array(dictionary.buffer.slice(dictionary.byteOffset, dictionary.byteOffset + dictionary.byteLength))
    let engine: ZstdEngine
    try {
      engine = zstdEngineSync('zlib.zstd')
    } catch {
      return // the host refuses a synchronous compile: the engine loads at the first asynchronous write
    }
    this.#create(engine)
  }

  /** Makes the context and applies the options, in the order Node's binding does: the dictionary, then the parameters, then the pledged size. */
  #create (engine: ZstdEngine): void {
    this.#held.engine = engine
    const e = engine.exports
    const ctx = (this.#compress ? e.ZSTD_createCCtx() : e.ZSTD_createDCtx()) >>> 0
    if (ctx === 0) throw codedError(Error, 'ERR_ZLIB_INITIALIZATION_FAILED', 'Initialization failed')
    this.#held.ctx = ctx
    this.#held.io = engine.alloc(24)
    const fail = (message: string): never => {
      this.#release()
      throw codedError(Error, 'ERR_ZLIB_INITIALIZATION_FAILED', message)
    }
    if (this.#dictionary !== undefined) {
      const dictionary = engine.alloc(this.#dictionary.byteLength)
      engine.heap().set(this.#dictionary, dictionary)
      const result = this.#compress
        ? e.ZSTD_CCtx_loadDictionary(ctx, dictionary, this.#dictionary.byteLength)
        : e.ZSTD_DCtx_loadDictionary(ctx, dictionary, this.#dictionary.byteLength)
      engine.free(dictionary)
      if (e.ZSTD_isError(result) !== 0) fail('Failed to load zstd dictionary')
    }
    const params = this.#params!
    const upper = this.#compress ? NODE_UPPER_BOUND.compress : NODE_UPPER_BOUND.decompress
    for (let key = 0; key < params.length; key++) {
      const given = params[key]!
      if (given === UNSET) continue
      if (this.#compress && THREADING_PARAMETERS.has(key)) continue
      let value = given | 0
      for (const [parameter, nodeMax] of upper) if (parameter === key && value > this.#upperBound(key) && value <= nodeMax) value = this.#upperBound(key)
      const result = this.#compress ? e.ZSTD_CCtx_setParameter(ctx, key, value) : e.ZSTD_DCtx_setParameter(ctx, key, value)
      if (e.ZSTD_isError(result) !== 0) fail('Setting parameter failed')
    }
    if (this.#compress && this.#pledged !== undefined) e.ZSTD_CCtx_setPledgedSrcSize(ctx, this.#pledged)
    this.#params = undefined
    this.#dictionary = undefined
  }

  /** The highest value this engine's library takes for a parameter (`ZSTD_cParam_getBounds`, `ZSTD_dParam_getBounds`). */
  #upperBound (key: number): number {
    const engine = this.#held.engine!
    const result = engine.alloc(12)
    if (this.#compress) engine.exports.ZSTD_cParam_getBounds(result, key)
    else engine.exports.ZSTD_dParam_getBounds(result, key)
    const bound = engine.view().getInt32(result + 8, true)
    engine.free(result)
    return bound
  }

  /** The unused output and input counts of the last write go in the stream's write state. */
  #process (flush: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): boolean {
    const engine = this.#held.engine!
    const e = engine.exports
    // The copy of the input is kept while the same write continues, so a large input is copied once, not once per output block.
    const continuing = this.#inSource === input && this.#nextInOff === inOff && this.#nextInLen === inLen
    if (!continuing) {
      if (inLen > this.#inCap) {
        // The old region is given back and forgotten before a new one is asked for: when the request fails, `close()` must not free an address that has been handed on.
        engine.free(this.#held.inPtr)
        this.#held.inPtr = this.#inCap = 0
        this.#inSource = null
        this.#held.inPtr = engine.alloc(inLen)
        this.#inCap = inLen
      }
      // A view of any kind is read as bytes: the offsets and the length count bytes, as they do in Node's binding.
      const view: ArrayBufferView = input
      const bytes = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
      engine.heap().set(bytes.subarray(inOff, inOff + inLen), this.#held.inPtr)
      this.#inBase = inOff
    }
    if (outLen > this.#outCap) {
      engine.free(this.#held.outPtr)
      this.#held.outPtr = this.#outCap = 0
      this.#held.outPtr = engine.alloc(outLen)
      this.#outCap = outLen
    }
    const io = this.#held.io
    const view = engine.view()
    view.setUint32(io, this.#held.outPtr, true)
    view.setUint32(io + 4, outLen, true)
    view.setUint32(io + 8, 0, true)
    view.setUint32(io + 12, inLen === 0 ? 0 : this.#held.inPtr + (inOff - this.#inBase), true)
    view.setUint32(io + 16, inLen, true)
    view.setUint32(io + 20, 0, true)
    const result = this.#compress
      ? e.ZSTD_compressStream2(this.#held.ctx, io, io + 12, flush)
      : e.ZSTD_decompressStream(this.#held.ctx, io, io + 12)
    if (e.ZSTD_isError(result) !== 0) {
      this.#inSource = null
      const code = e.ZSTD_getErrorCode(result)
      this.onerror?.call(this, engine.text(e.ZSTD_getErrorName(result) >>> 0), code, ERROR_CODES[code] ?? 'ZSTD_error_GENERIC')
      return false
    }
    const done = engine.view()
    const produced = done.getUint32(io + 8, true)
    const consumed = done.getUint32(io + 20, true)
    out.set(engine.heap().subarray(this.#held.outPtr, this.#held.outPtr + produced), outOff)
    const state = this.#writeState!
    state[0] = outLen - produced
    state[1] = inLen - consumed
    if (outLen - produced === 0) {
      this.#inSource = input
      this.#nextInOff = inOff + consumed
      this.#nextInLen = inLen - consumed
    } else {
      this.#inSource = null
    }
    return true
  }

  /** Reports what went wrong inside the engine itself (an allocation it cannot satisfy, a module that stopped) as the stream's error. */
  #fail (error: unknown): void {
    this.#inSource = null
    const given = (error as { code?: unknown } | null)?.code
    const code = typeof given === 'string' ? given : error instanceof RangeError ? 'ERR_MEMORY_ALLOCATION_FAILED' : 'ERR_INTERNAL_ASSERTION'
    this.onerror?.call(this, error instanceof Error ? error.message : String(error), -1, code)
  }

  writeSync (...args: Write): void {
    if (this.#held.ctx === 0 && !this.#closed) {
      // Only a host that refused the synchronous compile at `init` gets here.
      zstdEngineSync(this.#compress ? 'zlib.zstdCompressSync' : 'zlib.zstdDecompressSync')
      this.#create(zstdEngineSync('zlib.zstd'))
    }
    this.#process(...args)
  }

  write (...args: Write): void {
    const finish = (): void => {
      if (this.#closed) {
        this.cb?.()
        return
      }
      let done: boolean
      try {
        done = this.#process(...args)
      } catch (error) {
        // Nothing may escape a later turn of the loop: the stream is told, as it is of any failure of the library.
        this.#fail(error)
        return
      }
      if (done) this.#callback?.call(this)
    }
    if (this.#held.ctx !== 0 || this.#closed) {
      later(() => { this.#frame.call(finish) })
      return
    }
    void loadZstdEngine().then((engine) => {
      try {
        if (!this.#closed && this.#held.ctx === 0) this.#create(engine)
      } catch (error) {
        this.onerror?.call(this, (error as Error).message, 0, (error as { code: string }).code)
        return
      }
      later(() => { this.#frame.call(finish) })
    }, (error: unknown) => {
      // The host would not compile or start the module (a policy without 'wasm-unsafe-eval'): the stream fails as Node's does when it cannot start its library.
      this.onerror?.call(this, `the zstd engine could not be started: ${error instanceof Error ? error.message : String(error)}`, -1, 'ERR_ZLIB_INITIALIZATION_FAILED')
    })
  }

  reset (): void {
    if (this.#held.ctx === 0) return
    const e = this.#held.engine!.exports
    this.#inSource = null
    if (this.#compress) {
      e.ZSTD_CCtx_reset(this.#held.ctx, RESET_SESSION)
      // A reset clears the pledged size in the library; the stream pledged it for every frame it makes.
      if (this.#pledged !== undefined) e.ZSTD_CCtx_setPledgedSrcSize(this.#held.ctx, this.#pledged)
    } else {
      e.ZSTD_DCtx_reset(this.#held.ctx, RESET_SESSION)
    }
  }

  close (): void {
    this.#closed = true
    this.#release()
    abandoned.unregister(this)
    this.#frame.end()
  }

  #release (): void {
    release(this.#held)
    this.#outCap = this.#inCap = 0
    this.#inSource = null
  }
}
