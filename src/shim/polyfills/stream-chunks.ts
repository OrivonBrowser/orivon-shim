// What Node 24.11.1's streams do with a chunk and with the callback of a write, set on readable-stream 4's own classes
// (stream.ts). The package keeps Node 18's rules: a stream that is not in object mode takes a string, a Buffer or a
// Uint8Array, says so by naming those three, and calls a write's callback with no argument. Node 24 takes a string, a Buffer
// or any view of an ArrayBuffer (a TypedArray or a DataView, written as the Buffer over the same memory), says "Buffer,
// TypedArray, or DataView", and calls a write's callback, and the callback of `end`, with `null` when nothing went wrong.
//
// `write` and `end` (the package's `Duplex` holds copies of both, so each is set on both classes) and `push` and `unshift` are
// wrapped. A wrapper hands a view the package refuses on as the Buffer over its memory (`_isArrayBufferView` and
// `_uint8ArrayToBuffer` read at call time, as Node's body reads them; a Uint8Array is the package's to hand on), hands a callback on as one that is called with `null` for `undefined`, and refuses a
// chunk of another kind with Node's error, before the package can word it: a write throws it (after the check of the encoding,
// as Node orders them) and a push reports it through the stream's error path, as in the package. A string, a Buffer, `null`
// and a stream in object mode go straight through.

import { Buffer } from 'buffer'
import { errorOrDestroy } from 'readable-stream/lib/internal/streams/destroy.js'
import stream from 'readable-stream/lib/stream.js'
import { invalidArgType } from '../arg-errors.js'

const { Duplex, Readable, Writable } = stream

const KINDS = 'of type string or an instance of Buffer, TypedArray, or DataView'

interface WritableState { objectMode: boolean }
interface ReadableState { objectMode: boolean }
type Method = Function

/** `callback` as Node calls it: with `null` where the package calls it with nothing. */
function nullForNothing (callback: unknown): unknown {
  return typeof callback === 'function' ? (error?: unknown): void => { callback(error === undefined ? null : error) } : callback
}

/** A chunk the package takes as it stands: a string, or a Uint8Array (a Buffer is one), which it hands on as a Buffer. */
function packageTakes (chunk: unknown): boolean {
  return typeof chunk === 'string' || chunk instanceof Buffer || stream._isUint8Array(chunk)
}

/** The Buffer over the memory of a view the package refuses, as Node 24 writes one; anything else as it is. */
function bytesOf (chunk: unknown): unknown {
  if (chunk === null || chunk === undefined || packageTakes(chunk)) return chunk
  return stream._isArrayBufferView(chunk) ? stream._uint8ArrayToBuffer(chunk as Uint8Array) : chunk
}

/** A chunk Node 24 refuses: not a string, a Buffer, a view, or `null` (its own error). */
function refused (chunk: unknown): boolean {
  return chunk !== null && !packageTakes(chunk) && !stream._isArrayBufferView(chunk)
}

/** Whether Node would get past the encoding of a write, which it checks before the chunk. */
function knownEncoding (encoding: unknown): boolean {
  return typeof encoding === 'function' || !encoding || encoding === 'buffer' || Buffer.isEncoding(encoding as string)
}

/** Throws the error Node 24 throws for a chunk it refuses; an encoding Node refuses first is left to the package, which says so. */
function checkChunk (state: WritableState | undefined, chunk: unknown, encoding: unknown): unknown {
  if (state?.objectMode !== false) return chunk
  if (refused(chunk) && knownEncoding(encoding)) throw invalidArgType('chunk', KINDS, chunk)
  return bytesOf(chunk)
}

function checkedWrite (write: Method): Method {
  return function (this: { _writableState?: WritableState }, chunk: unknown, encoding: unknown, callback: unknown) {
    const bytes = checkChunk(this._writableState, chunk, encoding)
    if (typeof encoding === 'function') return Reflect.apply(write, this, [bytes, nullForNothing(encoding), callback])
    return Reflect.apply(write, this, [bytes, encoding, nullForNothing(callback)])
  }
}

function checkedEnd (end: Method): Method {
  return function (this: { _writableState?: WritableState }, chunk: unknown, encoding: unknown, callback: unknown) {
    if (typeof chunk === 'function') return Reflect.apply(end, this, [nullForNothing(chunk), encoding, callback])
    const bytes = chunk === undefined ? chunk : checkChunk(this._writableState, chunk, encoding)
    if (typeof encoding === 'function') return Reflect.apply(end, this, [bytes, nullForNothing(encoding), callback])
    return Reflect.apply(end, this, [bytes, encoding, nullForNothing(callback)])
  }
}

function checkedPush (push: Method): Method {
  return function (this: { _readableState?: ReadableState }, chunk: unknown, encoding: unknown) {
    if (chunk !== null && chunk !== undefined && !packageTakes(chunk) && this._readableState?.objectMode === false) {
      if (!stream._isArrayBufferView(chunk)) {
        errorOrDestroy(this, invalidArgType('chunk', KINDS, chunk))
        return false
      }
      chunk = stream._uint8ArrayToBuffer(chunk as Uint8Array)
    }
    return Reflect.apply(push, this, [chunk, encoding])
  }
}

/** Sets the wrappers on the classes of `readable-stream`'s stream object. */
export function installChunkChecks (): void {
  const write = checkedWrite(Writable.prototype.write)
  const end = checkedEnd(Writable.prototype.end)
  Writable.prototype.write = write as unknown as typeof Writable.prototype.write
  Writable.prototype.end = end as unknown as typeof Writable.prototype.end
  Duplex.prototype.write = write as unknown as typeof Duplex.prototype.write
  Duplex.prototype.end = end as unknown as typeof Duplex.prototype.end
  Readable.prototype.push = checkedPush(Readable.prototype.push) as unknown as typeof Readable.prototype.push
  Readable.prototype.unshift = checkedPush(Readable.prototype.unshift) as unknown as typeof Readable.prototype.unshift
}
