// `fs.ReadStream`, `fs.WriteStream` (and `fs.FileReadStream`, `fs.FileWriteStream`, the same two objects, as in Node), and
// `fs.createReadStream`/`fs.createWriteStream` over them: Node's `lib/internal/fs/streams.js` (MIT) over a table of the calls
// a stream makes (`FileOps`). The table is the `fs` option, or else one over the descriptors of fs/handle.ts's own table (the
// one `fs.open` hands out), one positional call per chunk, never over the handle's readable()/writable(), which an older
// Orivon build's page lacks. Running over the descriptor, not those, is provisional: README.md section Design notes,
// "createReadStream/createWriteStream". Made over a `FileHandle` (`FileHandle#createReadStream`, `createWriteStream`, or
// `fd: handle`), a stream reads and writes through that handle and holds it open until the stream is destroyed, which then
// closes it; the handle's own `close()` ends the stream, as in Node.
//
// OLD-STYLE CONSTRUCTORS, ON PURPOSE: graceful-fs (so fs-extra, and most of what reads files) takes `fs.ReadStream`, makes a
// subclass of its own with `Object.create(ReadStream.prototype)`, replaces its `open()`, and starts the base with
// `ReadStream.apply(this, arguments)`. An ES `class` cannot be called that way, so these are functions, called with or
// without `new`, as Node's are. The open runs from `_construct` on the prototype, which waits for a replaced `open()`'s
// 'open' or 'error' event.
//
// REACHED BY A REAL CALLER: @seald-io/nedb's Node storage layer (lib/storage.js) captures both `createReadStream` and
// `createWriteStream` at module load and its persistence layer calls them on every load and compaction (see
// src/shim/tests/nedb-storage.test.ts).
//
import { Readable, Writable, finished } from 'stream'
import { Buffer } from 'buffer'
import { invalidArgType, invalidOption, invalidProperty, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { toBytes } from '../stream-bytes.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { isAppendFlag } from './cursor.js'
import { NodeFileHandle, asyncHandleOf, openHandle } from './handle.js'
import { pathText, type PathLike } from './paths.js'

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
  /** The calls the stream makes of a file (`open`, `read`, `close`), in place of this module's. */
  fs?: object
  signal?: AbortSignal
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
  /** As `ReadStreamOptions.fs`, with `write` or `writev`, and `fsync` for `flush`. */
  fs?: object
  signal?: AbortSignal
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

const kFs = Symbol('kFs')
const kBusy = Symbol('busy')
const kIoDone = Symbol('ioDone')
const kHandle = Symbol('handle')

type Done = (error?: Error | null) => void
type IoDone = (error: (Error & { code?: string }) | null | undefined, count: number, buffer: any) => void

/** What a stream calls of a file, in Node's callback shapes. */
interface FileOps {
  open: (path: unknown, flags: unknown, mode: unknown, callback: (error: Error | null | undefined, fd?: number) => void) => void
  close: (fd: number, callback: Done) => void
  fsync: (fd: number, callback: Done) => void
  read: (fd: number, buffer: Buffer, offset: number, length: number, position: number | null | undefined, callback: IoDone) => void
  write?: (fd: number, buffer: Buffer, offset: number, length: number, position: number | null | undefined, callback: IoDone) => void
  writev?: (fd: number, buffers: Buffer[], position: number | null | undefined, callback: IoDone) => void
}

/** What a stream keeps besides Node's own fields. */
interface Internals {
  [kFs]: FileOps
  /** A read or write is with the file: it is not closed under it. */
  [kBusy]: boolean
  /** The `FileHandle` the stream was made over, which it reads, writes and closes in place of a descriptor of the table. */
  [kHandle]?: NodeFileHandle
}

type ReadStreamInstance = ReadStream & Internals
type WriteStreamInstance = WriteStream & Internals
type FileStreamInstance = (ReadStreamInstance | WriteStreamInstance) & { flush?: boolean, _readableState?: { autoDestroy: boolean }, _writableState?: { autoDestroy: boolean } }

/** A handle's promise as a callback from the event loop, so what a listener throws under it is the process's uncaught exception. */
function answer<T> (result: () => Promise<T>, done: (value: T) => void, failed: (error: Error) => void): void {
  result().then(
    (value) => { fromEventLoop(() => { done(value) }) },
    (error: Error) => { fromEventLoop(() => { failed(error) }) }
  )
}

/** The calls over a descriptor of fs/handle.ts's table, or over `held` when the stream was made over a `FileHandle`. */
function handleOps (held: NodeFileHandle | undefined): FileOps {
  const handleOf = (fd: number, syscall: string): NodeFileHandle => {
    if (held !== undefined) return held
    const handle = asyncHandleOf(fd, syscall)
    if (handle instanceof Error) throw handle
    return handle
  }
  return {
    open: (path, flags, mode, callback) => {
      answer(async () => await openHandle(path as string, flags as string, mode), (handle) => { callback(null, handle.fd) }, callback)
    },
    close: (fd, callback) => {
      answer(async () => {
        const handle = handleOf(fd, 'close')
        if (held !== undefined) NodeFileHandle.release(held)
        await handle.close()
      }, () => { callback() }, callback)
    },
    fsync: (fd, callback) => { answer(async () => { await handleOf(fd, 'fsync').sync() }, () => { callback() }, callback) },
    read: (fd, buffer, offset, length, position, callback) => {
      answer(async () => await handleOf(fd, 'read').read(buffer, offset, length, position ?? null),
        (result) => { callback(null, result.bytesRead, buffer) }, (error) => { callback(error, 0, buffer) })
    },
    write: (fd, buffer, offset, length, position, callback) => {
      answer(async () => await handleOf(fd, 'write').write(buffer, offset, length, position ?? null),
        (result) => { callback(null, result.bytesWritten, buffer) }, (error) => { callback(error, 0, buffer) })
    },
    writev: (fd, buffers, position, callback) => {
      answer(async () => await handleOf(fd, 'write').writev(buffers, position ?? null),
        (result) => { callback(null, result.bytesWritten, buffers) }, (error) => { callback(error, 0, buffers) })
    }
  }
}

/** Node's `validateFunction` of a member of the `fs` option. */
function assertFs (ops: unknown, name: string): void {
  const member = (ops as Record<string, unknown>)[name]
  if (typeof member !== 'function') throw invalidProperty(`options.fs.${name}`, 'of type function', member)
}

/** The options of a stream call as an object of its own: a string is the encoding, nothing is no options. */
function optionsOf (value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || typeof value === 'function') return {}
  if (typeof value === 'string') return { encoding: value }
  if (typeof value !== 'object') throw invalidArgType('options', 'one of type string or object', value)
  const signal = (value as { signal?: unknown }).signal
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) {
    throw invalidProperty('options.signal', 'an instance of AbortSignal', signal)
  }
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

/** What both constructors do before the `Readable` or `Writable` is started: say which file the stream is on, and which calls it makes of it. */
function nameFile (stream: FileStreamInstance, path: unknown, options: Record<string, unknown>, defaultFlags: string): void {
  const given = options.fd
  if (given === undefined || given === null) {
    stream.fd = null
    stream[kFs] = (options.fs as FileOps | undefined) || handleOps(undefined)
    assertFs(stream[kFs], 'open')
    stream.path = pathArgument(path)
    stream.flags = options.flags === undefined ? defaultFlags : options.flags as string | number
    stream.mode = options.mode === undefined ? 0o666 : options.mode as number
    return
  }
  let fd: unknown = given
  if (given instanceof NodeFileHandle) {
    // A `FileHandle` is read and written itself, and held open until the stream ends: its descriptor is `-1` once it is closed.
    if (options.fs) throw codedError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'The FileHandle with fs method is not implemented')
    stream[kHandle] = given
    stream[kFs] = handleOps(given)
    fd = given.fd
  } else if (typeof given === 'number') {
    stream[kFs] = (options.fs as FileOps | undefined) || handleOps(undefined)
  } else {
    throw invalidOption('fd', 'of type number or an instance of FileHandle', given)
  }
  if (!Number.isInteger(fd)) throw outOfRangeError('fd', 'an integer', fd as number)
  if ((fd as number) < 0 || (fd as number) > 0x7fffffff) throw outOfRangeError('fd', '>= 0 && <= 2147483647', fd as number)
  stream.fd = fd as number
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
 * Node's `_construct`: the file is open when `callback` is called. A subclass that replaced `open` has that one called, and the
 * stream waits for its 'open' or 'error' event.
 */
function construct (this: FileStreamInstance, callback: Done): void {
  const stream = this
  if (typeof stream.fd === 'number') { callback(); return }
  if (stream.open !== openReadFs && stream.open !== openWriteFs) {
    const original = stream.emit
    stream.emit = function (this: FileStreamInstance, ...args: [string | symbol, ...unknown[]]): boolean {
      if (args[0] === 'open') {
        this.emit = original
        callback()
      } else if (args[0] === 'error') {
        this.emit = original
        callback(args[1] as Error)
        return true
      }
      return Reflect.apply(original, this, args) as boolean
    } as typeof stream.emit
    stream.open()
    return
  }
  stream[kFs].open(stream.path, stream.flags, stream.mode, (error, fd) => {
    if (error) { callback(error); return }
    stream.fd = fd as number
    callback()
    stream.emit('open', fd)
    stream.emit('ready')
  })
}

/** `_destroy` of both classes: once any read or write with the file is done, the descriptor is synced when the stream was asked to, then closed. */
function destroyFile (this: FileStreamInstance, error: Error | null, callback: Done): void {
  const stream = this
  const close = (cause: Error | null | undefined): void => {
    const fd = stream.fd
    if (fd === null) { callback(cause); return }
    const finish = (before: Error | null | undefined): void => {
      stream[kFs].close(fd, (closeError) => { callback(closeError || before) })
      stream.fd = null
    }
    if (stream.flush === true) stream[kFs].fsync(fd, (flushError) => { finish(cause || flushError) })
    else finish(cause)
  }
  if (stream[kBusy]) stream.once(kIoDone, (ioError: Error | undefined) => { close(error ?? ioError) })
  else close(error)
}

/** Node's default `open()`, which does nothing: the file is opened by `_construct`. */
const openReadFs = function open (this: ReadStream): void {}
const openWriteFs = function open (this: WriteStream): void {}

export const ReadStream = function ReadStream (this: unknown, path: unknown, optionsArgument?: unknown): unknown {
  if (!(this instanceof ReadStream)) return new (ReadStream as unknown as ReadStreamConstructor)(path as PathLike, optionsArgument as ReadStreamOptions)
  const stream = this as ReadStreamInstance
  const options = optionsOf(optionsArgument)
  nameFile(stream, path, options, 'r')
  const autoDestroy = options.autoClose === undefined ? true : options.autoClose
  assertFs(stream[kFs], 'read')
  if (autoDestroy) assertFs(stream[kFs], 'close')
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
  watchHandle(stream)
  Reflect.apply(Readable, stream, [{ ...options, highWaterMark: options.highWaterMark ?? DEFAULT_CHUNK_SIZE, autoDestroy }])
  return undefined
} as unknown as ReadStreamConstructor

export const WriteStream = function WriteStream (this: unknown, path: unknown, optionsArgument?: unknown): unknown {
  if (!(this instanceof WriteStream)) return new (WriteStream as unknown as WriteStreamConstructor)(path as PathLike, optionsArgument as WriteStreamOptions)
  const stream = this as WriteStreamInstance
  const options = optionsOf(optionsArgument)
  nameFile(stream, path, options, 'w')
  const autoDestroy = options.autoClose === undefined ? true : options.autoClose
  const ops = stream[kFs]
  if (!ops.write && !ops.writev) throw invalidProperty('options.fs.write', 'of type function', ops.write)
  if (ops.write) assertFs(ops, 'write')
  if (ops.writev) assertFs(ops, 'writev')
  if (autoDestroy) assertFs(ops, 'close')
  if (options.flush === undefined || options.flush === null) {
    stream.flush = false
  } else {
    if (typeof options.flush !== 'boolean') throw invalidOption('flush', 'of type boolean', options.flush)
    stream.flush = options.flush
    assertFs(ops, 'fsync')
  }
  // With one of the two calls missing, the stream uses the other for every chunk.
  if (!ops.write) Object.assign(stream, { _write: writeOneByVector })
  if (!ops.writev) Object.assign(stream, { _writev: null })
  stream[kBusy] = false
  stream.start = options.start as number | undefined
  stream.pos = undefined
  stream.bytesWritten = 0
  if (stream.start !== undefined) {
    assertPosition(stream.start, 'start')
    stream.pos = stream.start
  }
  watchHandle(stream)
  // Only buffers are supported.
  Reflect.apply(Writable, stream, [{ ...options, decodeStrings: true, autoDestroy }])
  if (typeof options.encoding === 'string' && options.encoding !== '') stream.setDefaultEncoding(options.encoding as BufferEncoding)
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
    get (this: FileStreamInstance) { return (this._writableState ?? this._readableState)?.autoDestroy },
    set (this: FileStreamInstance, value: boolean) {
      const state = this._writableState ?? this._readableState
      if (state !== undefined) state.autoDestroy = value
    }
  })
  Object.defineProperty(prototype, 'pending', { configurable: true, get (this: FileStreamInstance) { return this.fd === null } })
  Object.defineProperty(prototype, '_construct', { configurable: true, value: construct, writable: true })
  Object.defineProperty(prototype, '_destroy', { configurable: true, value: destroyFile, writable: true })
}
Object.defineProperty(readPrototype, 'open', { configurable: true, value: openReadFs, writable: true })
Object.defineProperty(writePrototype, 'open', { configurable: true, value: openWriteFs, writable: true })

/** A read or write that failed: the stream's error, and its end unless it keeps the descriptor (`autoClose` false). */
function fail (stream: FileStreamInstance, error: Error): void {
  if (stream.autoClose) stream.destroy(error)
  else stream.emit('error', error)
}

Object.defineProperty(readPrototype, '_read', {
  configurable: true,
  writable: true,
  value: function _read (this: ReadStreamInstance, size: number): void {
    const stream = this
    const wanted = stream.pos !== undefined ? Math.min(stream.end - stream.pos + 1, size) : Math.min(stream.end - stream.bytesRead + 1, size)
    if (wanted <= 0) { stream.push(null); return }
    stream[kBusy] = true
    stream[kFs].read(stream.fd as number, Buffer.alloc(wanted), 0, wanted, stream.pos, (error, bytesRead, buffer: Buffer) => {
      stream[kBusy] = false
      // Tell _destroy that it is safe to close the descriptor now.
      if (stream.destroyed) { stream.emit(kIoDone, error); return }
      if (error) { fail(stream, error); return }
      if (bytesRead <= 0) { stream.push(null); return }
      if (stream.pos !== undefined) stream.pos += bytesRead
      stream.bytesRead += bytesRead
      stream.push(bytesRead === buffer.length ? buffer : Buffer.from(Uint8Array.prototype.slice.call(buffer, 0, bytesRead)))
    })
  }
})

Object.defineProperty(readPrototype, 'close', {
  configurable: true,
  writable: true,
  value: function close (this: ReadStreamInstance, callback?: Done): void {
    if (typeof callback === 'function') finished(this, callback)
    this.destroy()
  }
})

/**
 * Node's `writeAll` and `writevAll`: the call is made again for what is left until all of it is written. `EAGAIN` is a write of
 * no bytes, and a write that moves nothing six times is a failure.
 */
function writeAll (
  stream: WriteStreamInstance, data: any, size: number, position: number | undefined, callback: Done,
  syscall: 'write' | 'writev', retries = 0
): void {
  const done: IoDone = (error, written, rest) => {
    if (error?.code === 'EAGAIN') { error = null; written = 0 }
    if (stream.destroyed || error) { callback(error || codedError(Error, 'ERR_STREAM_DESTROYED', `Cannot call ${syscall} after a stream was destroyed`)); return }
    stream.bytesWritten += written
    const tries = written ? 0 : retries + 1
    const left = size - written
    if (tries > 5) callback(Object.assign(codedError(Error, 'ERR_SYSTEM_ERROR', 'A system error occurred: undefined returned undefined (undefined)'), { name: 'SystemError' }))
    else if (left) {
      const next = syscall === 'write' ? rest.subarray(written) : [Buffer.concat(rest).subarray(written)]
      writeAll(stream, next, left, position === undefined ? undefined : position + written, callback, syscall, tries)
    } else callback()
  }
  const ops = stream[kFs]
  if (syscall === 'write') (ops.write as NonNullable<FileOps['write']>).call(ops, stream.fd as number, data, 0, size, position, done)
  else (ops.writev as NonNullable<FileOps['writev']>).call(ops, stream.fd as number, data, position, done)
}

/** One write of the stream: the bytes go in at the stream's position, which moves past them at once, so a later write queues behind. */
function writeChunks (stream: WriteStreamInstance, data: any, size: number, callback: Done, syscall: 'write' | 'writev'): void {
  // A file opened to append takes every chunk at its end, whatever `start` says, as on disk.
  const at = stream[kHandle] === undefined && typeof stream.flags === 'string' && isAppendFlag(stream.flags) ? undefined : stream.pos
  if (stream.pos !== undefined) stream.pos += size
  stream[kBusy] = true
  writeAll(stream, data, size, at, (error) => {
    stream[kBusy] = false
    // _destroy, which waits for this, closes the descriptor once the callback has heard the outcome.
    const destroyed = stream.destroyed
    callback(error)
    if (destroyed) stream.emit(kIoDone, error)
  }, syscall)
}

/** A chunk as a `Buffer` over its own bytes. */
function asBuffer (chunk: unknown): Buffer {
  const bytes = toBytes(chunk)
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

Object.defineProperty(writePrototype, '_write', {
  configurable: true,
  writable: true,
  value: function _write (this: WriteStreamInstance, chunk: unknown, _encoding: BufferEncoding, callback: Done): void {
    const bytes = asBuffer(chunk)
    writeChunks(this, bytes, bytes.length, callback, 'write')
  }
})

Object.defineProperty(writePrototype, '_writev', {
  configurable: true,
  writable: true,
  value: function _writev (this: WriteStreamInstance, entries: Array<{ chunk: unknown }>, callback: Done): void {
    const chunks = entries.map((entry) => asBuffer(entry.chunk))
    writeChunks(this, chunks, chunks.reduce((total, chunk) => total + chunk.length, 0), callback, 'writev')
  }
})

/** `_write` of a stream whose `fs` has `writev` alone. */
function writeOneByVector (this: WriteStreamInstance, chunk: unknown, _encoding: BufferEncoding, callback: Done): void {
  const bytes = asBuffer(chunk)
  writeChunks(this, [bytes], bytes.length, callback, 'writev')
}

Object.defineProperty(writePrototype, 'close', {
  configurable: true,
  writable: true,
  /** Real Node's fs.WriteStream#close: end the stream and call back on 'close', emitted once `_destroy` has released the descriptor. */
  value: function close (this: WriteStreamInstance, callback?: Done): void {
    if (typeof callback === 'function') {
      if ((this as unknown as { closed: boolean }).closed) { queueFromEventLoop(() => { callback() }); return }
      this.once('close', () => { callback() })
    }
    // A stream that keeps its descriptor is released when it finishes.
    if (!this.autoClose) this.once('finish', () => { this.destroy() })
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
