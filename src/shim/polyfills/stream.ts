// `stream` module target (module-map.ts): readable-stream 4's own stream object (Node 18's streams), with what Node 24.11.1
// has beyond it added on that object. No Proxy and no copy: `require('stream')`, `require('node:stream')` and an import's
// default are that one object for every caller, and its classes keep the identity apps subclass and compare. A member
// Node lacks reads `undefined`, as `support.json` says.
//
// Corrections, each measured against Node 24.11.1 (tests/stream-node-24.test.ts):
// - the package runs its callbacks through the `process` module it bundles, whose `nextTick` is a timer; here it is the
//   page's `process.nextTick`, so a stream's events interleave with promise continuations as they do on Node;
// - the default buffer is 64 KiB, as Node's on Linux (the package keeps 16 KiB);
// - `Readable.from` has Node 24's body (stream-from.ts);
// - `duplexPair` (stream-duplex-pair.ts) and the six `fromWeb`/`toWeb` adapters (stream-web.ts), which the package lacks
//   or leaves as stubs that throw;
// - `_isArrayBufferView`, `Writable#[Symbol.asyncDispose]` and `Readable#[Symbol.asyncDispose]` as async functions, and
//   `Duplex#destroy` the one of `Writable`; `Readable#asIndexedPairs`, which Node 24 removed, is gone.

import packageProcess from 'readable-stream/lib/internal/shims/process.js'
import stream from 'readable-stream/lib/stream.js'
import { abortError } from '../node-errors.js'
import { duplexPair } from './stream-duplex-pair.js'
import { readableFrom, type FromReadableClass } from './stream-from.js'
import { installWebAdapters } from './stream-web.js'

const { Duplex, Readable, Writable, finished } = stream

// A package's own `process` is the page's when the bundler resolved `process/` to the Node global; under a browser build
// it is a shim whose `nextTick` waits for a timer. Read at call time: the global is installed before any stream runs.
if ((packageProcess as unknown) !== globalThis.process) {
  const timerNextTick = packageProcess.nextTick
  packageProcess.nextTick = function nextTick (callback: (...args: unknown[]) => void, ...args: unknown[]): void {
    const page = (globalThis as { process?: { nextTick?: typeof process.nextTick } }).process
    if (typeof page?.nextTick === 'function') page.nextTick(callback, ...args)
    else (timerNextTick as (...args: unknown[]) => void)(callback, ...args)
  } as typeof packageProcess.nextTick
}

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
