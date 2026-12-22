// `zlib` module target (module-map.ts): Node's classes and one-shot functions, ported from its lib/zlib.js. gzip,
// deflate, raw and unzip are in zlib-classes.ts over zlib itself (../zlib/), Brotli in brotli.ts and Zstd in
// ../zstd/zstd.ts, all three on the one `ZlibBase` (zlib-base.ts).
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
import { pinNames } from '../pin-names.js'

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

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(zlibModule, {
  BrotliCompress: 'BrotliCompress',
  BrotliDecompress: 'BrotliDecompress',
  Deflate: 'Deflate',
  DeflateRaw: 'DeflateRaw',
  Gunzip: 'Gunzip',
  Gzip: 'Gzip',
  Inflate: 'Inflate',
  InflateRaw: 'InflateRaw',
  Unzip: 'Unzip',
  ZstdCompress: 'ZstdCompress',
  ZstdDecompress: 'ZstdDecompress',
  brotliCompress: 'asyncBufferWrapper',
  brotliCompressSync: 'syncBufferWrapper',
  brotliDecompress: 'asyncBufferWrapper',
  brotliDecompressSync: 'syncBufferWrapper',
  crc32: 'crc32',
  createDeflate: 'createDeflate',
  createDeflateRaw: 'createDeflateRaw',
  createGunzip: 'createGunzip',
  createGzip: 'createGzip',
  createInflate: 'createInflate',
  createInflateRaw: 'createInflateRaw',
  createUnzip: 'createUnzip',
  deflate: 'asyncBufferWrapper',
  deflateRaw: 'asyncBufferWrapper',
  deflateRawSync: 'syncBufferWrapper',
  deflateSync: 'syncBufferWrapper',
  gunzip: 'asyncBufferWrapper',
  gunzipSync: 'syncBufferWrapper',
  gzip: 'asyncBufferWrapper',
  gzipSync: 'syncBufferWrapper',
  inflate: 'asyncBufferWrapper',
  inflateRaw: 'asyncBufferWrapper',
  inflateRawSync: 'syncBufferWrapper',
  inflateSync: 'syncBufferWrapper',
  unzip: 'asyncBufferWrapper',
  unzipSync: 'syncBufferWrapper',
  zstdCompress: 'asyncBufferWrapper',
  zstdCompressSync: 'syncBufferWrapper',
  zstdDecompress: 'asyncBufferWrapper',
  zstdDecompressSync: 'syncBufferWrapper'
})
