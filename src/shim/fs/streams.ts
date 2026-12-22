// `fs.ReadStream`, `fs.WriteStream` (and `fs.FileReadStream`, `fs.FileWriteStream`, the same two objects, as in Node), and
// `fs.createReadStream`/`fs.createWriteStream` over them. Each is a real `stream.Readable`/`Writable` whose reads and writes go
// to a descriptor of fs/handle.ts's own table (the one `fs.open` hands out), one positional call per chunk, never over the
// handle's readable()/writable(), which an older Orivon build's page lacks. Running over the descriptor, not those, is
// provisional: README.md section Design notes, "createReadStream/createWriteStream". Made over a `FileHandle`
// (`FileHandle#createReadStream`, `createWriteStream`, or `fd: handle`), a stream reads and writes through that handle and
// holds it open until the stream is destroyed, which then closes it; the handle's own `close()` ends the stream, as in Node.
//
// OLD-STYLE CONSTRUCTORS, ON PURPOSE: graceful-fs (so fs-extra, and most of what reads files) takes `fs.ReadStream`, makes a
// subclass of its own with `Object.create(ReadStream.prototype)`, replaces its `open()`, and starts the base with
// `ReadStream.apply(this, arguments)`. An ES `class` cannot be called that way, so these are functions, called with or
// without `new`, as Node's are. Node starts a stream's open from `_construct`, which a function constructor called with
// `apply` cannot give its class, so `begin` does what `_construct` does: it opens the file, or, when `open` is not the one
// the class has, calls that one and waits for its 'open' or 'error' event.
//
// REACHED BY A REAL CALLER: @seald-io/nedb's Node storage layer (lib/storage.js) captures both `createReadStream` and
// `createWriteStream` at module load and its persistence layer calls them on every load and compaction (see
// src/shim/tests/nedb-storage.test.ts).
//
// Node's fs streams destroy themselves at end/finish and on error, which releases the descriptor and emits 'close'. Both
// classes take `autoDestroy` from `autoClose` themselves: they destroy by hand, unless `autoClose` is false, so a stream
// that failed to open or failed a write reports its error once and then closes. Never from an 'error' listener: one would
// stop an unhandled stream error being thrown.

import { Readable, Writable, finished } from 'stream'
import { Buffer } from 'buffer'
import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { toBytes } from '../stream-bytes.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { isAppendFlag } from './cursor.js'
import { NodeFileHandle, asyncHandleOf, openHandle } from './handle.js'
import { pathText, type PathLike } from './paths.js'
import { openingFrame } from '../async-context/handle-frame.js'

/** What `fs.createReadStream` reads of its options; the rest of an options object is the `Readable`'s own. */
export interface ReadStreamOptions {
  flags?: string | number
  mode?: number
  encoding?: string
  /** A descriptor from `fs.open`, or a `FileHandle`: the stream reads it and the path is ignored. */
  fd?: number | NodeFileHandle | null
  autoClose?: boolean
  emitClose?: boolean
  start?: number
  /** The last byte to read, inclusive. */
  end?: number
  highWaterMark?: number
}

export interface WriteStreamOptions {
  flags?: string | number
  mode?: number
  encoding?: string
  fd?: number | NodeFileHandle | null
  autoClose?: boolean
  emitClose?: boolean
  start?: number
  /** Syncs the descriptor before it is closed. */
  flush?: boolean
  highWaterMark?: number
}

/** What both classes hold, as Node's do. */
interface FileStreamFields {
  /** The descriptor, `null` until the file is open and again once it is closed. */
  fd: number | null
  path: string | Uint8Array | undefined
  flags: string | number | undefined
  mode: number | undefined
  /** Where the next chunk is read or written: `undefined` is wherever the descriptor is. */
  pos: number | undefined
  start: number | undefined
  /** Whether the descriptor is released by itself when the stream ends or fails. */
  autoClose: boolean
  /** True until the file is open (the descriptor is `null`). */
  readonly pending: boolean
  /** Not used by this shim's `open`: a replacement of it is what makes the descriptor. */
  open (): void
  close (callback?: (error?: Error | null) => void): void
}

export interface ReadStream extends Readable, FileStreamFields {
  end: number
  bytesRead: number
}

export interface WriteStream extends Writable, FileStreamFields {
  bytesWritten: number
  flush: boolean
  destroySoon: () => void
}

export interface ReadStreamConstructor {
  new (path: PathLike | null | undefined, options?: ReadStreamOptions | string): ReadStream
  (path: PathLike | null | undefined, options?: ReadStreamOptions | string): ReadStream
  readonly prototype: ReadStream
}

export interface WriteStreamConstructor {
  new (path: PathLike | null | undefined, options?: WriteStreamOptions | string): WriteStream
  (path: PathLike | null | undefined, options?: WriteStreamOptions | string): WriteStream
  readonly prototype: WriteStream
}

const DEFAULT_CHUNK_SIZE = 64 * 1024

const kReady = Symbol('ready')
const kOpening = Symbol('opening')
const kBusy = Symbol('busy')
const kIoDone = Symbol('ioDone')
const kAutoClose = Symbol('autoClose')
const kClosed = Symbol('closed')
const kHandle = Symbol('handle')

/** What a stream keeps besides Node's own fields. */
interface Internals {
  /** Settles when the file is open: rejected with why it did not open. */
  [kReady]: Promise<void>
  [kOpening]: ReturnType<typeof openingFrame>
  /** A read or write is with the descriptor: it is not closed under it. */
  [kBusy]: boolean
  [kAutoClose]: boolean
  /** 'close' has been emitted. */
  [kClosed]: boolean
  /** The `FileHandle` the stream was made over, which it reads, writes and closes in place of a descriptor of the table. */
  [kHandle]?: NodeFileHandle
}

type ReadStreamInstance = ReadStream & Internals
type WriteStreamInstance = WriteStream & Internals
type FileStreamInstance = (ReadStreamInstance | WriteStreamInstance) & { flush?: boolean }

/** The options of a stream call as an object of its own: a string is the encoding, nothing is no options. */
function optionsOf (value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || typeof value === 'function') return {}
  if (typeof value === 'string') return { encoding: value }
  if (typeof value !== 'object') throw invalidArgType('options', 'one of type string or object', value)
  return { ...value }
}

/** Node's `validateInteger(value, name, 0)`. */
function assertPosition (value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < 0 || value > Number.MAX_SAFE_INTEGER) throw outOfRangeError(name, `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value)
}

/** Node's `toPathIfFileURL` and `validatePath`. */
function pathArgument (path: unknown): string | Uint8Array {
  if (path instanceof URL) return pathText(path)
  if (typeof path === 'string' || path instanceof Uint8Array) return path
  throw invalidArgType('path', 'of type string or an instance of Buffer or URL', path)
}

/** What both constructors do before the `Readable` or `Writable` is started: say which file the stream is on. */
function nameFile (stream: FileStreamInstance, path: unknown, options: Record<string, unknown>, defaultFlags: string): void {
  // A `FileHandle` is read and written itself, and held open until the stream ends: its descriptor is `-1` once it is closed.
  const fd = options.fd instanceof NodeFileHandle ? options.fd.fd : options.fd
  if (fd === undefined || fd === null) {
    stream.fd = null
    stream.path = pathArgument(path)
    stream.flags = options.flags === undefined ? defaultFlags : options.flags as string | number
    stream.mode = options.mode === undefined ? 0o666 : options.mode as number
    return
  }
  if (typeof fd !== 'number') throw invalidOption('fd', 'of type number or an instance of FileHandle', options.fd)
  if (!Number.isInteger(fd)) throw outOfRangeError('fd', 'an integer', fd)
  if (fd < 0 || fd > 0x7fffffff) throw outOfRangeError('fd', '>= 0 && <= 2147483647', fd)
  stream.fd = fd
  if (options.fd instanceof NodeFileHandle) stream[kHandle] = options.fd
}

/** A stream made over a handle keeps it open until the stream ends, and the handle ending ends the stream, as Node's does; this is done once the options have been accepted. */
function watchHandle (stream: FileStreamInstance): void {
  const handle = stream[kHandle]
  if (handle === undefined) return
  NodeFileHandle.hold(handle)
  const onHandleClose = (): void => { stream.close() }
  handle.once('close', onHandleClose)
  stream.once('close', () => { handle.off('close', onHandleClose) })
}

/**
 * Node's `_construct`: the file is open when the returned promise settles. It opens `stream.path`, unless `stream.open` is not
 * `defaultOpen`: a subclass has replaced it, so that one is called, and the stream waits for its 'open' event (a failure is its
 * 'error' event, which the stream then raises itself, once). What starts it waits a microtask, so a subclass that has not
 * finished its own constructor has finished when its `open` runs.
 */
function begin (stream: FileStreamInstance, defaultOpen: () => void): Promise<void> {
  const ready = new Promise<void>((resolve, reject) => {
    Promise.resolve().then(() => {
      if (typeof stream.fd === 'number') { resolve(); return }
      if (stream.open !== defaultOpen) {
        const original = stream.emit
        stream.emit = function (this: FileStreamInstance, ...args: [string | symbol, ...unknown[]]): boolean {
          if (args[0] === 'open') {
            this.emit = original
            resolve()
          } else if (args[0] === 'error') {
            this.emit = original
            reject(args[1])
            return true
          }
          return Reflect.apply(original, this, args) as boolean
        } as typeof stream.emit
        stream.open()
        return
      }
      openHandle(stream.path as string, stream.flags).then(
        (handle) => {
          stream.fd = handle.fd
          resolve()
          // Real Node emits 'open'/'ready' with the descriptor once it exists, before any data.
          fromEventLoop(() => { stream.emit('open', handle.fd); stream.emit('ready') })
        },
        reject
      )
    }).catch(reject)
  })
  // A subclass's `open` may have destroyed the stream before it raised the error (graceful-fs does): destroying again with
  // an error does nothing, so the error is emitted here, ahead of the 'close' the first destroy has queued.
  ready.catch((error: unknown) => { fromEventLoop(() => { if (stream.destroyed) stream.emit('error', error); else stream.destroy(error as Error) }) })
  return ready
}

/** A read or write that failed: the stream's error, and its end unless it keeps the descriptor (`autoClose` false). */
function fail (stream: FileStreamInstance, error: Error): void {
  if (stream.autoClose) stream.destroy(error)
  else stream.emit('error', error)
}

/** Node's `close(stream, err, cb)`: the descriptor is synced when the stream was asked to, then closed, and a failure to close is the answer before the stream's own. */
function closeFile (stream: FileStreamInstance, error: Error | null, done: (error: Error | null) => void): void {
  const fd = stream.fd
  if (fd === null) { done(error); return }
  stream.fd = null
  const held = stream[kHandle]
  void (async () => {
    const handle = held ?? asyncHandleOf(fd, 'close')
    if (handle instanceof Error) { done(handle); return }
    let cause = error
    if (stream.flush === true) {
      try { await handle.sync() } catch (flushError) { cause = error ?? flushError as Error }
    }
    if (held !== undefined) NodeFileHandle.release(held)
    try {
      await handle.close()
      done(cause)
    } catch (closeError) {
      done(closeError as Error)
    }
  })()
}

/**
 * `_destroy` of both classes: once the file is open, and any read or write with the descriptor is done, the descriptor is
 * closed. A stream that never opened has nothing to close.
 */
function destroyFile (this: FileStreamInstance, error: Error | null, callback: (error?: Error | null) => void): void {
  const stream = this
  const settle = (outcome: Error | null): void => { fromEventLoop(() => { callback(outcome) }) }
  stream[kReady].then(
    () => {
      if (stream[kBusy]) stream.once(kIoDone, (ioError: Error | undefined) => { closeFile(stream, error ?? ioError ?? null, settle) })
      else closeFile(stream, error, settle)
    },
    () => { settle(error) }
  )
}

/** Node's default `open()`, which does nothing: the file is opened by the class itself. */
const openReadFs = function open (this: ReadStream): void {}
const openWriteFs = function open (this: WriteStream): void {}

export const ReadStream = function ReadStream (this: unknown, path: unknown, optionsArgument?: unknown): unknown {
  if (!(this instanceof ReadStream)) return new (ReadStream as unknown as ReadStreamConstructor)(path as PathLike, optionsArgument as ReadStreamOptions)
  const stream = this as ReadStreamInstance
  const options = optionsOf(optionsArgument)
  nameFile(stream, path, options, 'r')
  stream[kAutoClose] = options.autoClose === undefined ? true : Boolean(options.autoClose)
  stream[kClosed] = false
  stream[kBusy] = false
  stream.start = options.start as number | undefined
  stream.end = options.end as number
  stream.pos = undefined
  stream.bytesRead = 0
  if (stream.start !== undefined) {
    assertPosition(stream.start, 'start')
    stream.pos = stream.start
  }
  if (stream.end === undefined) {
    stream.end = Infinity
  } else if (stream.end !== Infinity) {
    assertPosition(stream.end, 'end')
    if (stream.start !== undefined && stream.start > stream.end) throw outOfRangeError('start', `<= "end" (here: ${stream.end})`, stream.start)
  }
  Reflect.apply(Readable, stream, [{ ...options, highWaterMark: options.highWaterMark ?? DEFAULT_CHUNK_SIZE, autoDestroy: false }])
  stream.once('end', () => { if (stream.autoClose) stream.destroy() })
  stream.once('close', () => { stream[kClosed] = true })
  watchHandle(stream)
  stream[kOpening] = openingFrame()
  stream[kReady] = begin(stream, openReadFs)
  return undefined
} as unknown as ReadStreamConstructor

export const WriteStream = function WriteStream (this: unknown, path: unknown, optionsArgument?: unknown): unknown {
  if (!(this instanceof WriteStream)) return new (WriteStream as unknown as WriteStreamConstructor)(path as PathLike, optionsArgument as WriteStreamOptions)
  const stream = this as WriteStreamInstance
  const options = optionsOf(optionsArgument)
  nameFile(stream, path, options, 'w')
  stream[kAutoClose] = options.autoClose === undefined ? true : Boolean(options.autoClose)
  stream[kClosed] = false
  stream[kBusy] = false
  if (options.flush === undefined || options.flush === null) stream.flush = false
  else if (typeof options.flush !== 'boolean') throw invalidOption('flush', 'of type boolean', options.flush)
  else stream.flush = options.flush
  stream.start = options.start as number | undefined
  stream.pos = undefined
  stream.bytesWritten = 0
  if (stream.start !== undefined) {
    assertPosition(stream.start, 'start')
    stream.pos = stream.start
  }
  // Only buffers are supported.
  Reflect.apply(Writable, stream, [{ ...options, decodeStrings: true, autoDestroy: false }])
  if (typeof options.encoding === 'string' && options.encoding !== '') stream.setDefaultEncoding(options.encoding as BufferEncoding)
  stream.once('finish', () => { if (stream.autoClose) stream.destroy() })
  stream.once('close', () => { stream[kClosed] = true })
  watchHandle(stream)
  stream[kOpening] = openingFrame()
  stream[kReady] = begin(stream, openWriteFs)
  return undefined
} as unknown as WriteStreamConstructor

// The bundler may rename the inner function of each expression above; Node's classes are called by these names.
Object.defineProperty(ReadStream, 'name', { value: 'ReadStream', configurable: true })
Object.defineProperty(WriteStream, 'name', { value: 'WriteStream', configurable: true })
Object.setPrototypeOf(ReadStream.prototype, Readable.prototype)
Object.setPrototypeOf(ReadStream, Readable)
Object.setPrototypeOf(WriteStream.prototype, Writable.prototype)
Object.setPrototypeOf(WriteStream, Writable)

// The prototypes by name: the page-globals guard reads the target of a defineProperty as one identifier.
const readPrototype = ReadStream.prototype
const writePrototype = WriteStream.prototype

for (const prototype of [readPrototype, writePrototype]) {
  Object.defineProperty(prototype, 'autoClose', {
    configurable: true,
    get (this: FileStreamInstance) { return this[kAutoClose] },
    set (this: FileStreamInstance, value: boolean) { this[kAutoClose] = value }
  })
  Object.defineProperty(prototype, 'pending', { configurable: true, get (this: FileStreamInstance) { return this.fd === null } })
  Object.defineProperty(prototype, '_destroy', { configurable: true, value: destroyFile, writable: true })
}
Object.defineProperty(readPrototype, 'open', { configurable: true, value: openReadFs, writable: true })
Object.defineProperty(writePrototype, 'open', { configurable: true, value: openWriteFs, writable: true })

Object.defineProperty(readPrototype, '_read', {
  configurable: true,
  writable: true,
  /** Reads the next chunk with the descriptor, as Node's `_read` does. What a 'data' listener throws is the process's uncaught exception (../uncaught.ts), never this stream's error. */
  value: function _read (this: ReadStreamInstance, size: number = DEFAULT_CHUNK_SIZE): void {
    const stream = this
    stream[kOpening](stream, async () => {
      try {
        await stream[kReady]
      } catch {
        // Already destroyed by what started it.
        return
      }
      if (stream.destroyed) return
      const wanted = stream.pos !== undefined ? Math.min(stream.end - stream.pos + 1, size) : Math.min(stream.end - stream.bytesRead + 1, size)
      if (wanted <= 0) { fromEventLoop(() => { stream.push(null) }); return }
      const buffer = Buffer.alloc(wanted)
      const handle = stream[kHandle] ?? asyncHandleOf(stream.fd ?? -1, 'read')
      let bytesRead = 0
      let failure: Error | undefined
      stream[kBusy] = true
      if (handle instanceof Error) {
        failure = handle
      } else {
        try {
          bytesRead = (await handle.read(buffer, 0, wanted, stream.pos ?? null)).bytesRead
        } catch (error) {
          failure = error as Error
        }
      }
      stream[kBusy] = false
      // Tell _destroy that it is safe to close the descriptor now.
      if (stream.destroyed) { stream.emit(kIoDone, failure); return }
      if (failure !== undefined) {
        const error = failure
        fromEventLoop(() => { fail(stream, error) })
        return
      }
      if (bytesRead === 0) { fromEventLoop(() => { stream.push(null) }); return }
      if (stream.pos !== undefined) stream.pos += bytesRead
      stream.bytesRead += bytesRead
      const chunk = bytesRead === wanted ? buffer : Buffer.from(buffer.subarray(0, bytesRead))
      fromEventLoop(() => { stream.push(chunk) })
    })
  }
})

Object.defineProperty(readPrototype, 'close', {
  configurable: true,
  writable: true,
  value: function close (this: ReadStreamInstance, callback?: (error?: Error | null) => void): void {
    if (typeof callback === 'function') finished(this, callback)
    this.destroy()
  }
})

Object.defineProperty(writePrototype, '_write', {
  configurable: true,
  writable: true,
  value: function _write (this: WriteStreamInstance, chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const stream = this
    let bytes: Uint8Array
    try {
      bytes = toBytes(chunk)
    } catch (error) {
      fromEventLoop(() => { callback(error as Error); stream.destroy() })
      return
    }
    // Where this chunk lands: the next one follows it at once, as Node's does, so a write started before this one settles still queues behind it.
    // A file opened to append takes every chunk at its end, whatever `start` says, as on disk.
    const at = typeof stream.flags === 'string' && isAppendFlag(stream.flags) ? undefined : stream.pos
    if (stream.pos !== undefined) stream.pos += bytes.length
    stream[kBusy] = true
    stream[kOpening](stream, async () => {
      let failure: Error | undefined
      try {
        await stream[kReady]
        failure = await writeAll(stream, bytes, at)
      } catch (error) {
        failure = error as Error
      }
      stream[kBusy] = false
      if (stream.destroyed) {
        // The callback hears the failure; _destroy is waiting to close the descriptor.
        fromEventLoop(() => { callback(failure) })
        stream.emit(kIoDone, failure)
        return
      }
      // The callback emits 'error'; destroying after it releases the descriptor, as Node's autoDestroy would.
      if (failure === undefined) fromEventLoop(() => { callback() })
      else fromEventLoop(() => { callback(failure); if (stream.autoClose) stream.destroy() })
    })
  }
})

/** Node's `writeAll`: the bytes go in at `position` (or at the descriptor's cursor) until all are written; a write that moves nothing six times is a failure. Returns the failure, if any. */
async function writeAll (stream: WriteStreamInstance, bytes: Uint8Array, position: number | undefined): Promise<Error | undefined> {
  let done = 0
  let retries = 0
  while (done < bytes.length) {
    const handle = stream[kHandle] ?? asyncHandleOf(stream.fd ?? -1, 'write')
    if (handle instanceof Error) return handle
    const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, position === undefined ? null : position + done)
    if (stream.destroyed) return undefined
    stream.bytesWritten += bytesWritten
    done += bytesWritten
    retries = bytesWritten > 0 ? 0 : retries + 1
    if (retries > 5) return Object.assign(new Error('write failed'), { code: 'ERR_SYSTEM_ERROR' })
  }
  return undefined
}

Object.defineProperty(writePrototype, 'close', {
  configurable: true,
  writable: true,
  /** Real Node's fs.WriteStream#close: end the stream and call back on 'close', emitted once `_destroy` has released the descriptor. */
  value: function close (this: WriteStreamInstance, callback?: (error?: Error | null) => void): void {
    if (typeof callback === 'function') {
      if (this[kClosed]) { queueFromEventLoop(() => { callback() }); return }
      this.once('close', () => { callback() })
    }
    // A stream that keeps its descriptor is released when it finishes, or now when it has.
    if (!this.autoClose) {
      if (this.writableFinished) this.destroy()
      else this.once('finish', () => { this.destroy() })
    }
    this.end()
  }
})

Object.defineProperty(writePrototype, 'destroySoon', {
  configurable: true,
  writable: true,
  value: function destroySoon (this: WriteStreamInstance): void { this.end() }
})

export function createReadStream (path: PathLike | null, options?: ReadStreamOptions | string): ReadStream {
  return new ReadStream(path, options)
}

export function createWriteStream (path: PathLike | null, options?: WriteStreamOptions | string): WriteStream {
  return new WriteStream(path, options)
}
