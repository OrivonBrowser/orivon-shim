// `zlib` module target (module-map.ts): browserify-zlib, which is gzip and
// deflate only, with Node's Brotli members added from brotli.ts and its Zstd
// members from ../zstd/zstd.ts: the package predates both
// (docs/planning/shim-dependency-review.md).
//
// The one-shot functions are wrapped so their input may be any ArrayBufferView or an ArrayBuffer,
// as in Node. The package takes a string or a Buffer only, and a library that hands over the plain
// Uint8Array it collected from a response (ethers' gunzipSync does) would be refused.

import browserifyZlib from 'browserify-zlib'
import { finished } from 'stream'
import { nodeModule } from './module-proxy.js'
import { registerPart } from './process-slots.js'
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

type Callback = (error?: Error | null) => void
interface ZlibEngine {
  _handle?: { close: () => void } | null
  destroy: (error?: Error | null) => void
}

// browserify-zlib's `close` closes the engine and emits 'close' itself, and its constructor calls it when the stream
// ends; the page's stream (readable-stream 4) destroys a stream that has ended and emits 'close' too, so a stream that
// ended closed twice, and `destroy()` left the engine open. These three are Node's `ZlibBase`: `close(cb)` is a
// `destroy()` that calls back once the stream is closed, `_destroy` closes the engine, and `_final` lets the stream
// finish before the flush at its end pushes the last block, so 'finish' comes before 'end' as it does in Node.
const zlibPrototype = Object.getPrototypeOf(browserifyZlib.Gzip.prototype) as {
  close: (this: ZlibEngine, callback?: Callback) => void
  _destroy: (this: ZlibEngine, error: Error | null, callback: Callback) => void
  _final: (callback: Callback) => void
}
zlibPrototype.close = function close (callback) {
  if (callback !== undefined) (finished as unknown as (stream: unknown, callback: Callback) => void)(this, callback)
  this.destroy()
}
zlibPrototype._destroy = function _destroy (error, callback) {
  // The engine is already gone after an error of its own or a synchronous call.
  if (this._handle != null) {
    this._handle.close()
    this._handle = null
  }
  callback(error)
}
zlibPrototype._final = function _final (callback) {
  callback()
}

/** The Buffer class the package itself checks for, found from what it returns: the page and the package may not share one. */
let packageBuffer: { from: (...args: unknown[]) => unknown, isBuffer: (value: unknown) => boolean } | undefined
function bufferClass (): NonNullable<typeof packageBuffer> {
  packageBuffer ??= (browserifyZlib.deflateSync('') as unknown as { constructor: NonNullable<typeof packageBuffer> }).constructor
  return packageBuffer
}

function asBuffer (input: unknown): unknown {
  if (input instanceof ArrayBuffer) return bufferClass().from(input)
  if (ArrayBuffer.isView(input) && !bufferClass().isBuffer(input)) return bufferClass().from(input.buffer, input.byteOffset, input.byteLength)
  return input
}

function acceptingViews<F> (fn: F): F {
  return ((first: unknown, ...rest: unknown[]) => (fn as unknown as (...args: unknown[]) => unknown)(asBuffer(first), ...rest)) as unknown as F
}

export { constants, crc32 }

export const {
  createDeflate, createInflate, createDeflateRaw, createInflateRaw, createGzip, createGunzip, createUnzip,
  Deflate, Inflate, Gzip, Gunzip, DeflateRaw, InflateRaw, Unzip
} = browserifyZlib

export const deflate = acceptingViews(browserifyZlib.deflate)
export const deflateSync = acceptingViews(browserifyZlib.deflateSync)
export const gzip = acceptingViews(browserifyZlib.gzip)
export const gzipSync = acceptingViews(browserifyZlib.gzipSync)
export const deflateRaw = acceptingViews(browserifyZlib.deflateRaw)
export const deflateRawSync = acceptingViews(browserifyZlib.deflateRawSync)
export const unzip = acceptingViews(browserifyZlib.unzip)
export const unzipSync = acceptingViews(browserifyZlib.unzipSync)
export const inflate = acceptingViews(browserifyZlib.inflate)
export const inflateSync = acceptingViews(browserifyZlib.inflateSync)
export const gunzip = acceptingViews(browserifyZlib.gunzip)
export const gunzipSync = acceptingViews(browserifyZlib.gunzipSync)
export const inflateRaw = acceptingViews(browserifyZlib.inflateRaw)
export const inflateRawSync = acceptingViews(browserifyZlib.inflateRawSync)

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
  ...browserifyZlib,
  deflate, deflateSync, gzip, gzipSync, deflateRaw, deflateRawSync, unzip, unzipSync, inflate, inflateSync,
  gunzip, gunzipSync, inflateRaw, inflateRawSync, crc32,
  BrotliCompress,
  BrotliDecompress,
  brotliCompress,
  brotliCompressSync,
  brotliDecompress,
  brotliDecompressSync,
  ZstdCompress,
  ZstdDecompress,
  zstdCompress,
  zstdCompressSync,
  zstdDecompress,
  zstdDecompressSync
}
// The package's flat `Z_*` constants (and its own `Zlib` binding) give way to the aliases Node has: the same names
// `constants` holds but the Brotli ones, hidden from enumeration (zlib-constants.ts). The two Zstd classes begin with
// a Z as well, so the names removed are the package's own.
for (const name of Object.keys(known)) if (name === 'Zlib' || name.startsWith('Z_')) delete (known as Record<string, unknown>)[name]
defineFlatConstants(known)
defineBrotliFactories(known)
defineZstdFactories(known)
// orivon:locked-global -- `known` is the `zlib` module object an app imports, never a page global; Node defines `zlib.constants` read-only, enumerable and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })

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
