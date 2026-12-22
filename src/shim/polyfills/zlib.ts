// `zlib` module target (module-map.ts): Node's classes and one-shot functions, ported from its lib/zlib.js. gzip,
// deflate, raw and unzip are in zlib-classes.ts over zlib itself (../zlib/), Brotli in brotli.ts and Zstd in
// ../zstd/zstd.ts, all three on the one `ZlibBase` (zlib-base.ts).

import { nodeModule } from './module-proxy.js'
import { registerPart } from './process-slots.js'
import { codes } from './zlib-codes.js'
import {
  createDeflate, createDeflateRaw, createGunzip, createGzip, createInflate, createInflateRaw, createUnzip,
  Deflate, DeflateRaw, deflate, deflateRaw, deflateRawSync, deflateSync, defineZlibFactories, Gunzip, gunzip,
  gunzipSync, Gzip, gzip, gzipSync, Inflate, InflateRaw, inflate, inflateRaw, inflateRawSync, inflateSync, Unzip,
  unzip, unzipSync
} from './zlib-classes.js'
import { constants, defineFlatConstants, type ZlibConstants, type ZlibFlatConstants } from './zlib-constants.js'
import { crc32 } from './zlib-crc32.js'
import {
  BrotliCompress,
  BrotliDecompress,
  brotliCompress,
  brotliCompressSync,
  brotliDecompress,
  brotliDecompressSync,
  createBrotliCompress,
  createBrotliDecompress,
  defineBrotliFactories
} from './brotli.js'
import {
  ZstdCompress,
  ZstdDecompress,
  createZstdCompress,
  createZstdDecompress,
  defineZstdFactories,
  zstdCompress,
  zstdCompressSync,
  zstdDecompress,
  zstdDecompressSync
} from '../zstd/zstd.js'

export { codes, constants, crc32 }

export {
  createDeflate, createInflate, createDeflateRaw, createInflateRaw, createGzip, createGunzip, createUnzip,
  Deflate, Inflate, Gzip, Gunzip, DeflateRaw, InflateRaw, Unzip,
  deflate, deflateSync, gzip, gzipSync, deflateRaw, deflateRawSync, unzip, unzipSync, inflate, inflateSync,
  gunzip, gunzipSync, inflateRaw, inflateRawSync
}

export {
  BrotliCompress,
  BrotliDecompress,
  brotliCompress,
  brotliCompressSync,
  brotliDecompress,
  brotliDecompressSync,
  createBrotliCompress,
  createBrotliDecompress,
  ZstdCompress,
  ZstdDecompress,
  createZstdCompress,
  createZstdDecompress,
  zstdCompress,
  zstdCompressSync,
  zstdDecompress,
  zstdDecompressSync
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/zlib.js'

const known = {
  crc32,
  Deflate, Inflate, Gzip, Gunzip, DeflateRaw, InflateRaw, Unzip,
  BrotliCompress, BrotliDecompress, ZstdCompress, ZstdDecompress,
  deflate, deflateSync, gzip, gzipSync, deflateRaw, deflateRawSync, unzip, unzipSync, inflate, inflateSync,
  gunzip, gunzipSync, inflateRaw, inflateRawSync,
  brotliCompress, brotliCompressSync, brotliDecompress, brotliDecompressSync,
  zstdCompress, zstdCompressSync, zstdDecompress, zstdDecompressSync
}
defineZlibFactories(known)
defineBrotliFactories(known)
defineZstdFactories(known)
// orivon:locked-global -- `known` is the `zlib` module object an app imports, never a page global; Node defines `zlib.constants` read-only, enumerable and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })
// orivon:locked-global -- the same module object; Node defines `zlib.codes` read-only and enumerable
Object.defineProperty(known, 'codes', { value: codes, writable: false, enumerable: true, configurable: true })
defineFlatConstants(known)

const zlibModule = nodeModule('zlib', known as typeof known & { readonly constants: ZlibConstants } & ZlibFlatConstants)

// `process.binding('constants').zlib` is what the module's `constants` answers: Node's table of zlib-constants.ts.
registerPart('constants.zlib', zlibModule.constants)

export default zlibModule
