// fs.open's Node shape, over orivon.fs.open's FileHandle (handles.ts).
// THE LOCAL CURSOR (cursor.ts) IS THIS FILE'S WHOLE REASON TO EXIST: the contract
// deliberately has no implicit file position (handles.ts's own FileHandle
// doc comment -- a cursor is mutable state across an async IPC boundary,
// unsafe with a torrent writer's many in-flight positional writes), so
// Node's familiar `position: null` meaning "wherever this fd last left off"
// is reconstructed HERE, one layer up, never at the broker.
//
// THE CURSOR'S OWN CONTRACT MATCHES REAL NODE'S, NOT A SIMPLER ONE: a
// position of null/undefined/-1 is snapshotted BEFORE the call and advanced
// by the ACTUAL bytes transferred only once it resolves (Node's own
// lib/internal/fs/promises.js does exactly this for `kFilePosition`). Two
// null-position calls issued without awaiting the first race onto the same
// snapshot -- real Node's own documented hazard for concurrent fs.read/
// fs.write on one fd, not a bug introduced here.
//
// SCOPE LIMIT: FileHandle#createReadStream/createWriteStream below refuse by name: no Node stream is built over
// the handle's readable()/writable() yet.

import { EventEmitter } from 'events'
import type { FileHandle } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { toNodeStats, type NodeStats } from './stats.js'
import { decode, encode, encodingOf } from '../encoding.js'
import { toBytesJoined } from '../stream-bytes.js'
import { announce, canCreate, watchersExist } from './notices.js'
import { normalizeOpenFlags, openFlagged, openFlaggedSync } from './flags.js'
import { assertMode, confine, confineSync, fsError, guarded, type PathLike } from './paths.js'
import { refuseShim } from '../errors.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { isAppendFlag, LocalCursor, SyncLocalCursor } from './cursor.js'
import {
  assertRootOpenAllowed, isRootPath, rootDirectoryHandle, rootDirectoryHandleSync, rootReadError, rootTruncateError, rootWriteError
} from './root.js'
import { guardedSync, syncFsWithOpen, tryStatSync, type SyncFileHandleWire } from './sync-orivon.js'
import { pickedOpen, pickedTarget, READ_CHUNK } from './picked.js'
import { fromEventLoop, queueFromEventLoop, throwUncaught } from '../uncaught.js'

export type NodeCallback<T> = (error: Error | null, result?: T) => void

export interface NodeFsReadResult { bytesRead: number, buffer: Uint8Array }
export interface NodeFsWriteResult { bytesWritten: number, buffer: Uint8Array }
export interface NodeFsWritevResult { bytesWritten: number, buffers: readonly ArrayBufferView[] }


async function initialCursor (handle: FileHandle, flags: string): Promise<number> {
  if (!isAppendFlag(flags)) return 0
  return (await handle.stat()).size
}

/** fd -> handle, shared by fs.promises.open and the callback open/read/write/close family below (one registry, matching real Node's own fd being usable through either surface -- not two competing tables). */
const openByFd = new Map<number, NodeFileHandle>()
/**
 * fd -> handle for the *Sync family (SyncNodeFileHandle, below), a SEPARATE table from openByFd: an async-opened handle has no
 * blocking method to give a *Sync caller, and a Worker with no synchronous twin could never have produced a SyncFileHandleWire,
 * so a fd real only in the other table is a genuine EBADF, which badFdAsync/badFdSync name. `nextFd` is shared, so a number
 * never collides between the tables. `closeSync` is the one call that takes a descriptor of either. README.md's Design notes has the summary.
 */
const openByFdSync = new Map<number, SyncNodeFileHandle>()
let nextFd = 4

function badFd (syscall: string): Error & { code: string } {
  return fsError('EBADF', 'bad file descriptor', syscall)
}

/**
 * `openByFd`/`openByFdSync` stay two separate tables (that doc comment says
 * why), so an fd real in the OTHER family is still a real, ordinary EBADF
 * here -- Node's own one-fd-space guarantee does not hold across them. Named
 * rather than a bare "bad file descriptor", so a caller that opened with the
 * other family's `open`/`openSync` learns why its fd does not work here,
 * instead of assuming it was never open at all (fs/README.md's own Design
 * notes has the detail).
 */
function crossFamilyFd (syscall: string, otherFamily: 'fs.open' | 'fs.openSync'): Error & { code: string } {
  return fsError(
    'EBADF',
    `bad file descriptor (this fd was opened by ${otherFamily}, which this shim keeps in its own separate descriptor table -- see fs/README.md)`,
    syscall
  )
}

/** The callback/promise family's own "no such fd" error: EBADF, naming fs.openSync when the fd is only real over there. */
function badFdAsync (fd: number, syscall: string): Error & { code: string } {
  return openByFdSync.has(fd) ? crossFamilyFd(syscall, 'fs.openSync') : badFd(syscall)
}

/** The *Sync family's own "no such fd" error: EBADF, naming fs.open when the fd is only real over there. */
function badFdSync (fd: number, syscall: string): Error & { code: string } {
  return openByFd.has(fd) ? crossFamilyFd(syscall, 'fs.open') : badFd(syscall)
}

/**
 * The open handle of `fd` in the callback and promise family, or the `badFdAsync` error for `syscall`. The error is returned, not
 * thrown, because the callback family hands it to its callback (an `instanceof Error` tells the two apart; a handle is no Error).
 */
export function asyncHandleOf (fd: number, syscall: string): NodeFileHandle | (Error & { code: string }) {
  return openByFd.get(fd) ?? badFdAsync(fd, syscall)
}

/** The open handle of `fd` in the *Sync family, or the `badFdSync` error for `syscall`, thrown. */
export function syncHandleOf (fd: number, syscall: string): SyncNodeFileHandle {
  const handle = openByFdSync.get(fd)
  if (handle === undefined) throw badFdSync(fd, syscall)
  return handle
}

/** Node's FileHandle is an event emitter, and its one event is `'close'` (emitted by the first `close()`, see below). */
export class NodeFileHandle extends EventEmitter {
  readonly fd: number
  private readonly handle: FileHandle
  private readonly cursor: LocalCursor
  /** True only for the root-directory handle fs/root.ts builds -- read/write/truncate short-circuit before ever reaching `this.handle`'s own (unreachable in practice) versions of them, so their fabricated Node errno codes reach the caller unmangled by guarded()'s toNodeError, which only knows how to translate a real OrivonError. */
  private readonly isRoot: boolean
  /** The confined path, which `stat()` derives `ino` from so it agrees with a stat of the same path. */
  private readonly identity: string
  private closeEmitted = false
  /** The calls started on this handle that have not settled: what `closeSync` closes behind. */
  private readonly pending = new Set<Promise<unknown>>()

  private constructor (fd: number, handle: FileHandle, cursor: LocalCursor, identity: string, isRoot = false) {
    super()
    this.fd = fd
    this.handle = handle
    this.cursor = cursor
    this.identity = identity
    this.isRoot = isRoot
  }

  // `path` is mapped by fs/paths.ts's `confine`, the same as every other
  // fs call; the root ITSELF never reaches orivon.fs (fs/root.ts).
  static async open (path: PathLike, flags: string): Promise<NodeFileHandle> {
    const picked = pickedTarget(path, 'open')
    if (picked !== undefined) {
      const handle = await pickedOpen(picked, flags)
      const fd = nextFd++
      const wrapped = new NodeFileHandle(fd, handle, new LocalCursor(await guarded(async () => await initialCursor(handle, flags), { syscall: 'open', path })), picked.path, picked.rel === '')
      openByFd.set(fd, wrapped)
      return wrapped
    }
    const confined = await confine(path, 'open')
    if (isRootPath(confined)) {
      assertRootOpenAllowed(flags)
      const fd = nextFd++
      const wrapped = new NodeFileHandle(fd, rootDirectoryHandle(), new LocalCursor(0), confined, true)
      openByFd.set(fd, wrapped)
      return wrapped
    }
    const existed = !(canCreate(flags) && watchersExist()) || await getOrivon().fs.stat(confined).then(() => true, () => false)
    return await guarded(async () => {
      const handle = await openFlagged(async (at, mode) => await getOrivon().fs.open(at, mode), confined, flags)
      const cursor = new LocalCursor(await initialCursor(handle, flags))
      const fd = nextFd++
      const wrapped = new NodeFileHandle(fd, handle, cursor, confined)
      openByFd.set(fd, wrapped)
      if (!existed) announce(confined, 'rename')
      return wrapped
    }, { syscall: 'open', path })
  }

  /** Records `operation` as in flight until it settles, and hands it back untouched. */
  private track<T> (operation: Promise<T>): Promise<T> {
    this.pending.add(operation)
    const settled = (): void => { this.pending.delete(operation) }
    operation.then(settled, settled)
    return operation
  }

  async read (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): Promise<NodeFsReadResult> {
    if (this.isRoot) rootReadError()
    const bytesRead = await this.track(guarded(async () => await this.cursor.run(position, async (at) => {
      const bytes = await this.handle.read({ position: at, length })
      buffer.set(bytes, offset)
      return bytes.length
    }), { syscall: 'read' }))
    return { bytesRead, buffer }
  }

  async write (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): Promise<NodeFsWriteResult> {
    if (this.isRoot) rootWriteError()
    const data = offset === 0 && length === buffer.length ? buffer : buffer.subarray(offset, offset + length)
    const bytesWritten = await this.track(guarded(async () => await this.cursor.run(position, async (at) => await this.handle.write({ position: at, data })), { syscall: 'write' }))
    announce(this.identity, 'change')
    return { bytesWritten, buffer }
  }

  /** Real Node's FileHandle#writev: the views, in order, as one `write` -- so a null position writes at the cursor and moves it, as `write` does. */
  async writev (buffers: readonly ArrayBufferView[], position?: number | null): Promise<NodeFsWritevResult> {
    assertBufferArray(buffers)
    const joined = joinedViews(buffers)
    const { bytesWritten } = await this.write(joined, 0, joined.length, typeof position === 'number' ? position : null)
    return { bytesWritten, buffers }
  }

  /** Real Node's FileHandle#writeFile: the bytes go in at the current position, never truncating first, so a second call continues after the first. */
  async writeFile (data: unknown, options?: { encoding?: string | null } | string | null): Promise<void> {
    const bytes = encode(data, encodingOf(options))
    let written = 0
    while (written < bytes.length) {
      written += (await this.write(bytes, written, bytes.length - written)).bytesWritten
    }
  }

  /** Real Node's FileHandle#appendFile: an alias of writeFile, since the handle's own flags already say where a write lands. */
  async appendFile (data: unknown, options?: { encoding?: string | null } | string | null): Promise<void> { await this.writeFile(data, options) }

  /** Real Node's FileHandle#readFile: from the current position to the end of the file, moving the position, so a second call finds nothing left. An unknown encoding fails before a byte is read. */
  async readFile (options?: { encoding?: string | null } | string | null): Promise<Uint8Array | string> {
    const encoding = encodingOf(options)
    decode(new Uint8Array(0), encoding)
    const chunk = new Uint8Array(READ_CHUNK)
    const parts: Uint8Array[] = []
    for (;;) {
      const { bytesRead } = await this.read(chunk, 0, READ_CHUNK)
      if (bytesRead === 0) break
      parts.push(chunk.slice(0, bytesRead))
    }
    return decode(toBytesJoined(parts), encoding)
  }

  async stat (): Promise<NodeStats> { return await this.track(guarded(async () => toNodeStats(await this.handle.stat(), this.identity), { syscall: 'fstat' })) }

  async truncate (length = 0): Promise<void> {
    if (this.isRoot) rootTruncateError()
    await this.track(guarded(async () => { await this.handle.truncate(length) }, { syscall: 'ftruncate' }))
    announce(this.identity, 'change')
  }

  // No file-vs-directory branch, on purpose: whatever `getOrivon().fs.open` does with a directory path and flags 'r'
  // (fsync of a directory works on Linux/macOS and is EISDIR on some others) is exactly what this passes through, and
  // @seald-io/nedb's directory fsync already tolerates the platforms where opening one fails. For the ROOT (this.isRoot),
  // `this.handle` is fs/root.ts's own fake, whose sync() already resolves.
  async sync (): Promise<void> { await this.track(guarded(async () => { await this.handle.sync() }, { syscall: 'fsync' })) }

  /** Real Node's FileHandle#datasync -- fdatasync, a lighter-weight sync. orivon.fs's FileHandle contract has one durability primitive, not two (handles.ts's own FileHandle doc), so this is the same call as sync() under a second name, matching what a ported dependency expects to find. */
  async datasync (): Promise<void> { await this.track(guarded(async () => { await this.handle.sync() }, { syscall: 'fdatasync' })) }

  /** No mode to set (permissions.ts): succeeds while the descriptor is open. */
  async chmod (mode: unknown): Promise<void> { assertMode(mode) }

  /** Node's order: the close starts, then the first call emits `'close'` (a listener's error leaves the call), then the call returns the close's promise. */
  close (): Promise<void> {
    openByFd.delete(this.fd)
    const closing = guarded(async () => { await this.handle.close() }, { syscall: 'close' })
    this.emitClose()
    return closing
  }

  /**
   * `fs.closeSync`'s close: the descriptor leaves the table and `'close'` is emitted at once, and the handle closes only when every
   * call already started on it has settled, so a write begun before the close is on disk when the handle goes. The wait is outside
   * `guarded`: a pending call needs a slot of the queue, and the close must not hold one while it waits for it.
   */
  closeBehindPending (): Promise<void> {
    openByFd.delete(this.fd)
    const closing = Promise.allSettled([...this.pending]).then(async () => { await guarded(async () => { await this.handle.close() }, { syscall: 'close' }) })
    this.emitClose()
    return closing
  }

  private emitClose (): void {
    if (this.closeEmitted) return
    this.closeEmitted = true
    this.emit('close')
  }

  /** Real Node's own FileHandle stream methods: no Node stream is built over the handle's readable()/writable() yet, so these refuse by name rather than return one that moves no byte. */
  createReadStream (_opts?: { start?: number, end?: number }): never {
    throw refuseShim(
      'FileHandle#createReadStream', 'not-built',
      'FileHandle#createReadStream is not built in the shim. Use fs.createReadStream(path), read() ' +
      'positionally, or fs.readFile() for whole-file access.'
    )
  }

  createWriteStream (_opts?: { start?: number }): never {
    throw refuseShim(
      'FileHandle#createWriteStream', 'not-built',
      'FileHandle#createWriteStream is not built in the shim. Use fs.createWriteStream(path), write() ' +
      'positionally, or fs.writeFile() for whole-file access.'
    )
  }
}

// ---- fs.promises.open --------------------------------------------------

/** Node's default open flag, when the caller gives none. */
const DEFAULT_FLAGS = 'r'

export async function openHandle (path: PathLike, flags: string | number | null = DEFAULT_FLAGS, _mode?: number): Promise<NodeFileHandle> {
  return await NodeFileHandle.open(path, normalizeOpenFlags(flags))
}

// ---- callback fs.open/fs.read/fs.write/fs.close/fs.fstat/... ----------

/** `fs.open(path[, flags[, mode]], callback)`. The callback is always the last argument; `mode` is a POSIX permission bit this confined fs has nothing to set it on (fs/fs.ts's own `not-applicable` reasoning for chmod/chown), so it is accepted and ignored. */
export function open (path: PathLike, callback: NodeCallback<number>): void
export function open (path: PathLike, flags: string | number | null, callback: NodeCallback<number>): void
export function open (path: PathLike, flags: string | number | null, mode: number, callback: NodeCallback<number>): void
export function open (path: PathLike, ...args: readonly unknown[]): void {
  const callback = args[args.length - 1] as NodeCallback<number>
  const flags = args.length > 1 ? args[0] as string | number | null : null
  openHandle(path, flags).then(
    (handle) => { fromEventLoop(() => { callback(null, handle.fd) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

/** Node's own default when close is given no callback: success is silent, a failure is the process's uncaught exception. */
function throwFailure (error: Error | null): void {
  if (error !== null) throwUncaught(error)
}

/** Tells `callback`, from the event loop, how `closing` ended. */
function reportClose (closing: Promise<void>, callback: NodeCallback<void>): void {
  closing.then(() => { fromEventLoop(() => { callback(null) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

export function close (fd: number, callback: NodeCallback<void> = throwFailure): void {
  const handle = asyncHandleOf(fd, 'close')
  if (handle instanceof Error) { callback(handle); return }
  reportClose(handle.close(), callback)
}

export function read (
  fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null,
  callback: (error: Error | null, bytesRead: number, buffer: Uint8Array) => void
): void {
  const handle = asyncHandleOf(fd, 'read')
  if (handle instanceof Error) { callback(handle, 0, buffer); return }
  handle.read(buffer, offset, length, position).then(
    (result) => { fromEventLoop(() => { callback(null, result.bytesRead, result.buffer) }) },
    (error) => { fromEventLoop(() => { callback(error as Error, 0, buffer) }) }
  )
}

type WriteCallback = (error: Error | null, bytesWritten: number, buffer: Uint8Array) => void

/**
 * `fs.write(fd, buffer[, offset[, length[, position]]], callback)` -- every
 * trailing arg after `buffer` is optional, matching real Node's own defaults
 * (offset 0, the rest of the buffer, the fd's current cursor). Node's other
 * form, `fs.write(fd, string[, position[, encoding]], callback)`, shares
 * `../encoding.js`'s `encode()` with `fs.writeFile` -- the same utf8 default
 * and the same invalid-encoding error, never a second copy of that table.
 */
export function write (fd: number, buffer: Uint8Array, callback: WriteCallback): void
export function write (fd: number, buffer: Uint8Array, offset: number, callback: WriteCallback): void
export function write (fd: number, buffer: Uint8Array, offset: number, length: number, callback: WriteCallback): void
export function write (fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null, callback: WriteCallback): void
export function write (fd: number, data: string, callback: WriteCallback): void
export function write (fd: number, data: string, position: number | null, callback: WriteCallback): void
export function write (fd: number, data: string, position: number | null, encoding: string, callback: WriteCallback): void
export function write (fd: number, data: Uint8Array | string, ...args: readonly unknown[]): void {
  const callback = args[args.length - 1] as WriteCallback
  const rest = args.slice(0, -1)
  let buffer: Uint8Array
  let offset: number
  let length: number
  let position: number | null
  if (typeof data === 'string') {
    position = typeof rest[0] === 'number' ? rest[0] : null
    buffer = encode(data, typeof rest[1] === 'string' ? rest[1] : undefined)
    offset = 0
    length = buffer.length
  } else {
    buffer = data
    offset = typeof rest[0] === 'number' ? rest[0] : 0
    length = typeof rest[1] === 'number' ? rest[1] : buffer.length - offset
    position = rest.length > 2 ? rest[2] as number | null : null
  }
  const handle = asyncHandleOf(fd, 'write')
  if (handle instanceof Error) { callback(handle, 0, buffer); return }
  handle.write(buffer, offset, length, position).then(
    (result) => { fromEventLoop(() => { callback(null, result.bytesWritten, result.buffer) }) },
    (error) => { fromEventLoop(() => { callback(error as Error, 0, buffer) }) }
  )
}

/** Node's own check of a descriptor argument (`validateInt32(fd, 'fd', 0)`): a number, an integer, not negative. */
function assertFd (fd: unknown): void {
  if (typeof fd !== 'number') throw invalidArgType('fd', 'of type number', fd)
  if (!Number.isInteger(fd)) throw outOfRangeError('fd', 'an integer', fd)
  if (fd < 0 || fd > 0x7fffffff) throw outOfRangeError('fd', '>= 0 && <= 2147483647', fd)
}

/** Node's `validateBufferArray`: an array of ArrayBufferViews. */
function assertBufferArray (buffers: unknown): asserts buffers is readonly ArrayBufferView[] {
  if (!Array.isArray(buffers) || !buffers.every((view) => ArrayBuffer.isView(view))) throw invalidArgType('buffers', 'an ArrayBufferView[]', buffers)
}

/** The bytes of every view, one after another: a typed array or a DataView is its own bytes, not its elements. */
function joinedViews (buffers: readonly ArrayBufferView[]): Uint8Array {
  return toBytesJoined(buffers.map((view) => encode(view, null)))
}

type WritevCallback = (error: Error | null, bytesWritten: number, buffers: readonly ArrayBufferView[]) => void

/**
 * `fs.writev(fd, buffers[, position], callback)`: the views as one positional write, through the same `NodeFileHandle#write` that
 * `fs.write` takes, so a missing or non-number `position` writes at the descriptor's cursor and moves it. Node checks the
 * descriptor, the array and the callback before it does anything (and calls it `cb`); the callback hears `(error, bytesWritten,
 * buffers)`, `bytesWritten` 0 on a failure.
 */
export function writev (fd: number, buffers: readonly ArrayBufferView[], callback: WritevCallback): void
export function writev (fd: number, buffers: readonly ArrayBufferView[], position: number | null, callback: WritevCallback): void
export function writev (fd: number, buffers: readonly ArrayBufferView[], ...args: readonly unknown[]): void {
  assertFd(fd)
  assertBufferArray(buffers)
  const callback = args[1] ?? args[0]
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  const done = callback as WritevCallback
  const position = typeof args[0] === 'number' ? args[0] : null
  const handle = asyncHandleOf(fd, 'write')
  if (handle instanceof Error) { queueFromEventLoop(() => { done(handle, 0, buffers) }); return }
  handle.writev(buffers, position).then(
    (result) => { fromEventLoop(() => { done(null, result.bytesWritten, buffers) }) },
    (error) => { fromEventLoop(() => { done(error as Error, 0, buffers) }) }
  )
}

/** The bytes a view covers, whatever its element type. */
function bytesOf (view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

/** What `readv` reads in one go: the lengths of the views, added. */
function viewsLength (buffers: readonly ArrayBufferView[]): number {
  return buffers.reduce((total, view) => total + view.byteLength, 0)
}

/** The first `bytesRead` bytes of `joined` cut at the views' lengths and copied in, in order: a short read fills the first views, and leaves the rest as they were. */
function spreadInto (buffers: readonly ArrayBufferView[], joined: Uint8Array, bytesRead: number): void {
  let at = 0
  for (const view of buffers) {
    if (at >= bytesRead) return
    bytesOf(view).set(joined.subarray(at, Math.min(at + view.byteLength, bytesRead)))
    at += view.byteLength
  }
}

/** A list with no view is `EINVAL` for Node, whatever the descriptor, before anything is read. */
function noViewsError (): Error & { code: string } {
  return fsError('EINVAL', 'invalid argument', 'read')
}

/** Node reads at a position that is a safe integer and at the descriptor's cursor for anything else, a bigint and a string included. */
function readvPosition (position: unknown): number | null {
  return typeof position === 'number' && Number.isSafeInteger(position) ? position : null
}

type ReadvCallback = (error: Error | null, bytesRead: number, buffers: readonly ArrayBufferView[]) => void

/**
 * `fs.readv(fd, buffers[, position], callback)`: one positional read as long as the views together, through the same
 * `NodeFileHandle#read` that `fs.read` takes (so a missing or non-integer `position` reads at the descriptor's cursor and moves
 * it), then split across the views in order. Node checks the descriptor, the array and the callback before it does anything (and
 * calls it `cb`); the callback hears `(error, bytesRead, buffers)`, `bytesRead` 0 on a failure.
 */
export function readv (fd: number, buffers: readonly ArrayBufferView[], callback: ReadvCallback): void
export function readv (fd: number, buffers: readonly ArrayBufferView[], position: number | null, callback: ReadvCallback): void
export function readv (fd: number, buffers: readonly ArrayBufferView[], position?: unknown, callbackArgument?: unknown): void {
  assertFd(fd)
  assertBufferArray(buffers)
  // Node's `callback || position`: a falsy callback is what the position stood in for.
  const callback = callbackArgument || position
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  const done = callback as ReadvCallback
  if (buffers.length === 0) { queueFromEventLoop(() => { done(noViewsError(), 0, buffers) }); return }
  const handle = asyncHandleOf(fd, 'read')
  if (handle instanceof Error) { queueFromEventLoop(() => { done(handle, 0, buffers) }); return }
  const joined = new Uint8Array(viewsLength(buffers))
  handle.read(joined, 0, joined.length, readvPosition(position)).then(
    (result) => {
      spreadInto(buffers, joined, result.bytesRead)
      fromEventLoop(() => { done(null, result.bytesRead, buffers) })
    },
    (error) => { fromEventLoop(() => { done(error as Error, 0, buffers) }) }
  )
}

export function fstat (fd: number, callback: NodeCallback<NodeStats>): void {
  const handle = asyncHandleOf(fd, 'fstat')
  if (handle instanceof Error) { callback(handle); return }
  handle.stat().then((stat) => { fromEventLoop(() => { callback(null, stat) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

export function ftruncate (fd: number, callback: NodeCallback<void>): void
export function ftruncate (fd: number, length: number, callback: NodeCallback<void>): void
export function ftruncate (fd: number, ...args: readonly unknown[]): void {
  const callback = args[args.length - 1] as NodeCallback<void>
  const length = args.length > 1 ? args[0] as number : 0
  const handle = asyncHandleOf(fd, 'ftruncate')
  if (handle instanceof Error) { callback(handle); return }
  handle.truncate(length).then(() => { fromEventLoop(() => { callback(null) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

export function fchmod (fd: number, mode: unknown, callback: NodeCallback<void>): void {
  assertMode(mode)
  if (!openByFd.has(fd)) { callback(badFdAsync(fd, 'fchmod')); return }
  callback(null)
}

export function fchmodSync (fd: number, mode: unknown): void {
  assertMode(mode)
  if (!openByFdSync.has(fd)) throw badFdSync(fd, 'fchmod')
}

export function fsync (fd: number, callback: NodeCallback<void>): void {
  const handle = asyncHandleOf(fd, 'fsync')
  if (handle instanceof Error) { callback(handle); return }
  handle.sync().then(() => { fromEventLoop(() => { callback(null) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

// ---- openSync/readSync/writeSync/fstatSync/closeSync (ADR-0016's Worker
// amendment) -- LocalCursor's synchronous twin, over sync-orivon.ts's twin
// of orivon.fs.open. Built only where NodeFileHandle's own open() already
// works, so the two classes stay one idea told twice, once per execution
// model (this file's header owns that reasoning); a Sync fd is not
// recognised by the callback family above, or vice versa (openByFdSync's own
// doc comment says why). ----------------------------------------------

/** initialCursor's synchronous twin: seeds the cursor at the file's current size for an append flag, 0 otherwise. */
function initialCursorSync (handle: SyncFileHandleWire, flags: string): number {
  if (!isAppendFlag(flags)) return 0
  return handle.stat().size
}

class SyncNodeFileHandle {
  readonly fd: number
  private readonly handle: SyncFileHandleWire
  private readonly cursor: SyncLocalCursor
  private readonly isRoot: boolean
  private readonly identity: string

  private constructor (fd: number, handle: SyncFileHandleWire, cursor: SyncLocalCursor, identity: string, isRoot = false) {
    this.fd = fd
    this.handle = handle
    this.cursor = cursor
    this.identity = identity
    this.isRoot = isRoot
  }

  static open (path: PathLike, flags: string): SyncNodeFileHandle {
    const confined = confineSync(path, 'open', 'fs.openSync')
    if (isRootPath(confined)) {
      assertRootOpenAllowed(flags)
      const fd = nextFd++
      const wrapped = new SyncNodeFileHandle(fd, rootDirectoryHandleSync(), new SyncLocalCursor(0), confined, true)
      openByFdSync.set(fd, wrapped)
      return wrapped
    }
    const existed = !(canCreate(flags) && watchersExist()) || tryStatSync(confined) !== false
    return guardedSync(() => {
      const handle = openFlaggedSync((at, mode) => syncFsWithOpen('fs.openSync').open(at, mode), confined, flags)
      const cursor = new SyncLocalCursor(initialCursorSync(handle, flags))
      const fd = nextFd++
      const wrapped = new SyncNodeFileHandle(fd, handle, cursor, confined)
      openByFdSync.set(fd, wrapped)
      if (!existed) announce(confined, 'rename')
      return wrapped
    }, { syscall: 'open', path })
  }

  read (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): NodeFsReadResult {
    if (this.isRoot) rootReadError()
    const bytesRead = guardedSync(() => this.cursor.run(position, (at) => {
      const bytes = this.handle.read({ position: at, length })
      buffer.set(bytes, offset)
      return bytes.length
    }), { syscall: 'read' })
    return { bytesRead, buffer }
  }

  write (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): NodeFsWriteResult {
    if (this.isRoot) rootWriteError()
    const data = offset === 0 && length === buffer.length ? buffer : buffer.subarray(offset, offset + length)
    const bytesWritten = guardedSync(() => this.cursor.run(position, (at) => this.handle.write({ position: at, data })), { syscall: 'write' })
    announce(this.identity, 'change')
    return { bytesWritten, buffer }
  }

  stat (): NodeStats { return guardedSync(() => toNodeStats(this.handle.stat(), this.identity), { syscall: 'fstat' }) }

  close (): void {
    openByFdSync.delete(this.fd)
    guardedSync(() => { this.handle.close() }, { syscall: 'close' })
  }
}

/** `fs.openSync(path[, flags[, mode]])`. Also fs/core-sync.ts's own writeThroughHandleSync (appendFileSync, a non-'w' writeFileSync flag). */
export function openHandleSync (path: PathLike, flags: string | number | null = DEFAULT_FLAGS): SyncNodeFileHandle {
  return SyncNodeFileHandle.open(path, normalizeOpenFlags(flags))
}

export function openSync (path: PathLike, flags: string | number | null = DEFAULT_FLAGS, _mode?: number): number {
  return openHandleSync(path, flags).fd
}

/**
 * `fs.closeSync(fd)` closes a descriptor of either family. One from `openSync` closes over the synchronous twin, as it always did
 * (a Worker only). One from `fs.open` or `fs.promises.open` has no blocking close to make, so the descriptor leaves the table now,
 * and any later call on it is EBADF, while its handle closes behind the calls already started on it; a close that fails is the
 * process's uncaught exception, as for `fs.close` with no callback. Works on the page and in a Worker alike. Any other number is EBADF.
 */
export function closeSync (fd: number): void {
  const asynchronous = openByFd.get(fd)
  if (asynchronous !== undefined) {
    reportClose(asynchronous.closeBehindPending(), throwFailure)
    return
  }
  const handle = openByFdSync.get(fd)
  if (handle === undefined) throw badFd('close')
  handle.close()
}

export function readSync (
  fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null = null
): number {
  const handle = syncHandleOf(fd, 'read')
  return handle.read(buffer, offset, length, position).bytesRead
}

/** `fs.writeSync(fd, buffer[, offset[, length[, position]]])`, and Node's other form, `fs.writeSync(fd, string[, position[, encoding]])` -- the exported `write`'s own doc comment says why the string form shares `encode()` rather than a second copy of it. */
export function writeSync (fd: number, buffer: Uint8Array, offset?: number, length?: number, position?: number | null): number
export function writeSync (fd: number, data: string, position?: number | null, encoding?: string): number
export function writeSync (fd: number, data: Uint8Array | string, a?: number | null, b?: number | string, c?: number | null): number {
  const handle = syncHandleOf(fd, 'write')
  if (typeof data === 'string') {
    const position = typeof a === 'number' ? a : null
    const buffer = encode(data, typeof b === 'string' ? b : undefined)
    return handle.write(buffer, 0, buffer.length, position).bytesWritten
  }
  const offset = typeof a === 'number' ? a : 0
  const length = typeof b === 'number' ? b : data.length - offset
  const position = c === undefined ? null : c
  return handle.write(data, offset, length, position).bytesWritten
}

/** `fs.writevSync(fd, buffers[, position])`: the views as one `writeSync`, so it works where `writeSync` works and refuses where that refuses. */
export function writevSync (fd: number, buffers: readonly ArrayBufferView[], position?: number | null): number {
  assertFd(fd)
  assertBufferArray(buffers)
  const joined = joinedViews(buffers)
  return writeSync(fd, joined, 0, joined.length, typeof position === 'number' ? position : null)
}

/** `fs.readvSync(fd, buffers[, position])`: the views as one `readSync`, so it works where `readSync` works and refuses where that refuses. */
export function readvSync (fd: number, buffers: readonly ArrayBufferView[], position?: number | null): number {
  assertFd(fd)
  assertBufferArray(buffers)
  if (buffers.length === 0) throw noViewsError()
  const joined = new Uint8Array(viewsLength(buffers))
  const bytesRead = readSync(fd, joined, 0, joined.length, readvPosition(position))
  spreadInto(buffers, joined, bytesRead)
  return bytesRead
}

export function fstatSync (fd: number): NodeStats {
  const handle = syncHandleOf(fd, 'fstat')
  return handle.stat()
}
