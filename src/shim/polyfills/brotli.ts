// `zlib`'s Brotli members: `BrotliCompress`, `BrotliDecompress`, `createBrotliCompress`, `createBrotliDecompress`,
// `brotliCompress`, `brotliDecompress`, `brotliCompressSync` and `brotliDecompressSync`, ported from Node 24.11.1's
// lib/zlib.js over Google's reference Brotli library in WebAssembly (../brotli/). The stream classes are Node's own
// shape (`BrotliCompress` > `Brotli` > `Zlib` > `ZlibBase`, zlib-base.ts), the options and their errors are Node's, and the
// library is the version Node embeds, so the bytes a stream writes are the bytes Node's write.

import { BROTLI_DECODE, BROTLI_ENCODE, BrotliHandle } from '../brotli/handle.js'
import { invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import {
  checkRangesOrGetDefault, createConvenienceMethod, createProperty, deprecateInstantiation, processCallback, ZlibBase,
  type ZlibBaseOptions, type ZlibBaseStream
} from './zlib-base.js'

/** The largest key of `zlib.constants.BROTLI_PARAM_*` (`BROTLI_PARAM_NDIRECT`). */
const kMaxBrotliParam = 8
const brotliInitParamsArray = new Uint32Array(kMaxBrotliParam + 1)

const brotliDefaultOpts = {
  flush: 0, // BROTLI_OPERATION_PROCESS
  finishFlush: 2, // BROTLI_OPERATION_FINISH
  fullFlush: 1 // BROTLI_OPERATION_FLUSH
}

const Z_SYNC_FLUSH = 2
const Z_MIN_LEVEL = -1
const Z_MAX_LEVEL = 9
const Z_DEFAULT_STRATEGY = 0
const Z_FIXED = 4

export interface BrotliOptions extends ZlibBaseOptions {
  params?: Record<string, unknown>
}

/** A Brotli stream: the base stream, and the `Zlib` fields `params()` keeps. */
export type BrotliStream = ZlibBaseStream & { _level?: number, _strategy?: number }

/** What `Zlib` is in Node: the class between a codec's stream and `ZlibBase`, which holds `params()`. Brotli's `params(key, value)` reaches the encoder's own parameter setter. */
function Zlib (this: BrotliStream): void {}
Object.setPrototypeOf(Zlib.prototype, ZlibBase.prototype)
Object.setPrototypeOf(Zlib, ZlibBase)

function paramsAfterFlushCallback (this: BrotliStream, level: number, strategy: number, callback: (() => void) | undefined): void {
  if (this._handle === null) throw codedError(Error, 'ERR_INTERNAL_ASSERTION', 'zlib binding closed\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n')
  ;(this._handle as unknown as BrotliHandle).params(level, strategy)
  if (!this.destroyed) {
    this._level = level
    this._strategy = strategy
    if (callback !== undefined) callback()
  }
}

;(Zlib.prototype as unknown as Record<string, unknown>).params = function params (this: BrotliStream, level: number, strategy: number, callback?: () => void): void {
  checkRangesOrGetDefault(level, 'level', Z_MIN_LEVEL, Z_MAX_LEVEL, undefined as never)
  checkRangesOrGetDefault(strategy, 'strategy', Z_DEFAULT_STRATEGY, Z_FIXED, undefined as never)

  if (this._level !== level || this._strategy !== strategy) {
    this.flush(Z_SYNC_FLUSH, paramsAfterFlushCallback.bind(this, level, strategy, callback))
  } else {
    process.nextTick(callback as () => void)
  }
}

function Brotli (this: BrotliStream, opts: BrotliOptions | undefined, mode: number): void {
  brotliInitParamsArray.fill(-1)
  if (opts?.params) {
    const params = opts.params
    Object.keys(params).forEach((origKey) => {
      const key = +origKey
      if (Number.isNaN(key) || key < 0 || key > kMaxBrotliParam || ((brotliInitParamsArray[key] as number) | 0) !== -1) {
        throw codedError(RangeError, 'ERR_BROTLI_INVALID_PARAM', `${origKey} is not a valid Brotli parameter`)
      }

      const value = params[origKey]
      if (typeof value !== 'number' && typeof value !== 'boolean') {
        throw invalidOption('params[key]', 'of type number', value)
      }
      brotliInitParamsArray[key] = value as number
    })
  }

  const handle = new BrotliHandle(mode)

  this._writeState = new Uint32Array(2)
  handle.init(brotliInitParamsArray, this._writeState, processCallback)

  try {
    Reflect.apply(ZlibBase, this, [opts, mode, handle, brotliDefaultOpts])
  } catch (error) {
    // The options were refused after the library's instance was made: free it, which Node leaves to its collector.
    handle.close()
    throw error
  }
}
Object.setPrototypeOf(Brotli.prototype, Zlib.prototype)
Object.setPrototypeOf(Brotli, Zlib)

/** Compresses a stream of bytes to Brotli. Callable without `new`, which warns (DEP0184). */
export function BrotliCompress (this: BrotliStream | undefined, opts?: BrotliOptions): unknown {
  if (!(this instanceof BrotliCompress)) {
    return deprecateInstantiation(BrotliCompress as never, 'DEP0184', opts)
  }
  Reflect.apply(Brotli, this, [opts, BROTLI_ENCODE])
  return undefined
}
Object.setPrototypeOf(BrotliCompress.prototype, Brotli.prototype)
Object.setPrototypeOf(BrotliCompress, Brotli)

/** Decompresses a Brotli stream. Callable without `new`, which warns (DEP0184). */
export function BrotliDecompress (this: BrotliStream | undefined, opts?: BrotliOptions): unknown {
  if (!(this instanceof BrotliDecompress)) {
    return deprecateInstantiation(BrotliDecompress as never, 'DEP0184', opts)
  }
  Reflect.apply(Brotli, this, [opts, BROTLI_DECODE])
  return undefined
}
Object.setPrototypeOf(BrotliDecompress.prototype, Brotli.prototype)
Object.setPrototypeOf(BrotliDecompress, Brotli)

type OneShot = (buffer: unknown, options?: unknown) => unknown
type WithCallback = (buffer: unknown, options: unknown, callback?: unknown) => void

export const brotliCompress = createConvenienceMethod(BrotliCompress as never, false) as WithCallback
export const brotliCompressSync = createConvenienceMethod(BrotliCompress as never, true) as OneShot
export const brotliDecompress = createConvenienceMethod(BrotliDecompress as never, false) as WithCallback
export const brotliDecompressSync = createConvenienceMethod(BrotliDecompress as never, true) as OneShot

export const createBrotliCompress = createProperty(BrotliCompress as never).value as (options?: unknown) => ZlibBaseStream
export const createBrotliDecompress = createProperty(BrotliDecompress as never).value as (options?: unknown) => ZlibBaseStream

/** Gives a module object `createBrotliCompress` and `createBrotliDecompress` as Node does: enumerable and configurable, not writable. */
export function defineBrotliFactories (moduleObject: object): void {
  // orivon:locked-global -- `moduleObject` is a module object this package builds (the default export of zlib), never a page global; Node defines the two factories read-only
  Object.defineProperty(moduleObject, 'createBrotliCompress', { value: createBrotliCompress, enumerable: true, configurable: true, writable: false })
  // orivon:locked-global -- `moduleObject` is a module object this package builds (the default export of zlib), never a page global; Node defines the two factories read-only
  Object.defineProperty(moduleObject, 'createBrotliDecompress', { value: createBrotliDecompress, enumerable: true, configurable: true, writable: false })
}
