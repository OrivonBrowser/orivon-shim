// `zlib`'s Zstd members, ported from Node 24.11.1's lib/zlib.js over the engine's handle: the two stream classes,
// the `create*` constructors and the one-shot functions, built exactly as Node builds them.

import { invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { createConvenienceMethod, createProperty, processCallback, ZlibBase, type ZlibBaseOptions, type ZlibDefaultFlush } from '../polyfills/zlib-base.js'
import { ZstdHandle } from './handle.js'

/** Node's stream modes for a zstd stream (`zlib.constants`), and the end directives its flush levels are. */
const ZSTD_COMPRESS = 10
const ZSTD_DECOMPRESS = 11
const ZSTD_E_CONTINUE = 0
const ZSTD_E_FLUSH = 1
const ZSTD_E_END = 2
/** The highest `ZSTD_c_*` and `ZSTD_d_*` constant: the largest key a stream's `params` may name. */
const MAX_COMPRESS_PARAMETER = 402
const MAX_DECOMPRESS_PARAMETER = 100

const zstdDefaultOpts: ZlibDefaultFlush = {
  flush: ZSTD_E_CONTINUE,
  finishFlush: ZSTD_E_END,
  fullFlush: ZSTD_E_FLUSH
}

interface ZstdOptions extends ZlibBaseOptions {
  params?: Record<string, unknown>
  pledgedSrcSize?: unknown
  dictionary?: unknown
}

class Zstd extends (ZlibBase as unknown as new (opts: ZlibBaseOptions | undefined, mode: number, handle: ZstdHandle, defaults: ZlibDefaultFlush) => object) {
  constructor (opts: ZstdOptions | undefined, mode: number, initParamsArray: Uint32Array, maxParam: number) {
    initParamsArray.fill(-1)
    if (opts?.params) {
      Object.keys(opts.params).forEach((origKey) => {
        const key = +origKey
        if (Number.isNaN(key) || key < 0 || key > maxParam || ((initParamsArray[key] ?? 0) | 0) !== -1) {
          throw codedError(RangeError, 'ERR_ZSTD_INVALID_PARAM', `${origKey} is not a valid zstd parameter`)
        }
        const value = opts.params![origKey]
        if (typeof value !== 'number' && typeof value !== 'boolean') throw invalidOption('params[key]', 'of type number', value)
        initParamsArray[key] = value as number
      })
    }

    const handle = new ZstdHandle(mode === ZSTD_COMPRESS)
    const writeState = new Uint32Array(2)
    const dictionary = opts?.dictionary
    handle.init(
      initParamsArray,
      opts?.pledgedSrcSize ?? undefined,
      writeState,
      processCallback,
      dictionary && ArrayBuffer.isView(dictionary) ? dictionary : undefined
    )

    super(opts, mode, handle, zstdDefaultOpts)
    ;(this as unknown as { _writeState: Uint32Array })._writeState = writeState
  }
}

const zstdInitCParamsArray = new Uint32Array(MAX_COMPRESS_PARAMETER + 1)

export class ZstdCompress extends Zstd {
  constructor (opts?: ZstdOptions) {
    super(opts, ZSTD_COMPRESS, zstdInitCParamsArray, MAX_COMPRESS_PARAMETER)
  }
}

const zstdInitDParamsArray = new Uint32Array(MAX_DECOMPRESS_PARAMETER + 1)

export class ZstdDecompress extends Zstd {
  constructor (opts?: ZstdOptions) {
    super(opts, ZSTD_DECOMPRESS, zstdInitDParamsArray, MAX_DECOMPRESS_PARAMETER)
  }
}

const createZstdCompressDescriptor = createProperty(ZstdCompress as never)
const createZstdDecompressDescriptor = createProperty(ZstdDecompress as never)

export const createZstdCompress = createZstdCompressDescriptor.value as (options?: ZstdOptions) => ZstdCompress
export const createZstdDecompress = createZstdDecompressDescriptor.value as (options?: ZstdOptions) => ZstdDecompress

/** Gives a module object `createZstdCompress` and `createZstdDecompress` as Node does: enumerable and configurable, not writable. */
export function defineZstdFactories (moduleObject: object): void {
  // orivon:locked-global -- `moduleObject` is a module object this package builds (the default export of zlib), never a page global; Node defines the two factories read-only
  Object.defineProperty(moduleObject, 'createZstdCompress', { value: createZstdCompress, enumerable: true, configurable: true, writable: false })
  // orivon:locked-global -- `moduleObject` is a module object this package builds (the default export of zlib), never a page global; Node defines the two factories read-only
  Object.defineProperty(moduleObject, 'createZstdDecompress', { value: createZstdDecompress, enumerable: true, configurable: true, writable: false })
}

export const zstdCompress = createConvenienceMethod(ZstdCompress as never, false)
export const zstdCompressSync = createConvenienceMethod(ZstdCompress as never, true)
export const zstdDecompress = createConvenienceMethod(ZstdDecompress as never, false)
export const zstdDecompressSync = createConvenienceMethod(ZstdDecompress as never, true)
