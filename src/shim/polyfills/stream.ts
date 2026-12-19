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
// - `_isArrayBufferView`, `Writable#[Symbol.asyncDispose]` and `Readable#[Symbol.asyncDispose]` as async functions, and
//   `Duplex#destroy` the one of `Writable`; `Readable#asIndexedPairs`, which Node 24 removed, is gone.

import stream from 'readable-stream/lib/stream.js'
import { abortError } from '../node-errors.js'
import { duplexPair } from './stream-duplex-pair.js'
import { readableFrom, type FromReadableClass } from './stream-from.js'
import { installWebAdapters } from './stream-web.js'

const { Duplex, Readable, Writable, finished } = stream

stream.setDefaultHighWaterMark(false, 64 * 1024)

Readable.from = function (iterable: unknown, options?: object) {
  return readableFrom(Readable as unknown as FromReadableClass, iterable, options) as unknown as InstanceType<typeof Readable>
} as typeof Readable.from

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

stream.duplexPair = duplexPair
stream._isArrayBufferView = ArrayBuffer.isView

export { Duplex, Readable, Writable, finished, duplexPair }
export const { PassThrough, Stream, Transform, addAbortSignal, compose, destroy, getDefaultHighWaterMark, isDestroyed, isDisturbed, isErrored, isReadable, isWritable, pipeline, promises, setDefaultHighWaterMark } = stream
export const { _isArrayBufferView, _isUint8Array, _uint8ArrayToBuffer } = stream

export default stream
