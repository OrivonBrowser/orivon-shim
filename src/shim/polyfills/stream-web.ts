// The Web Streams adapters of the page's `stream` (stream.ts): `Readable.fromWeb`/`toWeb`, `Writable.fromWeb`/`toWeb` and
// `Duplex.fromWeb`/`toWeb`, over the platform's ReadableStream and WritableStream. readable-stream 4 leaves them as
// stubs that throw. Ported from Node's lib/internal/webstreams/adapters.js (MIT, Node.js contributors): the six
// functions of the Node streams side, with the same options, validation messages, queuing strategies and error mapping.
// Node's two functions over its internal StreamBase handles have nothing to adapt here and are not ported.

import { Buffer } from 'buffer'
import stream from 'readable-stream/lib/stream.js'
import { invalidArgType, invalidOption, receivedText } from '../arg-errors.js'
import { abortError, codedError } from '../node-errors.js'

const { Duplex, Readable, Writable, destroy, finished, isDestroyed, isReadable, isWritable } = stream

type Callback = (error?: Error | null) => void

interface Resolvers { promise: Promise<void>, resolve: () => void, reject: (error: unknown) => void }

interface WritableController { error: (reason?: unknown) => void }
interface ReadableController { enqueue: (chunk: unknown) => void, close: () => void, error: (reason?: unknown) => void, readonly desiredSize: number | null }

const encoder = new TextEncoder()

/** The negative zlib codes and Z_NEED_DICT: a zlib stream's failure is a TypeError of the web streams, with the stream's error as cause. */
const ZLIB_FAILURES = new Set(['Z_ERRNO', 'Z_STREAM_ERROR', 'Z_DATA_ERROR', 'Z_MEM_ERROR', 'Z_BUF_ERROR', 'Z_VERSION_ERROR', 'Z_NEED_DICT'])

function withResolvers (): Resolvers {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise })
  return { promise, resolve, reject }
}

function brand (value: unknown, name: string): boolean {
  return typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === `[object ${name}]`
}

const isReadableStream = (value: unknown): boolean => brand(value, 'ReadableStream')
const isWritableStream = (value: unknown): boolean => brand(value, 'WritableStream')

/** Node's `normalizeEncoding(encoding) === 'utf8'`: an absent or empty encoding is UTF-8 too. */
function isUtf8 (encoding: unknown): boolean {
  if (encoding === undefined || encoding === null || encoding === '') return true
  const lower = String(encoding).toLowerCase()
  return lower === 'utf8' || lower === 'utf-8'
}

function isWritableEnded (writable: { writableEnded?: unknown, _writableState?: { ended?: unknown, errored?: unknown } }): boolean | null {
  if (writable.writableEnded === true) return true
  const state = writable._writableState
  if (state?.errored !== undefined && state.errored !== null) return false
  return typeof state?.ended === 'boolean' ? state.ended : null
}

function validateObject (value: unknown, name: string): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidArgType(name, 'of type object', value)
}

function validateBoolean (value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw invalidOption(name.replace(/^options\./, ''), 'of type boolean', value)
}

/** `The "pair.readable" property must be ...`: Node words a name with a dot as a property. */
function invalidProperty (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" property must be ${expected}. ${receivedText(value)}`)
}

function prematureClose (): Error & { code: string } {
  return codedError(Error, 'ERR_STREAM_PREMATURE_CLOSE', 'Premature close')
}

/** What the web streams see of an error of a Node stream: a premature close is an AbortError, a zlib failure a TypeError, the rest as it is. */
function handleKnownInternalErrors (cause: (Error & { code?: string }) | null | undefined): unknown {
  if (cause?.code === 'ERR_STREAM_PREMATURE_CLOSE') return abortError(cause)
  if (cause?.code !== undefined && ZLIB_FAILURES.has(cause.code)) {
    const error = new TypeError(undefined, { cause }) as TypeError & { code?: string }
    error.code = cause.code
    return error
  }
  return cause
}

/** A function of a callback that runs in a promise context: what it throws escapes the promise and is handled on its own. */
function guarded (callback: Callback, onThrow: (error: unknown) => void): (error?: Error | null) => void {
  return (error) => {
    try {
      callback(error)
    } catch (thrown) {
      onThrow(thrown)
    }
  }
}

function toUint8Array (chunk: string, encoding: unknown): Uint8Array {
  if (isUtf8(encoding)) return encoder.encode(chunk)
  const bytes = Buffer.from(chunk, encoding as BufferEncoding)
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

interface NodeWritable { write: (chunk: unknown) => boolean, on: (event: string, listener: (...args: unknown[]) => void) => unknown, end: () => void, readonly writableNeedDrain: boolean, readonly writableHighWaterMark: number, readonly writableObjectMode: boolean }
interface NodeReadable { pause: () => void, resume: () => void, on: (event: string, listener: (...args: unknown[]) => void) => unknown, readonly readableObjectMode: boolean, readonly readableHighWaterMark: number, _readableState?: unknown }

export function newWritableStreamFromStreamWritable (streamWritable: NodeWritable): WritableStream {
  // A Duplex built with `writable: false` still passes: it gives a closed WritableStream.
  const looksWritable = typeof (streamWritable as { write?: unknown } | null | undefined)?.write === 'function' && typeof (streamWritable as { on?: unknown }).on === 'function'
  if (!looksWritable) throw invalidArgType('streamWritable', 'an stream.Writable', streamWritable)

  if (isDestroyed(streamWritable as never) || !isWritable(streamWritable as never)) {
    const closedWritable = new WritableStream()
    void closedWritable.close()
    return closedWritable
  }

  const highWaterMark = streamWritable.writableHighWaterMark
  const strategy = streamWritable.writableObjectMode ? new CountQueuingStrategy({ highWaterMark }) : { highWaterMark }

  let controller: WritableController | undefined
  let backpressurePromise: Resolvers | undefined
  let closed: Resolvers | undefined

  function onDrain (): void {
    backpressurePromise?.resolve()
  }

  const cleanup = (finished as unknown as (target: unknown, callback: Callback) => () => void)(streamWritable, (failure) => {
    const error = handleKnownInternalErrors(failure)
    cleanup()
    // A legacy stream may emit 'error' again after finished is called.
    streamWritable.on('error', () => {})
    if (error !== null && error !== undefined) {
      backpressurePromise?.reject(error)
      // The close of the WritableStream had already started: reject it too.
      if (closed !== undefined) {
        closed.reject(error)
        closed = undefined
      }
      controller?.error(error)
      controller = undefined
      return
    }
    if (closed !== undefined) {
      closed.resolve()
      closed = undefined
      return
    }
    controller?.error(abortError())
    controller = undefined
  })

  streamWritable.on('drain', onDrain)

  return new WritableStream({
    start (c: WritableController) { controller = c },

    // A stream that already waits for a drain is written to after it: Node 24.11.1 drops that chunk.
    write (chunk: unknown) {
      const drained = async (): Promise<unknown> => {
        backpressurePromise = withResolvers()
        return await backpressurePromise.promise.finally(() => { backpressurePromise = undefined })
      }
      const send = (): Promise<unknown> | undefined => streamWritable.write(chunk) ? undefined : drained()
      return streamWritable.writableNeedDrain ? drained().then(send) : send()
    },

    abort (reason: unknown) {
      (destroy as unknown as (target: unknown, error?: unknown) => void)(streamWritable, reason)
    },

    close () {
      if (closed === undefined && isWritableEnded(streamWritable as never) !== true) {
        closed = withResolvers()
        streamWritable.end()
        return closed.promise
      }
      controller = undefined
      return Promise.resolve()
    }
  } as UnderlyingSink, strategy)
}

interface WritableOptions { decodeStrings?: boolean, highWaterMark?: number, objectMode?: boolean, signal?: AbortSignal }

export function newStreamWritableFromWritableStream (writableStream: WritableStream, options: WritableOptions = {}): InstanceType<typeof Writable> {
  if (!isWritableStream(writableStream)) throw invalidArgType('writableStream', 'an instance of WritableStream', writableStream)

  validateObject(options, 'options')
  const { highWaterMark, decodeStrings = true, objectMode = false, signal } = options
  validateBoolean(objectMode, 'options.objectMode')
  validateBoolean(decodeStrings, 'options.decodeStrings')

  const writer = writableStream.getWriter()
  let closed = false

  const writable: InstanceType<typeof Writable> = new Writable({
    highWaterMark,
    objectMode,
    decodeStrings,
    signal,

    writev (chunks: Array<{ chunk: unknown }>, callback: Callback) {
      const done = (errors: unknown): void => {
        const failures = (Array.isArray(errors) ? errors : [errors]).filter((e: unknown) => e !== undefined && e !== null && e !== false)
        try {
          callback(failures.length === 0 ? undefined : failures as unknown as Error)
        } catch (error) {
          // Outside the promise, so a throw is no unhandled rejection.
          process.nextTick(() => destroy(writable, error as Error))
        }
      }
      writer.ready.then(
        () => Promise.all(chunks.map((data) => writer.write(data.chunk as never))).then(done, done),
        done)
    },

    write (chunk: unknown, encoding: unknown, callback: Callback) {
      if (typeof chunk === 'string' && decodeStrings && !objectMode) chunk = toUint8Array(chunk, encoding)
      const done = guarded(callback, (error) => { destroy(writable, error as Error) })
      writer.ready.then(() => writer.write(chunk as never).then(() => { done() }, done), done)
    },

    destroy (error: Error | null, callback: Callback) {
      const done = (): void => {
        try {
          callback(error)
        } catch (thrown) {
          process.nextTick(() => { throw thrown })
        }
      }
      if (!closed) {
        if (error !== null && error !== undefined) writer.abort(error).then(done, done)
        else writer.close().then(done, done)
        return
      }
      done()
    },

    final (callback: Callback) {
      const done = guarded(callback, (error) => { process.nextTick(() => destroy(writable, error as Error)) })
      if (!closed) writer.close().then(() => { done() }, done)
    }
  } as never)

  writer.closed.then(
    () => {
      // The WritableStream closed before the stream.Writable was ended.
      closed = true
      if (isWritableEnded(writable as never) !== true) destroy(writable, prematureClose())
    },
    (error: unknown) => {
      // It errored before the stream.Writable was destroyed.
      closed = true
      destroy(writable, error as Error)
    })

  return writable
}

interface ReadableStreamOptions { strategy?: QueuingStrategy }

export function newReadableStreamFromStreamReadable (streamReadable: NodeReadable, options: ReadableStreamOptions = {}): ReadableStream {
  // A Duplex built with `readable: false` still passes: it gives a closed ReadableStream.
  if (typeof streamReadable?._readableState !== 'object') throw invalidArgType('streamReadable', 'an stream.Readable', streamReadable)

  if (isDestroyed(streamReadable as never) || !isReadable(streamReadable as never)) {
    const closedReadable = new ReadableStream()
    void closedReadable.cancel()
    return closedReadable
  }

  const objectMode = streamReadable.readableObjectMode
  const highWaterMark = streamReadable.readableHighWaterMark

  const strategy = options?.strategy ?? (objectMode ? new CountQueuingStrategy({ highWaterMark }) : new ByteLengthQueuingStrategy({ highWaterMark }))

  let controller: ReadableController
  let wasCanceled = false

  function onData (chunk: unknown): void {
    // A Buffer is copied, to detach it from the pool.
    if (Buffer.isBuffer(chunk) && !objectMode) chunk = new Uint8Array(chunk)
    controller.enqueue(chunk)
    if ((controller.desiredSize ?? 0) <= 0) streamReadable.pause()
  }

  streamReadable.pause()

  const cleanup = (finished as unknown as (target: unknown, callback: Callback) => () => void)(streamReadable, (failure) => {
    const error = handleKnownInternalErrors(failure)
    cleanup()
    streamReadable.on('error', () => {})
    if (error !== null && error !== undefined && error !== false) {
      controller.error(error)
      return
    }
    if (wasCanceled) return
    controller.close()
  })

  streamReadable.on('data', onData as (...args: unknown[]) => void)

  return new ReadableStream({
    start (c: ReadableController) { controller = c },
    pull () { streamReadable.resume() },
    cancel (reason: unknown) {
      wasCanceled = true;
      (destroy as unknown as (target: unknown, error?: unknown) => void)(streamReadable, reason)
    }
  } as UnderlyingDefaultSource, strategy)
}

interface ReadableOptions { highWaterMark?: number, encoding?: BufferEncoding, objectMode?: boolean, signal?: AbortSignal }

export function newStreamReadableFromReadableStream (readableStream: ReadableStream, options: ReadableOptions = {}): InstanceType<typeof Readable> {
  if (!isReadableStream(readableStream)) throw invalidArgType('readableStream', 'an instance of ReadableStream', readableStream)

  validateObject(options, 'options')
  const { highWaterMark, encoding, objectMode = false, signal } = options

  if (encoding !== undefined && !Buffer.isEncoding(encoding)) throw invalidValue('options.encoding', encoding)
  validateBoolean(objectMode, 'options.objectMode')

  const reader = readableStream.getReader()
  let closed = false

  const readable: InstanceType<typeof Readable> = new Readable({
    objectMode,
    highWaterMark,
    encoding,
    signal,

    read () {
      reader.read().then(
        (chunk) => {
          // `value` is always undefined once `done`.
          if (chunk.done) readable.push(null)
          else readable.push(chunk.value)
        },
        (error: unknown) => { destroy(readable, error as Error) })
    },

    destroy (error: Error | null, callback: Callback) {
      const done = (): void => {
        try {
          callback(error)
        } catch (thrown) {
          process.nextTick(() => { throw thrown })
        }
      }
      if (!closed) {
        reader.cancel(error).then(done, done)
        return
      }
      done()
    }
  } as never)

  reader.closed.then(
    () => { closed = true },
    (error: unknown) => {
      closed = true
      destroy(readable, error as Error)
    })

  return readable
}

/** ERR_INVALID_ARG_VALUE, as Node words it for an option: `The property 'options.encoding' is invalid. Received 'x'`. */
function invalidValue (name: string, value: unknown): TypeError & { code: string } {
  const shown = typeof value === 'string' ? `'${value}'` : typeof value === 'object' && value !== null ? `[${value.constructor?.name ?? 'Object'}]` : String(value)
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property '${name}' is invalid. Received ${shown}`)
}

interface DuplexLike extends NodeReadable, NodeWritable { _writableState?: unknown }

export function newReadableWritablePairFromDuplex (duplex: DuplexLike): { readable: ReadableStream, writable: WritableStream } {
  // Not isWritable/isReadable first: a Duplex built with either side off still passes, and gives that side closed.
  if (typeof duplex?._writableState !== 'object' || typeof duplex._readableState !== 'object') throw invalidArgType('duplex', 'an stream.Duplex', duplex)

  if (isDestroyed(duplex as never)) {
    const writable = new WritableStream()
    const readable = new ReadableStream()
    void writable.close()
    void readable.cancel()
    return { readable, writable }
  }

  const writable = isWritable(duplex as never) ? newWritableStreamFromStreamWritable(duplex) : new WritableStream()
  if (!isWritable(duplex as never)) void writable.close()

  const readable = isReadable(duplex as never) ? newReadableStreamFromStreamReadable(duplex) : new ReadableStream()
  if (!isReadable(duplex as never)) void readable.cancel()

  return { writable, readable }
}

interface DuplexOptions extends ReadableOptions { allowHalfOpen?: boolean, decodeStrings?: boolean }

export function newStreamDuplexFromReadableWritablePair (pair: { readable: ReadableStream, writable: WritableStream } = {} as never, options: DuplexOptions = {}): InstanceType<typeof Duplex> {
  validateObject(pair, 'pair')
  const { readable: readableStream, writable: writableStream } = pair

  if (!isReadableStream(readableStream)) throw invalidProperty('pair.readable', 'an instance of ReadableStream', readableStream)
  if (!isWritableStream(writableStream)) throw invalidProperty('pair.writable', 'an instance of WritableStream', writableStream)

  validateObject(options, 'options')
  const { allowHalfOpen = false, objectMode = false, encoding, decodeStrings = true, highWaterMark, signal } = options

  validateBoolean(objectMode, 'options.objectMode')
  if (encoding !== undefined && !Buffer.isEncoding(encoding)) throw invalidValue('options.encoding', encoding)

  const writer = writableStream.getWriter()
  const reader = readableStream.getReader()
  let writableClosed = false
  let readableClosed = false

  const duplex: InstanceType<typeof Duplex> = new Duplex({
    allowHalfOpen,
    highWaterMark,
    objectMode,
    encoding,
    decodeStrings,
    signal,

    writev (chunks: Array<{ chunk: unknown }>, callback: Callback) {
      const done = (errors: unknown): void => {
        const failures = (Array.isArray(errors) ? errors : [errors]).filter((e: unknown) => e !== undefined && e !== null && e !== false)
        try {
          callback(failures.length === 0 ? undefined : failures as unknown as Error)
        } catch (error) {
          process.nextTick(() => destroy(duplex, error as Error))
        }
      }
      writer.ready.then(
        () => Promise.all(chunks.map((data) => writer.write(data.chunk as never))).then(done, done),
        done)
    },

    write (chunk: unknown, writeEncoding: unknown, callback: Callback) {
      if (typeof chunk === 'string' && decodeStrings && !objectMode) chunk = toUint8Array(chunk, writeEncoding)
      const done = guarded(callback, (error) => { destroy(duplex, error as Error) })
      writer.ready.then(() => writer.write(chunk as never).then(() => { done() }, done), done)
    },

    final (callback: Callback) {
      const done = guarded(callback, (error) => { process.nextTick(() => destroy(duplex, error as Error)) })
      if (!writableClosed) writer.close().then(() => { done() }, done)
    },

    read () {
      reader.read().then(
        (chunk) => {
          if (chunk.done) duplex.push(null)
          else duplex.push(chunk.value)
        },
        (error: unknown) => { destroy(duplex, error as Error) })
    },

    destroy (error: Error | null, callback: Callback) {
      const done = (): void => {
        try {
          callback(error)
        } catch (thrown) {
          process.nextTick(() => { throw thrown })
        }
      }
      async function closeWriter (): Promise<void> {
        if (!writableClosed) await writer.abort(error)
      }
      async function closeReader (): Promise<void> {
        if (!readableClosed) await reader.cancel(error)
      }
      if (!writableClosed || !readableClosed) {
        Promise.all([closeWriter(), closeReader()]).then(done, done)
        return
      }
      done()
    }
  } as never)

  writer.closed.then(
    () => {
      writableClosed = true
      if (isWritableEnded(duplex as never) !== true) destroy(duplex, prematureClose())
    },
    (error: unknown) => {
      writableClosed = true
      readableClosed = true
      destroy(duplex, error as Error)
    })

  reader.closed.then(
    () => { readableClosed = true },
    (error: unknown) => {
      writableClosed = true
      readableClosed = true
      destroy(duplex, error as Error)
    })

  return duplex
}

/** Sets the six `fromWeb` and `toWeb` statics on the page's stream classes, with the arity of Node's, anonymous as Node's are. */
export function installWebAdapters (): void {
  Readable.fromWeb = function (readableStream, options) { return newStreamReadableFromReadableStream(readableStream as never, options as never) } as typeof Readable.fromWeb
  Readable.toWeb = function (streamReadable, options) { return newReadableStreamFromStreamReadable(streamReadable as never, options as never) } as typeof Readable.toWeb
  Writable.fromWeb = function (writableStream, options) { return newStreamWritableFromWritableStream(writableStream as never, options as never) } as typeof Writable.fromWeb
  Writable.toWeb = function (streamWritable) { return newWritableStreamFromStreamWritable(streamWritable as never) } as typeof Writable.toWeb
  Duplex.fromWeb = function (pair, options) { return newStreamDuplexFromReadableWritablePair(pair as never, options as never) } as typeof Duplex.fromWeb
  Duplex.toWeb = function (duplex) { return newReadableWritablePairFromDuplex(duplex as never) } as typeof Duplex.toWeb
}
