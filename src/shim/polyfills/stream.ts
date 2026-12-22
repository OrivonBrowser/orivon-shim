// `stream` module target (module-map.ts): readable-stream 4's own stream object (Node 18's streams), with what Node 24.11.1
// has beyond it added on that object. No Proxy and no copy: `require('stream')`, `require('node:stream')` and an import's
// default are that one object for every caller, and its classes keep the identity apps subclass and compare. A member
// Node lacks reads `undefined`, as `support.json` says.
//
// Corrections, each measured against Node 24.11.1 (tests/stream-node-24.test.ts):
// - the package's `process` is the page's: the esbuild plugin resolves the `process/` the package asks for to the shim's
//   `process`, so a stream's callbacks run on the page's `process.nextTick` and interleave with promise continuations as
//   they do on Node, and `pipe` leaves the page's `process.stdout` open;
// - the default buffer is 64 KiB, as Node's on Linux (the package keeps 16 KiB);
// - `Readable.from` has Node 24's body (stream-from.ts);
// - `duplexPair` (stream-duplex-pair.ts) and the six `fromWeb`/`toWeb` adapters (stream-web.ts), which the package lacks
//   or leaves as stubs that throw;
// - `_isUint8Array` tells a Uint8Array by the typed array's tag, as Node does, so another realm's array is one and an object
//   that only inherits from `Uint8Array.prototype` is not, and `_uint8ArrayToBuffer` builds the buffer of what the array's
//   fields name, as Node does, so a value with no `buffer` is an empty buffer; `write`, `end`, `push` and `unshift` read `_isArrayBufferView` and
//   `_uint8ArrayToBuffer` at call time, as Node's do;
// - what a stream takes as a chunk, and says when it refuses one, and the `null` a write's callback is called with: Node 24's, not
//   the package's Node 18 (stream-chunks.ts);
// - `_isArrayBufferView`, `Writable#[Symbol.asyncDispose]` and `Readable#[Symbol.asyncDispose]` as async functions, and
//   `Duplex#destroy` the one of `Writable`; `Readable#asIndexedPairs`, which Node 24 removed, is gone.

import { Buffer } from 'buffer'
import stream from 'readable-stream/lib/stream.js'
import { abortError } from '../node-errors.js'
import { registerStreamClasses } from './process-slots.js'
import { installChunkChecks } from './stream-chunks.js'
import { duplexPair } from './stream-duplex-pair.js'
import { readableFrom, type FromReadableClass } from './stream-from.js'
import { installWebAdapters } from './stream-web.js'
import { pinNames } from '../pin-names.js'

const { Duplex, Readable, Writable, finished } = stream

stream.setDefaultHighWaterMark(false, 64 * 1024)
installChunkChecks()

Readable.from = function (iterable: unknown, options?: object) {
  return readableFrom(Readable as unknown as FromReadableClass, iterable, options) as unknown as InstanceType<typeof Readable>
} as typeof Readable.from

// process.stdout, stderr and stdin are streams of these two classes (globals.ts's stdio).
registerStreamClasses({ Writable, Readable })

delete (Readable.prototype as { asIndexedPairs?: unknown }).asIndexedPairs
Duplex.prototype.destroy = Writable.prototype.destroy as typeof Duplex.prototype.destroy

type Disposable = { destroyed: boolean, destroy: (error?: Error | null) => unknown }

type Disposal = (this: Disposable & { readableEnded: boolean, writableFinished: boolean }) => Promise<void>
;(Readable.prototype as unknown as Record<symbol, Disposal>)[Symbol.asyncDispose] = async function (this: Disposable & { readableEnded: boolean }): Promise<void> {
  let error: Error | null | undefined
  if (!this.destroyed) {
    error = this.readableEnded ? null : abortError()
    this.destroy(error)
  }
  await new Promise((resolve, reject) => { finished(this as never, (failure) => { if (failure !== null && failure !== undefined && failure !== error) reject(failure); else resolve(null) }) })
}

;(Writable.prototype as unknown as Record<symbol, Disposal>)[Symbol.asyncDispose] = async function (this: Disposable & { writableFinished: boolean }): Promise<void> {
  if (!this.destroyed) this.destroy(this.writableFinished ? null : abortError())
  await new Promise((resolve, reject) => { finished(this as never, (failure) => { if (failure !== null && failure !== undefined && (failure as Error).name !== 'AbortError') reject(failure); else resolve(null) }) })
}

installWebAdapters()

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get as (this: unknown) => unknown

stream.duplexPair = duplexPair
stream._isArrayBufferView = ArrayBuffer.isView
stream._isUint8Array = (value) => typedArrayTag.call(value) === 'Uint8Array'
stream._uint8ArrayToBuffer = (chunk) => {
  // Node's body is `new FastBuffer(chunk.buffer, chunk.byteOffset, chunk.byteLength)`: the view first, so a value that is no array gives what the constructor gives.
  const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

export { Duplex, Readable, Writable, finished, duplexPair }
export const { PassThrough, Stream, Transform, addAbortSignal, compose, destroy, getDefaultHighWaterMark, isDestroyed, isDisturbed, isErrored, isReadable, isWritable, pipeline, promises, setDefaultHighWaterMark } = stream
export const { _isArrayBufferView, _isUint8Array, _uint8ArrayToBuffer } = stream

// `WritableState` is reached through `Writable`, which the table below cannot name two levels deep.
pinNames(Writable, { 'WritableState#getBuffer': 'getBuffer' })

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(stream, {
  '(default)': 'Stream',
  Duplex: 'Duplex',
  'Duplex#setDefaultEncoding': 'setDefaultEncoding',
  PassThrough: 'PassThrough',
  Readable: 'Readable',
  'Readable#_undestroy': 'undestroy',
  'Readable#compose': 'compose',
  'Readable#destroy': 'destroy',
  'Readable#drop': 'drop',
  'Readable#every': 'every',
  'Readable#filter': 'filter',
  'Readable#find': 'find',
  'Readable#flatMap': 'flatMap',
  'Readable#forEach': 'forEach',
  'Readable#map': 'map',
  'Readable#reduce': 'reduce',
  'Readable#some': 'some',
  'Readable#take': 'take',
  'Readable#toArray': 'toArray',
  'Readable.ReadableState': 'ReadableState',
  'Readable._fromList': 'fromList',
  Stream: 'Stream',
  Transform: 'Transform',
  'Transform#_final': 'final',
  Writable: 'Writable',
  'Writable#_undestroy': 'undestroy',
  'Writable#setDefaultEncoding': 'setDefaultEncoding',
  'Writable.WritableState': 'WritableState',
  _isUint8Array: 'isUint8Array',
  _uint8ArrayToBuffer: '_uint8ArrayToBuffer',
  addAbortSignal: 'addAbortSignal',
  compose: 'compose',
  destroy: 'destroyer',
  duplexPair: 'duplexPair',
  finished: 'eos',
  'finished.finished': 'finished',
  getDefaultHighWaterMark: 'getDefaultHighWaterMark',
  isDestroyed: 'isDestroyed',
  isDisturbed: 'isDisturbed',
  isErrored: 'isErrored',
  isReadable: 'isReadable',
  isWritable: 'isWritable',
  pipeline: 'pipeline',
  'promises.finished': 'finished',
  'promises.pipeline': 'pipeline',
  setDefaultHighWaterMark: 'setDefaultHighWaterMark'
})
