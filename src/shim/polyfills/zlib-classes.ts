// `zlib`'s gzip, deflate, inflate, raw and unzip classes and one-shot functions, ported from Node 24.11.1's
// lib/zlib.js over the ported `ZlibBase` (zlib-base.ts) and the port of its binding (../zlib/handle.ts). `Zlib` is
// the class between them, which holds `params()`; Brotli's classes stand on it too, as Node's do.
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

import { invalidProperty } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { DEFLATE, DEFLATERAW, GUNZIP, GZIP, INFLATE, INFLATERAW, UNZIP, ZlibNativeHandle } from '../zlib/handle.js'
import {
  checkRangesOrGetDefault, createConvenienceMethod, createProperty, deprecateInstantiation, isAnyArrayBuffer,
  processCallback, ZlibBase, type ZlibBaseOptions, type ZlibBaseStream
} from './zlib-base.js'

const Z_NO_FLUSH = 0
const Z_SYNC_FLUSH = 2
const Z_FULL_FLUSH = 3
const Z_FINISH = 4
const Z_MIN_WINDOWBITS = 8
const Z_MAX_WINDOWBITS = 15
const Z_DEFAULT_WINDOWBITS = 15
const Z_MIN_LEVEL = -1
const Z_MAX_LEVEL = 9
const Z_DEFAULT_COMPRESSION = -1
const Z_MIN_MEMLEVEL = 1
const Z_MAX_MEMLEVEL = 9
const Z_DEFAULT_MEMLEVEL = 8
const Z_DEFAULT_STRATEGY = 0
const Z_FIXED = 4

const zlibDefaultOpts = { flush: Z_NO_FLUSH, finishFlush: Z_FINISH, fullFlush: Z_FULL_FLUSH }

export interface ZlibOptions extends ZlibBaseOptions {
  windowBits?: number
  level?: number
  memLevel?: number
  strategy?: number
  dictionary?: unknown
}

/** A stream of a `Zlib` subclass: the base stream, and the fields `params()` keeps. */
export type ZlibStream = ZlibBaseStream & { _level?: number, _strategy?: number, _mode?: number }

export function Zlib (this: ZlibStream, opts: ZlibOptions | undefined, mode: number): void {
  let windowBits = Z_DEFAULT_WINDOWBITS
  let level = Z_DEFAULT_COMPRESSION
  let memLevel = Z_DEFAULT_MEMLEVEL
  let strategy = Z_DEFAULT_STRATEGY
  let dictionary: unknown

  if (opts) {
    // windowBits is special. On the compression side, 0 is an invalid value. But on the decompression side, a value
    // of 0 tells zlib to use the window size in the header of the compressed stream.
    if ((opts.windowBits === null || opts.windowBits === undefined || opts.windowBits === 0) &&
        (mode === INFLATE || mode === GUNZIP || mode === UNZIP)) {
      windowBits = 0
    } else {
      // `{ windowBits: 8 }` is valid for deflate but not gzip.
      const min = Z_MIN_WINDOWBITS + (mode === GZIP ? 1 : 0)
      windowBits = checkRangesOrGetDefault(opts.windowBits, 'windowBits', min, Z_MAX_WINDOWBITS, Z_DEFAULT_WINDOWBITS)
    }
    level = checkRangesOrGetDefault(opts.level, 'level', Z_MIN_LEVEL, Z_MAX_LEVEL, Z_DEFAULT_COMPRESSION)
    memLevel = checkRangesOrGetDefault(opts.memLevel, 'memLevel', Z_MIN_MEMLEVEL, Z_MAX_MEMLEVEL, Z_DEFAULT_MEMLEVEL)
    strategy = checkRangesOrGetDefault(opts.strategy, 'strategy', Z_DEFAULT_STRATEGY, Z_FIXED, Z_DEFAULT_STRATEGY)

    dictionary = opts.dictionary
    if (dictionary !== undefined && !ArrayBuffer.isView(dictionary)) {
      if (!isAnyArrayBuffer(dictionary)) {
        throw invalidProperty('options.dictionary', 'an instance of Buffer, TypedArray, DataView, or ArrayBuffer', dictionary)
      }
      dictionary = new Uint8Array(dictionary as ArrayBuffer)
    }
  }

  const handle = new ZlibNativeHandle(mode)
  this._writeState = new Uint32Array(2)
  handle.init(windowBits, level, memLevel, strategy, this._writeState, processCallback, dictionary as ArrayBufferView | undefined)

  Reflect.apply(ZlibBase, this, [opts, mode, handle, zlibDefaultOpts])

  this._level = level
  this._strategy = strategy
  this._mode = mode
}
Object.setPrototypeOf(Zlib.prototype, ZlibBase.prototype)
Object.setPrototypeOf(Zlib, ZlibBase)
Object.defineProperty(Zlib, 'name', { value: 'Zlib', configurable: true })

/** Runs once the flush `params()` asked for has been written: the library is not told while a write is in flight. */
function paramsAfterFlushCallback (this: ZlibStream, level: number, strategy: number, callback: (() => void) | undefined): void {
  if (this._handle === null) throw codedError(Error, 'ERR_INTERNAL_ASSERTION', 'zlib binding closed\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n')
  ;(this._handle as unknown as { params: (level: number, strategy: number) => void }).params(level, strategy)
  if (!this.destroyed) {
    this._level = level
    this._strategy = strategy
    if (callback) callback()
  }
}

;(Zlib.prototype as unknown as Record<string, unknown>).params = function params (this: ZlibStream, level: number, strategy: number, callback?: () => void): void {
  checkRangesOrGetDefault(level, 'level', Z_MIN_LEVEL, Z_MAX_LEVEL, undefined as never, false)
  checkRangesOrGetDefault(strategy, 'strategy', Z_DEFAULT_STRATEGY, Z_FIXED, undefined as never, false)

  if (this._level !== level || this._strategy !== strategy) {
    this.flush(Z_SYNC_FLUSH, paramsAfterFlushCallback.bind(this, level, strategy, callback))
  } else {
    process.nextTick(callback as () => void)
  }
}

type StreamClass = new (options?: unknown) => ZlibStream

/** One of the seven classes: callable without `new`, which warns (DEP0184). */
function zlibClass (name: string, mode: number): StreamClass {
  const made = function (this: ZlibStream | undefined, opts?: ZlibOptions): unknown {
    if (mode === DEFLATERAW && opts && opts.windowBits === 8) opts.windowBits = 9
    if (!(this instanceof made)) return deprecateInstantiation(made as never, 'DEP0184', opts)
    Reflect.apply(Zlib, this, [opts, mode])
    return undefined
  }
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  Object.setPrototypeOf(made.prototype as object, Zlib.prototype)
  Object.setPrototypeOf(made, Zlib)
  return made as unknown as StreamClass
}

export const Deflate = zlibClass('Deflate', DEFLATE)
export const Inflate = zlibClass('Inflate', INFLATE)
export const Gzip = zlibClass('Gzip', GZIP)
export const Gunzip = zlibClass('Gunzip', GUNZIP)
export const DeflateRaw = zlibClass('DeflateRaw', DEFLATERAW)
export const InflateRaw = zlibClass('InflateRaw', INFLATERAW)
export const Unzip = zlibClass('Unzip', UNZIP)

type OneShot = (buffer: unknown, options?: unknown) => any
type Done = (error: (Error & { code?: string, errno?: number }) | null, result?: any) => void
interface WithCallback {
  (buffer: unknown, callback: Done): void
  (buffer: unknown, options: unknown, callback?: Done): void
}

const later = (ctor: StreamClass): WithCallback => createConvenienceMethod(ctor, false) as unknown as WithCallback
const now = (ctor: StreamClass): OneShot => createConvenienceMethod(ctor, true) as OneShot

export const deflate = later(Deflate)
export const deflateSync = now(Deflate)
export const gzip = later(Gzip)
export const gzipSync = now(Gzip)
export const deflateRaw = later(DeflateRaw)
export const deflateRawSync = now(DeflateRaw)
export const unzip = later(Unzip)
export const unzipSync = now(Unzip)
export const inflate = later(Inflate)
export const inflateSync = now(Inflate)
export const gunzip = later(Gunzip)
export const gunzipSync = now(Gunzip)
export const inflateRaw = later(InflateRaw)
export const inflateRawSync = now(InflateRaw)

const factory = (ctor: StreamClass): (options?: unknown) => ZlibStream => createProperty(ctor).value as (options?: unknown) => ZlibStream

export const createDeflate = factory(Deflate)
export const createInflate = factory(Inflate)
export const createDeflateRaw = factory(DeflateRaw)
export const createInflateRaw = factory(InflateRaw)
export const createGzip = factory(Gzip)
export const createGunzip = factory(Gunzip)
export const createUnzip = factory(Unzip)

/** Gives a module object the seven `createXxx` as Node does: enumerable and configurable, not writable. */
export function defineZlibFactories (moduleObject: object): void {
  const factories = { createDeflate, createInflate, createDeflateRaw, createInflateRaw, createGzip, createGunzip, createUnzip }
  for (const [name, value] of Object.entries(factories)) {
    // orivon:locked-global -- `moduleObject` is a module object this package builds (the default export of zlib), never a page global; Node defines the factories read-only
    Object.defineProperty(moduleObject, name, { value, enumerable: true, configurable: true, writable: false })
  }
}
