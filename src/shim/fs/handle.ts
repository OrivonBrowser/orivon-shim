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
// FileHandle#createReadStream/createWriteStream make the stream classes of streams.ts over the handle itself, which they
// keep open until they end (hold/release below), as Node's do.

import { helperMayBeWaitedFor, largeSeen, noteLarge, PAGE_CAP } from './sync-agent.js'
import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { inodeOf, statsFor, toNodeStats, wantsBigInt, type NodeBigIntStats, type NodeStats, type StatOptions } from './stats.js'
import { decode, encode } from '../encoding.js'
import { toBytesJoined } from '../stream-bytes.js'
import { announce, canCreate, watchersExist } from './notices.js'
import { openFlagged, openFlaggedSync, openRequest, type OpenRequest } from './flags.js'
import { abortError, bytesOfView, getOptions, invalidType, parseFileMode, unknownEncoding, validateBoolean, validateFunction, validateObject } from './arguments.js'
import { handleReadArguments, handleWriteArguments } from './handle-arguments.js'
import { PAST_EVERY_FILE, readArguments, writeArguments } from './io-arguments.js'
import { assertMode, confine, confineSync, fsError, guarded, pathText, nameUsed, type PathLike, isThere } from './paths.js'
import { invalidArgType, outOfRangeError, receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { validatedOwner } from './argument-checks.js'
import { ReadStream, WriteStream, type ReadStreamOptions, type WriteStreamOptions } from './streams.js'
import { BaseInterface, type ReadlineInterface } from '../polyfills/readline-interface.js'
import { webStreamOf } from './web-stream.js'
import { isAppendFlag, LocalCursor } from './cursor.js'
import { appendingAlone, appendsWhereTold, onWindows } from './host-system.js'
import { toUnixTimestamp } from './timestamp.js'
import { checkTimes, diskTimes, keepTimes, onDisk } from './times.js'
import { diskChmod, diskChmodSync, diskUtimes, diskUtimesSync } from './disk-entries.js'
import { changeMode, creationMode, keepNewMode, modeBits } from './modes.js'
import { flushRecords, flushRecordsSync, loadRecord } from './records.js'
import { keyOf } from './store-keys.js'
import { identityOf } from './open-paths.js'
import { refuseLink, refuseLinkSync } from './open-links.js'
import { isShared, tableVersion } from './links.js'
import { againFlags, openedElsewhere, openedElsewhereSync, ROUNDS } from './names.js'
import { touch, touches, touchSync } from './touch.js'
import {
  assertRootOpenAllowed, isRootPath, rootDirectoryHandle, rootDirectoryHandleSync, rootReadError, rootTruncateError, rootWriteError
} from './root.js'
import { besidePageFile } from './page-files.js'
import { guardedSync, syncFs, syncFsForFiles, syncFsHasOpen, syncFsWithOpen, trySyncFs, tryStatSync, type SyncFileHandleWire } from './sync-orivon.js'
import { heldWith, movable } from './open-moves.js'
import { retryLimited } from '../limit-retry.js'
import { closeBlockingSide, handleOverBlocking, openBlockingSide, openFiles, readable, reopenFlags, takeDescriptor, type OpenFile } from './open-files.js'
import { toFsError, type FsCall } from './errors.js'
import { extraPipe, pipeSides, standardSides } from './std-descriptors.js'
import { pickedOpen, pickedReopen, pickedTarget, READ_CHUNK } from './picked.js'
import { ownBytes } from './own-bytes.js'
import { progress } from './progress.js'
import { isPicked, openTarget } from './sync-target.js'
import { systemHandle } from './system-bin.js'
import { fromEventLoop, queueFromEventLoop, throwUncaught } from '../uncaught.js'
import { appFs } from './disk-names.js'

export type NodeCallback<T> = (error: Error | null, result?: T) => void

export interface NodeFsReadResult { bytesRead: number, buffer: ArrayBufferView }
export interface NodeFsWriteResult { bytesWritten: number, buffer: ArrayBufferView | string }
/** What a child holds of a file its parent gave it (`NodeFileHandle.lend`): both calls work at the file's one position. */
export interface LentFile {
  read (buffer: Uint8Array, offset: number, length: number): Promise<number>
  write (buffer: Uint8Array, offset: number, length: number): Promise<number>
  release (): void
}
export interface NodeFsWritevResult { bytesWritten: number, buffers: readonly ArrayBufferView[] }


/** A cursor for a file just opened: an append writes at the end; `a+` still reads from the start, as `O_APPEND` leaves the offset at 0. */
function cursorFor (flags: string, size: number): LocalCursor {
  if (!isAppendFlag(flags)) return new LocalCursor(0)
  return new LocalCursor(flags.includes('+') ? 0 : size, true, size)
}

async function openCursor (handle: FileHandle, flags: string): Promise<LocalCursor> {
  return cursorFor(flags, isAppendFlag(flags) ? (await handle.stat()).size : 0)
}

/** Whether a write leaves the cursor at an end only the file knows: `a+`, where others append and the next read starts there. */
const readsAfterAppend = (file: OpenFile): boolean => isAppendFlag(file.flags) && file.flags.includes('+')

/** Whether an append has to be told where the file ends by now: the system would write it at the position given. */
const seeksEnd = (file: OpenFile): boolean => isAppendFlag(file.flags) && appendsWhereTold()

function badFd (syscall: string): Error & { code: string } {
  return fsError('EBADF', 'bad file descriptor', syscall)
}

/** Which of descriptors 0, 1 and 2 have been put in the table: one that was closed stays closed. */
const standardOpened = new Set<number>()

/** The open file of `fd`, of either family, or `undefined`. */
export function fileOf (fd: number): OpenFile | undefined {
  const file = openFiles.get(fd)
  if (file !== undefined || standardOpened.has(fd)) return file
  if (fd !== 0 && fd !== 1 && fd !== 2) {
    const pipe = extraPipe(fd)
    if (pipe === undefined) return undefined
    standardOpened.add(fd)
    return NodeFileHandle.register({ ...pipeSides(pipe), cursor: new LocalCursor(0), path: `/dev/fd/${fd}`, flags: 'r+', fd, device: true })
  }
  standardOpened.add(fd)
  return NodeFileHandle.register({ ...standardSides(fd), cursor: new LocalCursor(0), path: `/dev/fd/${fd}`, flags: fd === 0 ? 'r' : 'w', fd, device: true })
}

/** The open file of `fd`, or `EBADF` for `syscall`, thrown. */
export function openFileOf (fd: number, syscall: string): OpenFile {
  const file = fileOf(fd)
  if (file === undefined) throw badFd(syscall)
  return file
}

/**
 * The callback-side handle of `fd`, or the `EBADF` for `syscall`. The error is returned, not thrown, because the callback
 * family hands it to its callback (an `instanceof Error` tells the two apart; a handle is no Error).
 */
export function asyncHandleOf (fd: number, syscall: string): NodeFileHandle | (Error & { code: string }) {
  return fileOf(fd)?.handle ?? badFd(syscall)
}

/**
 * A synchronous call on a file with no blocking side: the broker's refusal to open one, else what the channel says of a
 * handle here (none: a page's refusal by name; a picked file in a Worker: `EBADF`).
 */
function noBlockingSide (file: OpenFile, syscall: string): never {
  if (file.refused !== undefined) throw toFsError(file.refused, { syscall })
  syncFsWithOpen(`fs.${syscall === 'futime' ? 'futimes' : syscall}Sync`)
  throw badFd(syscall)
}

/** The open file of `fd` for the *Sync family, or its error for `syscall`, thrown. */
export function syncHandleOf (fd: number, syscall: string): SyncNodeFileHandle {
  const file = openFileOf(fd, syscall)
  if (file.blocking === undefined) noBlockingSide(file, syscall)
  return new SyncNodeFileHandle(file)
}

/** Node's own error for a call on a handle that is closed: not a system error, so it has no errno and no message of the OS. */
function closedHandleError (syscall: string): Error & { code: string, syscall: string } {
  return Object.assign(new Error('file closed'), { code: 'EBADF', syscall })
}

/** Node's ERR_INVALID_STATE: a call the handle's state does not allow. */
function invalidState (reason: string): Error & { code: string } {
  return codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${reason}`)
}

/** The number `getAsyncId` hands the next handle: Node's is the id its async hooks give the handle, which this shim has no hooks to give. */
let nextAsyncId = 1

/**
 * Node's FileHandle is an event emitter, and its one event is `'close'` (emitted by the first `close()`, see below).
 * It counts what keeps it open: the owner's own claim, each call in flight and each stream made over it. `close()` ends the
 * owner's claim, and the file is closed once the count reaches 0, so a read begun before the close is answered and a stream
 * over the handle ends first. From then on `fd` is `-1` and every call is `EBADF`, `file closed`, naming the call.
 */
export class NodeFileHandle extends EventEmitter {
  /** The descriptor number the tables know this handle by, which `fd` reads until the handle is closed. */
  private readonly descriptor: number
  private readonly handle: FileHandle
  private readonly cursor: LocalCursor
  /** True only for the root-directory handle fs/root.ts builds -- read/write/truncate short-circuit before ever reaching `this.handle`'s own (unreachable in practice) versions of them, so their fabricated Node errno codes reach the caller unmangled by guarded()'s toNodeError, which only knows how to translate a real OrivonError. */
  private readonly isRoot: boolean
  private readonly asyncId = nextAsyncId++
  /** False once the file is closed, on its way to be, or open for a child alone: what makes `fd` read `-1`. */
  private live = true
  private claims = 1
  /** The claims a child's `stdio` holds: while there is one, `closeSync` leaves the blocking side open for it. */
  private lent = 0
  /** A child's own call is being made: it goes on after the owner's close. */
  private forChild = false
  /** The close, from the first `close()` until the file is closed. */
  private closing: Promise<void> | null = null
  private settleClosing: { resolve: () => void, reject: (error: unknown) => void } | null = null
  private closeEmitted = false
  /** `readableWebStream` was called: it is allowed once, as Node's is. */
  private locked = false
  /** O_SYNC or O_DSYNC: every write is followed by a sync. */
  private synchronous = false
  /** The table's entry: the descriptor's blocking side and what else is kept of the file. */
  private file!: OpenFile

  private constructor (fd: number, handle: FileHandle, cursor: LocalCursor, isRoot = false) {
    super()
    this.descriptor = fd
    this.handle = handle
    this.cursor = cursor
    this.isRoot = isRoot
  }

  /**
   * Puts a file in the table. `asynchronous` is absent for a file only the blocking side opened, which the callback family
   * then reaches through it. A static, so no member of Node's FileHandle is added.
   */
  static register (opened: {
    asynchronous?: FileHandle, blocking?: SyncFileHandleWire | undefined, refused?: unknown, cursor: LocalCursor, path: string,
    flags: string, isRoot?: boolean, fd?: number, device?: boolean, name?: string | undefined
  }): OpenFile {
    const { asynchronous, blocking, refused, cursor, path, flags, isRoot = false, device = false, name } = opened
    const fd = opened.fd ?? takeDescriptor()
    const handle = new NodeFileHandle(fd, asynchronous ?? handleOverBlocking(blocking as SyncFileHandleWire), cursor, isRoot)
    const file: OpenFile = { fd, path, flags, cursor, handle, blocking, refused, blockingClosed: false, device, name }
    // Not enumerable: the record holds the handle, and `inspect` would print every FileHandle as a circular reference.
    Object.defineProperty(handle, 'file', { value: file, writable: true, enumerable: false })
    if (asynchronous !== undefined) heldWith(file, asynchronous)
    openFiles.set(fd, file)
    return file
  }

  /** What the file's times and modes are kept under, and what watchers are told: its path, while it has one (open-paths.ts). */
  private get identity (): string { return identityOf(this.file) }

  /** `closeSync` on a file with a blocking side: the side closes now, then the handle behind the calls already started on it. */
  static closeNow (handle: NodeFileHandle, report: (closing: Promise<void>) => void): void {
    try {
      if (handle.lent === 0) guardedSync(() => { closeBlockingSide(handle.file) }, { syscall: 'close' })
    } finally {
      report(handle.close())
    }
  }

  /** O_SYNC or O_DSYNC, carried to both sides. */
  static setSynchronous (handle: NodeFileHandle, value: boolean): void { handle.synchronous = value }

  static isSynchronous (handle: NodeFileHandle): boolean { return handle.synchronous }

  /** `openFile`, then what the flags ask beside the string orivon.fs takes (flags.ts): a sync after every write (O_SYNC), a folder and nothing else (O_DIRECTORY). */
  static async open (path: PathLike, flags: string, request: Pick<OpenRequest, 'synchronous' | 'directory' | 'noFollow'> = { synchronous: false, directory: false }, mode?: unknown): Promise<NodeFileHandle> {
    await refuseLink(path, { flags, noFollow: request.noFollow })
    const opened = await NodeFileHandle.openFile(path, flags, mode)
    if (request.directory && !(await opened.stat()).isDirectory()) {
      await opened.close().catch(() => {})
      throw fsError('ENOTDIR', 'not a directory', 'open', pathText(path))
    }
    opened.synchronous = request.synchronous
    return opened
  }

  // `path` is mapped by fs/paths.ts's `confine`, the same as every other
  // fs call; the root ITSELF never reaches orivon.fs (fs/root.ts).
  private static async openFile (path: PathLike, flags: string, mode?: unknown): Promise<NodeFileHandle> {
    const installed = systemHandle(path, flags)
    if (installed !== undefined) return NodeFileHandle.register({ ...installed, cursor: new LocalCursor(0), flags }).handle
    const picked = pickedTarget(path, 'open')
    if (picked !== undefined) {
      const opened = await pickedOpen(picked, flags)
      const handle = onWindows() && picked.rel !== '' ? movable(opened, async (at) => await pickedReopen(at, flags)) : opened
      const cursor = await guarded(async () => await openCursor(handle, flags), { syscall: 'open', path })
      return NodeFileHandle.register({ asynchronous: handle, cursor, path: picked.path, flags, isRoot: picked.rel === '' }).handle
    }
    const confined = await confine(path, 'open')
    if (isRootPath(confined)) {
      assertRootOpenAllowed(flags)
      const blocking = blockingSideOfRoot()
      return NodeFileHandle.register({ asynchronous: rootDirectoryHandle(), blocking, cursor: new LocalCursor(0), path: confined, flags, isRoot: true }).handle
    }
    const kept = canCreate(flags) ? creationMode(mode, false) : undefined
    const existed = !(canCreate(flags) && (kept !== undefined || watchersExist())) || await isThere(confined, path)
    const { at, handle, cursor, blocking, refused } = await openSides(path, confined, flags)
    let file: OpenFile
    const beside = besidePageFile(handle, blocking)
    // Where an open file cannot be moved, one that a rename can give back and open again by its new name.
    const asynchronous = onWindows()
      ? movable(beside, async (to) => {
        const again = await retryLimited(async () => await appFs().open(to, reopenFlags(flags)))
        const side = openBlockingSide(to, flags)
        Object.assign(file, { blocking: side.blocking, refused: side.refused, blockingClosed: false })
        return besidePageFile(again, side.blocking)
      }, () => { closeBlockingSide(file) })
      : beside
    file = NodeFileHandle.register({ asynchronous, blocking, refused, cursor, path: at, flags, name: nameUsed(path, at) })
    const made = file.handle
    if (!existed) announce(at, 'rename')
    if (kept !== undefined && !existed) { keepNewMode(at, kept, await handle.stat().catch(() => undefined)); await flushRecords() }
    return made
  }

  /** What `handle` has open. A static, so no member of Node's FileHandle is added. */
  static fileOf (handle: NodeFileHandle): OpenFile { return handle.file }

  /** `futimes`: the times are kept for the path the handle was opened on (times.ts). A static, so no member of Node's FileHandle is added. */
  static async setTimes (handle: NodeFileHandle, atime: number, mtime: number): Promise<void> {
    await handle.call('futime', async () => {
      const read = async (): Promise<FileStat> => await guarded(async () => await handle.handle.stat(), { syscall: 'futime' })
      let stat = await read()
      checkTimes(atime, mtime, 'futime')
      await loadRecord(keyOf(handle.identity))
      let written: FileStat | undefined
      if (!handle.file.device && handle.file.detached !== true && onDisk(handle.identity) && await diskUtimes(handle.identity, diskTimes(atime, mtime), { syscall: 'futime' })) written = await read()
      else if (stat.isDirectory && touches(handle.identity, mtime) && await touch(handle.identity)) stat = await read()
      keepTimes(handle.identity, stat, atime, mtime, 'futime', undefined, written)
      await flushRecords()
    })
  }

  /** What a stream made over the handle (streams.ts) does to keep it open until the stream ends. Statics, so no member of Node's FileHandle is added. */
  static hold (handle: NodeFileHandle): void { handle.claims += 1 }

  static release (handle: NodeFileHandle): void { handle.unclaim() }

  /**
   * A child's own duplicate of the descriptor: the file can be read and written through it until `release`, whatever its
   * owner closes, and the owner's close does not wait for that.
   */
  static lend (handle: NodeFileHandle): LentFile {
    handle.claims += 1
    handle.lent += 1
    let held = true
    const run = async <T>(call: () => Promise<T>): Promise<T> => {
      // Read by `call` below as the call is made, before anything is waited for.
      handle.forChild = held
      let made: Promise<T>
      try { made = call() } finally { handle.forChild = false }
      return await made
    }
    return {
      read: async (buffer, offset, length) => (await run(async () => await handle.read(buffer, offset, length, null))).bytesRead,
      write: async (buffer, offset, length) => (await run(async () => await handle.write(buffer, offset, length, null))).bytesWritten,
      release: () => {
        if (!held) return
        held = false
        handle.lent -= 1
        handle.unclaim()
      }
    }
  }

  /** The descriptor number, `-1` once the handle is closed. */
  get fd (): number { return this.live ? this.descriptor : -1 }

  getAsyncId (): number { return this.asyncId }

  /** Node's `fsCall`: a closed handle fails `EBADF` naming `syscall`; an open one cannot close under the call. */
  private async call<T> (syscall: string, operation: () => Promise<T>): Promise<T> {
    if (!this.live && !this.forChild) throw closedHandleError(syscall)
    this.claims += 1
    try {
      return await operation()
    } finally {
      this.unclaim()
    }
  }

  /** One claim fewer: the one that was keeping the file open being the last, it is closed now, and whoever asked to close it is told. */
  private unclaim (): void {
    if (this.claims <= 0) return
    this.claims -= 1
    if (this.claims !== 0) { this.leftToChildren(); return }
    const settle = this.settleClosing
    this.settleClosing = null
    const closing = this.startClose()
    if (settle === null) closing.catch(() => {})
    else closing.then(settle.resolve, settle.reject)
  }

  /** The owner has closed and none of its calls is running: its close is over, though children keep the file open. */
  private leftToChildren (): void {
    if (this.settleClosing === null || this.claims !== this.lent) return
    this.live = false
    this.settleClosing.resolve()
    this.settleClosing = null
  }

  /** Closes the file now: `fd` reads `-1` from here on. */
  private startClose (): Promise<void> {
    this.live = false
    return guarded(async () => { await this.closeSides() }, { syscall: 'close' })
  }

  /** Both sides, the first failure reported. */
  private async closeSides (): Promise<void> {
    const results = await Promise.allSettled([this.handle.close(), (async () => { closeBlockingSide(this.file) })()])
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }

  /**
   * Node's FileHandle#read, in every form it takes: `read()`, `read(options)`, `read(buffer[, offset[, length[, position]]])` and
   * `read(buffer, options)` (handle-arguments.ts reads them). The answer has no prototype, as Node's has.
   */
  async read (buffer?: unknown, offset?: unknown, length?: unknown, position?: unknown): Promise<NodeFsReadResult> {
    return await this.call('read', async () => {
      const request = handleReadArguments([buffer, offset, length, position])
      const where = request.position
      if (request.length === 0 || where === PAST_EVERY_FILE) return { __proto__: null, bytesRead: 0, buffer: request.buffer }
      if (this.isRoot) rootReadError()
      const bytesRead = await guarded(async () => await this.cursor.run(where, async (at) => {
        const bytes = await this.handle.read({ position: at, length: request.length })
        request.bytes.set(bytes, request.offset)
        return bytes.length
      }), { syscall: 'read' })
      return { __proto__: null, bytesRead, buffer: request.buffer }
    })
  }

  /** Node's FileHandle#readv: the views' bytes as one `read` as long as all of them, then cut across the views in order (as `fs.readv`, below). */
  async readv (buffers: readonly ArrayBufferView[], position?: unknown): Promise<{ bytesRead: number, buffers: readonly ArrayBufferView[] }> {
    return await this.call('readv', async () => {
      assertBufferArray(buffers)
      if (buffers.length === 0) throw noViewsError()
      const joined = new Uint8Array(viewsLength(buffers))
      const { bytesRead } = await this.read(joined, 0, joined.length, readvPosition(position))
      spreadInto(buffers, joined, bytesRead)
      return { bytesRead, buffers }
    })
  }

  /**
   * Node's FileHandle#write, in every form it takes: `write(buffer[, offset[, length[, position]]])`, `write(buffer, options)` and
   * `write(string[, position[, encoding]])` (handle-arguments.ts reads them). A view of no bytes is answered 0 before anything is
   * asked, and the answer has no prototype, as Node's has.
   */
  async write (buffer?: unknown, offset?: unknown, length?: unknown, position?: unknown): Promise<NodeFsWriteResult> {
    return await this.call('write', async () => {
      const request = handleWriteArguments([buffer, offset, length, position])
      if (ArrayBuffer.isView(request.given) && request.given.byteLength === 0) return { __proto__: null, bytesWritten: 0, buffer: request.given }
      if (this.isRoot) rootWriteError()
      const { bytes } = request
      const data = ownBytes(request.offset === 0 && request.length === bytes.length ? bytes : bytes.subarray(request.offset, request.offset + request.length))
      let large = false
      const bytesWritten = await guarded(async () => await this.cursor.run(request.position, async (at) => {
        const written = seeksEnd(this.file)
          ? await appendingAlone(keyOf(this.file.path), async () => await this.handle.write({ position: (await this.handle.stat()).size, data }))
          : await this.handle.write({ position: at, data })
        large = at + written > PAGE_CAP
        return readsAfterAppend(this.file) ? { bytes: written, end: (await this.handle.stat()).size } : written
      }, data.length), { syscall: 'write' })
      if (large) await largeSeen()
      if (this.synchronous) await guarded(async () => { await this.handle.sync() }, { syscall: 'fsync' })
      if (!this.file.device && this.file.detached !== true) announce(this.file.path, 'change', false, this.file.name)
      return { __proto__: null, bytesWritten, buffer: request.given }
    })
  }

  /** Real Node's FileHandle#writev: the views, in order, as one `write` -- so a null position writes at the cursor and moves it, as `write` does. */
  async writev (buffers: readonly ArrayBufferView[], position?: number | null): Promise<NodeFsWritevResult> {
    return await this.call('writev', async () => {
      assertBufferArray(buffers)
      const joined = joinedViews(buffers)
      const { bytesWritten } = await this.write(joined, 0, joined.length, typeof position === 'number' ? position : null)
      return { bytesWritten, buffers }
    })
  }

  /**
   * Real Node's FileHandle#writeFile: the bytes go in at the current position, never truncating first, so a second call continues
   * after the first. The data is a string, a view, or any iterable of either (an async one too), checked and written as Node's is.
   */
  async writeFile (data: unknown, options?: unknown): Promise<void> {
    await this.call('writeFile', async () => { await this.writeData(data, options) })
  }

  /** Real Node's FileHandle#appendFile: an alias of writeFile, since the handle's own flags already say where a write lands. Node's closed-handle error names `writeFile` for both. */
  async appendFile (data: unknown, options?: unknown): Promise<void> {
    await this.call('writeFile', async () => { await this.writeData(data, options) })
  }

  private async writeData (data: unknown, options: unknown): Promise<void> {
    const given = getOptions(options, { encoding: 'utf8', flush: false } as { encoding?: string | null, flush?: unknown })
    validateBoolean(given.flush ?? false, 'options.flush')
    const encoding = given.encoding || 'utf8'
    const { signal } = given
    let bytes: Uint8Array | undefined
    if (!ArrayBuffer.isView(data) && !isCustomIterable(data)) {
      if (typeof data !== 'string') throw invalidType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
      if (encoding === 'buffer') throw unknownEncoding(encoding)
      bytes = encode(data, encoding)
    }
    checkAborted(signal)
    if (bytes === undefined && !ArrayBuffer.isView(data)) {
      for await (const chunk of data as AsyncIterable<unknown>) {
        checkAborted(signal)
        await this.writeAll(chunkBytes(chunk, encoding), signal)
      }
      return
    }
    await this.writeAll(bytes ?? bytesOfView(data as ArrayBufferView), signal)
  }

  /** `bytes` in at the handle's position, in pieces with a look at the signal after each when there is one, and in as few writes as the file takes when there is none. */
  private async writeAll (bytes: Uint8Array, signal: AbortSignal | undefined): Promise<void> {
    let written = 0
    while (written < bytes.length) {
      const piece = signal === undefined ? bytes.length - written : Math.min(WRITE_PIECE, bytes.length - written)
      written += progress((await this.write(bytes, written, piece)).bytesWritten, piece)
      checkAborted(signal)
    }
  }

  /**
   * Real Node's FileHandle#readFile: from the current position to the end of the file, moving the position, so a second call finds
   * nothing left. An unknown encoding fails before a byte is read, and an aborted `signal` fails the call before and between the reads.
   */
  async readFile (options?: unknown): Promise<Uint8Array | string> {
    return await this.call('readFile', async () => {
      const { encoding, signal } = getOptions(options, { flag: 'r' } as { flag?: unknown })
      if (encoding === 'buffer') throw unknownEncoding(encoding)
      decode(new Uint8Array(0), encoding)
      checkAborted(signal)
      const chunk = new Uint8Array(READ_CHUNK)
      const parts: Uint8Array[] = []
      for (;;) {
        const { bytesRead } = await this.read(chunk, 0, READ_CHUNK)
        checkAborted(signal)
        if (bytesRead === 0) break
        parts.push(chunk.slice(0, bytesRead))
      }
      return decode(toBytesJoined(parts), encoding)
    })
  }

  async stat (options: StatOptions & { bigint: true }): Promise<NodeBigIntStats>
  async stat (options?: StatOptions): Promise<NodeStats>
  async stat (options?: StatOptions): Promise<NodeStats | NodeBigIntStats> {
    return await this.call('fstat', async () => {
      const bigint = wantsBigInt(options)
      await loadRecord(keyOf(this.identity))
      const stats = await guarded(async () => statsOfFile(this.file, await this.handle.stat()), { syscall: 'fstat' })
      if (stats.isFile() && stats.size > PAGE_CAP) await largeSeen()
      return statsFor(stats, bigint)
    })
  }

  async truncate (length = 0): Promise<void> {
    await this.call('ftruncate', async () => {
      if (this.isRoot) rootTruncateError()
      await guarded(async () => { await this.handle.truncate(length) }, { syscall: 'ftruncate' })
      if (length > PAGE_CAP) await largeSeen()
      if (this.file.detached !== true) announce(this.file.path, 'change', false, this.file.name)
    })
  }

  // No file-vs-directory branch, on purpose: whatever `getOrivon().fs.open` does with a directory path and flags 'r'
  // (fsync of a directory works on Linux/macOS and is EISDIR on some others) is exactly what this passes through, and
  // @seald-io/nedb's directory fsync already tolerates the platforms where opening one fails. For the ROOT (this.isRoot),
  // `this.handle` is fs/root.ts's own fake, whose sync() already resolves.
  async sync (): Promise<void> {
    await this.call('fsync', async () => { await guarded(async () => { await this.handle.sync() }, { syscall: 'fsync' }) })
  }

  /** Real Node's FileHandle#datasync -- fdatasync, a lighter-weight sync. orivon.fs's FileHandle contract has one durability primitive, not two (handles.ts's own FileHandle doc), so this is the same call as sync() under a second name, matching what a ported dependency expects to find. */
  async datasync (): Promise<void> {
    await this.call('fdatasync', async () => { await guarded(async () => { await this.handle.sync() }, { syscall: 'fdatasync' }) })
  }

  /** The mode is kept for the path the handle was opened on (modes.ts). */
  async chmod (mode: unknown): Promise<void> {
    await this.call('fchmod', async () => {
      assertMode(mode)
      await loadRecord(keyOf(this.identity))
      const read = async (): Promise<FileStat> => await guarded(async () => await this.handle.stat(), { syscall: 'fchmod' })
      const stat = await read()
      const set = onDisk(this.identity) && this.file.detached !== true && await diskChmod(this.identity, modeBits(mode), { syscall: 'fchmod' })
      changeMode(this.identity, stat, mode, set ? await read() : stat)
      await flushRecords()
    })
  }

  /** The ids are checked, as `fs.fchown` checks them, and nothing is set (ownership.ts). */
  async chown (uid: unknown, gid: unknown): Promise<void> {
    await this.call('fchown', async () => {
      validatedOwner(uid, 'uid')
      validatedOwner(gid, 'gid')
    })
  }

  /** The times are read as `futimes` reads them (atime first), then kept for the path the handle was opened on (times.ts). */
  async utimes (atime: unknown, mtime: unknown): Promise<void> {
    await this.call('futimes', async () => {
      const accessed = toUnixTimestamp(atime, 'atime')
      const modified = toUnixTimestamp(mtime, 'mtime')
      await NodeFileHandle.setTimes(this, accessed, modified)
    })
  }

  /**
   * Node's order: the close starts, then the first call emits `'close'` (a listener's error leaves the call), then the call
   * returns the close's promise. An own property, as Node's is, so it works taken off the handle. The descriptor leaves the
   * table at once. The file closes when no call and no stream is using it, so a write begun before the close is on disk when it goes.
   */
  readonly close = (): Promise<void> => {
    if (!this.live) return Promise.resolve()
    if (this.closing !== null) return this.closing
    openFiles.delete(this.descriptor)
    this.claims -= 1
    if (this.claims === 0) {
      this.closing = this.startClose().finally(this.forgetClosing)
    } else {
      this.closing = new Promise<void>((resolve, reject) => { this.settleClosing = { resolve, reject } }).finally(this.forgetClosing)
      this.leftToChildren()
    }
    const closing = this.closing
    this.emitClose()
    return closing
  }

  private readonly forgetClosing = (): void => { this.closing = null }

  private emitClose (): void {
    if (this.closeEmitted) return
    this.closeEmitted = true
    this.emit('close')
  }

  async [Symbol.asyncDispose] (): Promise<void> { await this.close() }

  /**
   * A byte `ReadableStream` over the rest of the file (web-stream.ts). `type` has no effect beyond a warning, and with `autoClose`
   * the handle is closed when the stream ends. Allowed once: the handle is locked by the first call, even one that failed on its
   * options, and the lock is not lifted when the stream ends.
   */
  readableWebStream (options: unknown = {}): ReadableStream<Uint8Array> {
    if (!this.live) throw invalidState('The FileHandle is closed')
    if (this.closing !== null) throw invalidState('The FileHandle is closing')
    if (this.locked) throw invalidState('The FileHandle is locked')
    this.locked = true
    validateObject(options, 'options')
    const { type = 'bytes', autoClose = false } = options as { type?: unknown, autoClose?: unknown }
    validateBoolean(autoClose, 'options.autoClose')
    if (type !== 'bytes') {
      const emit = (globalThis as { process?: { emitWarning?: (message: string, type?: string) => void } }).process?.emitWarning
      if (typeof emit === 'function') emit.call((globalThis as { process?: unknown }).process, 'A non-"bytes" options.type has no effect. A byte-oriented steam is always created.', 'ExperimentalWarning')
    }
    return webStreamOf({
      read: async (view) => (await this.read(view, 0, view.byteLength)).bytesRead,
      close: async () => { await this.close() },
      hold: () => { NodeFileHandle.hold(this) },
      release: () => { NodeFileHandle.release(this) },
      onClose: (listener) => { this.once('close', listener) }
    }, autoClose)
  }

  /** `fs.ReadStream` over this handle (streams.ts): it reads from where the handle is and closes the handle when it ends, unless `autoClose` is false. */
  createReadStream (options?: ReadStreamOptions): ReadStream {
    return new ReadStream(undefined, { ...options, fd: this })
  }

  createWriteStream (options?: WriteStreamOptions): WriteStream {
    return new WriteStream(undefined, { ...options, fd: this })
  }

  /**
   * The lines of the handle's read stream, made as `createReadStream` makes it, in the class Node's internal readline module
   * names `Interface` with `crlfDelay: Infinity`: the prompt and the events, and no `question`, as Node's.
   */
  readLines (options?: ReadStreamOptions): ReadlineInterface {
    return new BaseInterface({ input: this.createReadStream(options), crlfDelay: Infinity }) as ReadlineInterface
  }
}

// Node's class is `FileHandle`; the bundler renames a class that names itself in its own body (`class _NodeFileHandle`).
Object.defineProperty(NodeFileHandle, 'name', { value: 'FileHandle', configurable: true })

/** Both sides of the file `path` is, opened at `confined`, or where it is by now when names share its bytes (names.ts): before a byte goes through them. */
async function openSides (path: PathLike, confined: string, flags: string): Promise<{ at: string, handle: FileHandle, cursor: LocalCursor, blocking: SyncFileHandleWire | undefined, refused: unknown }> {
  for (let at = confined, asked = flags, round = 0; ; round += 1) {
    const since = tableVersion()
    let handle: FileHandle
    try {
      const [where, how] = [at, asked]
      handle = await guarded(async () => await openFlagged(async (to, mode) => await appFs().open(to, mode), where, how), { syscall: 'open', path })
    } catch (error) {
      const elsewhere = (error as { code?: string }).code === 'ENOENT' && round < ROUNDS ? await openedElsewhere(path, at, false, since) : undefined
      if (elsewhere === undefined) throw error
      at = elsewhere
      continue
    }
    const { blocking, refused } = openBlockingSide(at, asked)
    const closing = async (): Promise<void> => {
      try { blocking?.close() } catch { /* another file's side */ }
      await handle.close().catch(() => {})
    }
    try {
      if (isShared() && round < ROUNDS) {
        const empty = async (): Promise<boolean> => (await handle.stat()).size === 0 || (blocking !== undefined && syncFsHasOpen() && blocking.stat().size === 0)
        const elsewhere = await guarded(empty, { syscall: 'open', path }) ? await openedElsewhere(path, at, true, since) : undefined
        if (elsewhere !== undefined) {
          await closing()
          at = elsewhere
          asked = againFlags(flags)
          if (flags.includes('x') && (await guarded(async () => await appFs().stat(at), { syscall: 'open', path })).size > 0) throw fsError('EEXIST', 'file already exists', 'open', pathText(path))
          continue
        }
      }
      const cursor = await guarded(async () => await openCursor(handle, flags), { syscall: 'open', path })
      return { at, handle, cursor, blocking, refused }
    } catch (error) {
      await closing()
      throw error
    }
  }
}

/** The type bits of a character device, which descriptors 0, 1 and 2 are. */
const S_IFCHR = 0o020000

function statsOfFile (file: OpenFile, stat: FileStat): NodeStats {
  const stats = toNodeStats(stat, identityOf(file))
  // The file keeps its number when its name is gone.
  if (file.detached === true) (stats as { ino: number }).ino = inodeOf(file.path)
  // `mode` is read-only to a program's types and set here, on the object just made.
  if (file.device) (stats as { mode: number }).mode = S_IFCHR | 0o620
  return stats
}

// ---- fs.promises.open --------------------------------------------------

/** What `writeFile` writes at a time when it looks at a signal between the pieces. */
const WRITE_PIECE = 512 * 1024

/** What `Buffer.from(chunk, encoding)` makes of a piece an iterable gave: a view is its own bytes, a string, an `ArrayBuffer` and an array or array-like are taken as `Buffer.from` takes them, and anything else is refused in Node's words. */
function chunkBytes (chunk: unknown, encoding: string): Uint8Array {
  if (ArrayBuffer.isView(chunk)) return bytesOfView(chunk)
  const arrayLike = typeof chunk === 'object' && chunk !== null && typeof (chunk as { length?: unknown }).length === 'number'
  if (typeof chunk === 'string' || chunk instanceof ArrayBuffer || arrayLike) return Buffer.from(chunk as string, encoding as BufferEncoding)
  throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. ${receivedText(chunk)}`)
}

/** Node's `checkAborted`: an aborted signal fails the call. */
function checkAborted (signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal)
}

/** Node's `isCustomIterable`: something `for await` takes, that is not a string or a view (those are written whole). */
export function isCustomIterable (value: unknown): boolean {
  if (value === null || value === undefined || typeof value === 'string' || ArrayBuffer.isView(value)) return false
  const source = value as { [Symbol.iterator]?: unknown, [Symbol.asyncIterator]?: unknown }
  return typeof source[Symbol.iterator] === 'function' || typeof source[Symbol.asyncIterator] === 'function'
}

/** Node's default open flag, when the caller gives none. */
const DEFAULT_FLAGS = 'r'

/** `fs.promises.open(path[, flags[, mode]])`. `mode` is checked as Node checks it and kept nowhere: this confined fs has no permission bits to set it on. */
export async function openHandle (path: PathLike, flags: string | number | null = DEFAULT_FLAGS, mode?: unknown): Promise<NodeFileHandle> {
  pathText(path)
  const request = openRequest(flags)
  const parsed = parseFileMode(mode, 'mode', 0o666)
  const handle = await NodeFileHandle.open(path, request.flags, request, parsed)
  // A file opened to be read, already over the cap: the synchronous calls on it need the helper. One emptied or made has no size yet.
  if (helperMayBeWaitedFor() && !/[wx]/.test(request.flags)) {
    const stats = await handle.stat().catch(() => undefined)
    if (stats?.isFile() === true && stats.size > PAGE_CAP) await largeSeen()
  }
  return handle
}

// ---- callback fs.open/fs.read/fs.write/fs.close/fs.fstat/... ----------

/** `fs.open(path[, flags[, mode]], callback)`. The callback is always the last argument; `mode` is checked as Node checks it and kept nowhere, since this confined fs has no permission bit to set it on (fs/fs.ts's own `not-applicable` reasoning for chmod/chown). */
export function open (path: PathLike, callback: NodeCallback<number>): void
export function open (path: PathLike, flags: string | number | null, callback: NodeCallback<number>): void
export function open (path: PathLike, flags: string | number | null, mode: string | number | null, callback: NodeCallback<number>): void
export function open (path: PathLike, ...args: readonly unknown[]): void {
  // Node's own order: the path, the mode, the flags, then the callback.
  pathText(path)
  let callback: unknown
  let flags: unknown = 'r'
  let mode: unknown
  if (args.length < 2) {
    callback = args[0]
  } else if (typeof args[1] === 'function') {
    flags = args[0]
    callback = args[1]
  } else {
    flags = args[0]
    mode = args[1]
    callback = args[2]
    parseFileMode(mode, 'mode', 0o666)
  }
  openRequest(flags as string | number | null | undefined)
  validateFunction(callback, 'cb')
  const done = callback as NodeCallback<number>
  openHandle(path, flags as string | number | null | undefined, mode).then(
    (handle) => { fromEventLoop(() => { done(null, handle.fd) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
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

type ReadCallback = (error: Error | null, bytesRead: number, buffer: ArrayBufferView) => void

/** The fields of the options object `fs.read` and `fs.readSync` take in place of `offset`, `length` and `position`. */
export interface ReadOptions { offset?: number, length?: number, position?: number | bigint | null }

/**
 * `fs.read` in every form Node 24 takes: `(fd, buffer, offset, length, position, callback)`, `(fd, buffer, options, callback)`,
 * `(fd, options, callback)` and `(fd, callback)`, the buffer any typed array or `DataView`, the position a number or a bigint.
 * io-arguments.ts reads the arguments; a read of no bytes answers 0 without asking for the descriptor, as Node's does.
 */
export function read (fd: number, buffer: ArrayBufferView, offset: number, length: number, position: number | bigint | null, callback: ReadCallback): void
export function read (fd: number, buffer: ArrayBufferView, options: ReadOptions | null, callback: ReadCallback): void
export function read (fd: number, options: ReadOptions & { buffer?: ArrayBufferView } | null, callback: ReadCallback): void
export function read (fd: number, callback: ReadCallback): void
export function read (...args: readonly unknown[]): void {
  const request = readArguments(args, true)
  const callback = request.callback as ReadCallback
  if (request.length === 0 || request.position === PAST_EVERY_FILE) {
    const handle = request.length === 0 ? undefined : asyncHandleOf(request.fd, 'read')
    if (handle instanceof Error) { callback(handle, 0, request.buffer); return }
    queueFromEventLoop(() => { callback(null, 0, request.buffer) })
    return
  }
  const handle = asyncHandleOf(request.fd, 'read')
  if (handle instanceof Error) { callback(handle, 0, request.buffer); return }
  handle.read(request.bytes, request.offset, request.length, request.position).then(
    (result) => { fromEventLoop(() => { callback(null, result.bytesRead, request.buffer) }) },
    (error) => { fromEventLoop(() => { callback(error as Error, 0, request.buffer) }) }
  )
}

type WriteCallback = (error: Error | null, bytesWritten: number, buffer: ArrayBufferView | string) => void

/** The fields of the options object `fs.write` and `fs.writeSync` take in place of `offset`, `length` and `position`. */
export interface WriteOptions { offset?: number, length?: number, position?: number | null }

/**
 * `fs.write(fd, buffer[, offset[, length[, position]]], callback)`, the same with an options object in place of the three
 * (`{ offset, length, position }`), and `fs.write(fd, string[, position[, encoding]], callback)`, every trailing argument optional,
 * matching Node's defaults (offset 0, the rest of the buffer, the descriptor's current position). The string form shares
 * `../encoding.js`'s `encode()` with `fs.writeFile`, the same utf8 default and the same invalid-encoding error, never a second
 * copy of that table. The callback hears the buffer or the string it was given.
 */
export function write (fd: number, buffer: ArrayBufferView, callback: WriteCallback): void
export function write (fd: number, buffer: ArrayBufferView, offset: number, callback: WriteCallback): void
export function write (fd: number, buffer: ArrayBufferView, offset: number, length: number, callback: WriteCallback): void
export function write (fd: number, buffer: ArrayBufferView, offset: number, length: number, position: number | null, callback: WriteCallback): void
export function write (fd: number, buffer: ArrayBufferView, options: WriteOptions | null, callback: WriteCallback): void
export function write (fd: number, data: string, callback: WriteCallback): void
export function write (fd: number, data: string, position: number | null, callback: WriteCallback): void
export function write (fd: number, data: string, position: number | null, encoding: string, callback: WriteCallback): void
export function write (...args: readonly unknown[]): void {
  const request = writeArguments(args, true)
  const callback = request.callback as WriteCallback
  const handle = asyncHandleOf(request.fd, 'write')
  if (handle instanceof Error) { callback(handle, 0, request.given); return }
  handle.write(request.bytes, request.offset, request.length, request.position).then(
    (result) => { fromEventLoop(() => { callback(null, result.bytesWritten, request.given) }) },
    (error) => { fromEventLoop(() => { callback(error as Error, 0, request.given) }) }
  )
}

/**
 * `util.promisify` of the four calls whose callback hears two values answers `{ bytesRead, buffer }` and its likes, as
 * Node's does.
 */
function promisedAs (call: (...args: never[]) => void, count: string, given: string): void {
  const custom = {
    async [call.name] (...args: unknown[]): Promise<Record<string, unknown>> {
      return await new Promise((resolve, reject) => {
        (call as (...args: unknown[]) => void)(...args, (error: Error | null, moved: number, value: unknown) => {
          if (error !== null) reject(error)
          else resolve({ [count]: moved, [given]: value })
        })
      })
    }
  }[call.name]
  Object.defineProperty(call, Symbol.for('nodejs.util.promisify.custom'), { value: custom, configurable: true })
}
promisedAs(read, 'bytesRead', 'buffer')
promisedAs(write, 'bytesWritten', 'buffer')

/** Node's own check of a descriptor argument (`validateInt32(fd, 'fd', 0)`): a number, an integer, not negative. */
export function assertFd (fd: unknown): void {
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

/** Node reads at a position that is a safe integer, and at the descriptor's cursor for anything else: a negative one, a bigint and a string included. */
function readvPosition (position: unknown): number | null {
  return typeof position === 'number' && Number.isSafeInteger(position) && position >= 0 ? position : null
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

promisedAs(readv, 'bytesRead', 'buffers')
promisedAs(writev, 'bytesWritten', 'buffers')

export function fstat (fd: number, callback: NodeCallback<NodeStats>): void
export function fstat (fd: number, options: StatOptions & { bigint: true }, callback: NodeCallback<NodeBigIntStats>): void
export function fstat (fd: number, options: StatOptions | undefined, callback: NodeCallback<NodeStats>): void
export function fstat (fd: number, ...args: readonly unknown[]): void {
  const callback = args[args.length - 1] as NodeCallback<NodeStats | NodeBigIntStats>
  const bigint = wantsBigInt(args.length > 1 ? args[0] : undefined)
  const handle = asyncHandleOf(fd, 'fstat')
  if (handle instanceof Error) { callback(handle); return }
  handle.stat().then((stat) => { fromEventLoop(() => { callback(null, statsFor(stat, bigint)) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

/**
 * `futimes(fd, atime, mtime, callback)`: Node reads the times first (named `atime` and `mtime`), then the callback, then the
 * descriptor. The times are kept for the path the descriptor was opened on (times.ts).
 */
export function futimes (fd: number, atime: unknown, mtime: unknown, callback: NodeCallback<void>): void {
  const [accessed, modified] = [toUnixTimestamp(atime, 'atime'), toUnixTimestamp(mtime, 'mtime')]
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  assertFd(fd)
  const handle = asyncHandleOf(fd, 'futime')
  if (handle instanceof Error) { queueFromEventLoop(() => { callback(handle) }); return }
  NodeFileHandle.setTimes(handle, accessed, modified).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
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
  const handle = asyncHandleOf(fd, 'fchmod')
  if (handle instanceof Error) { callback(handle); return }
  handle.chmod(mode).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function fchmodSync (fd: number, mode: unknown): void {
  assertMode(mode)
  const file = openFileOf(fd, 'fchmod')
  if (isRootPath(file.path)) return
  // A file with no blocking side is stat by its path: the mode needs no handle.
  const stat = guardedSync(() => file.blocking === undefined ? syncFs('fs.fchmodSync').stat(file.path) : file.blocking.stat(), { syscall: 'fchmod' })
  const identity = identityOf(file)
  const set = onDisk(identity) && file.detached !== true && diskChmodSync(identity, modeBits(mode), { syscall: 'fchmod' }, 'fs.fchmodSync')
  changeMode(identity, stat, mode, set ? guardedSync(() => syncFs('fs.fchmodSync').stat(identity), { syscall: 'fchmod' }) : stat)
  flushRecordsSync('fs.fchmodSync')
}

export function fsync (fd: number, callback: NodeCallback<void>): void {
  const handle = asyncHandleOf(fd, 'fsync')
  if (handle instanceof Error) { callback(handle); return }
  handle.sync().then(() => { fromEventLoop(() => { callback(null) }) }, (error) => { fromEventLoop(() => { callback(error as Error) }) })
}

// ---- openSync/readSync/writeSync/fstatSync/closeSync: the blocking sides of the table's files (open-files.ts),
// over sync-orivon.ts's twin of orivon.fs.open. ----------------------------------------------

/** openCursor's synchronous twin. */
function openCursorSync (handle: SyncFileHandleWire, flags: string): LocalCursor {
  return cursorFor(flags, isAppendFlag(flags) ? handle.stat().size : 0)
}

/** openSides, blocking, for the one side it has. */
export function openSideSync (path: PathLike, confined: string, flags: string, call: FsCall = { syscall: 'open', path }): { at: string, blocking: SyncFileHandleWire } {
  for (let at = confined, asked = flags, round = 0; ; round += 1) {
    const since = tableVersion()
    let blocking: SyncFileHandleWire
    try {
      const [where, how] = [at, asked]
      blocking = guardedSync(() => openFlaggedSync((to, mode) => syncFsForFiles('fs.openSync').open(to, mode), where, how), call)
    } catch (error) {
      const elsewhere = (error as { code?: string }).code === 'ENOENT' && round < ROUNDS ? openedElsewhereSync('fs.openSync', path, at, false, since) : undefined
      if (elsewhere === undefined) throw error
      at = elsewhere
      continue
    }
    const elsewhere = isShared() && round < ROUNDS && guardedSync(() => blocking.stat().size, call) === 0 ? openedElsewhereSync('fs.openSync', path, at, true, since) : undefined
    if (elsewhere === undefined) return { at, blocking }
    try { blocking.close() } catch { /* another file's side */ }
    at = elsewhere
    asked = againFlags(flags)
    if (flags.includes('x') && guardedSync(() => syncFs('fs.openSync').stat(elsewhere).size, call) > 0) throw fsError('EEXIST', 'file already exists', 'open', pathText(path))
  }
}

/** The root's blocking side, where there is a blocking channel: the root is held by nothing, so a page's needs no helper. */
function blockingSideOfRoot (): SyncFileHandleWire | undefined {
  return trySyncFs() === undefined ? undefined : rootDirectoryHandleSync()
}

/** A file of the table seen by the synchronous family. It keeps no state of its own. */
export class SyncNodeFileHandle {
  private readonly file: OpenFile
  private readonly handle: SyncFileHandleWire

  constructor (file: OpenFile) {
    this.file = file
    this.handle = file.blocking as SyncFileHandleWire
  }

  get fd (): number { return this.file.fd }

  /** `openFile`, then what the flags ask beside the string orivon.fs takes (flags.ts): a sync after every write (O_SYNC), a folder and nothing else (O_DIRECTORY). */
  static open (path: PathLike, flags: string, request: Pick<OpenRequest, 'synchronous' | 'directory' | 'noFollow'> = { synchronous: false, directory: false }, mode?: unknown): SyncNodeFileHandle {
    refuseLinkSync(path, { flags, noFollow: request.noFollow })
    const opened = SyncNodeFileHandle.openFile(path, flags, mode)
    if (request.directory && !opened.stat().isDirectory()) {
      try { opened.close() } catch { /* the original error is the one that matters */ }
      throw fsError('ENOTDIR', 'not a directory', 'open', pathText(path))
    }
    NodeFileHandle.setSynchronous(opened.file.handle, request.synchronous)
    return opened
  }

  private static openFile (path: PathLike, flags: string, mode?: unknown): SyncNodeFileHandle {
    const installed = systemHandle(path, flags)
    if (installed !== undefined) return new SyncNodeFileHandle(NodeFileHandle.register({ blocking: installed.blocking, cursor: new LocalCursor(0), path: installed.path, flags }))
    if (isPicked(path)) {
      const target = openTarget(path, 'open', 'fs.openSync')
      return guardedSync(() => {
        const blocking = openFlaggedSync((at, mode) => target.fs.open(at, mode), target.at, flags)
        const cursor = openCursorSync(blocking, flags)
        return new SyncNodeFileHandle(NodeFileHandle.register({ blocking, cursor, path: target.at, flags }))
      }, { syscall: 'open', path })
    }
    const confined = confineSync(path, 'open', 'fs.openSync')
    if (isRootPath(confined)) {
      assertRootOpenAllowed(flags)
      return new SyncNodeFileHandle(NodeFileHandle.register({ blocking: rootDirectoryHandleSync(), cursor: new LocalCursor(0), path: confined, flags, isRoot: true }))
    }
    const kept = canCreate(flags) ? creationMode(mode, false) : undefined
    const existed = !(canCreate(flags) && (kept !== undefined || watchersExist())) || tryStatSync(confined) !== false
    const { at, blocking } = openSideSync(path, confined, flags)
    const cursor = guardedSync(() => openCursorSync(blocking, flags), { syscall: 'open', path })
    const file = NodeFileHandle.register({ blocking, cursor, path: at, flags, name: nameUsed(path, at) })
    if (!existed) announce(at, 'rename')
    if (kept !== undefined && !existed) { keepNewMode(at, kept, blocking.stat() as { mode?: number }); flushRecordsSync('fs.openSync') }
    return new SyncNodeFileHandle(file)
  }

  /** What `handle` has open. */
  static fileOf (handle: SyncNodeFileHandle): OpenFile { return handle.file }

  private get isRoot (): boolean { return isRootPath(this.file.path) }

  read (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): NodeFsReadResult {
    if (this.isRoot) rootReadError()
    if (!readable(this.file.flags)) throw badFd('read')
    const bytesRead = guardedSync(() => this.file.cursor.runSync(position, (at) => {
      const bytes = this.handle.read({ position: at, length })
      buffer.set(bytes, offset)
      return bytes.length
    }), { syscall: 'read' })
    return { bytesRead, buffer }
  }

  write (buffer: Uint8Array, offset = 0, length: number = buffer.length - offset, position: number | null = null): NodeFsWriteResult {
    if (this.isRoot) rootWriteError()
    const data = ownBytes(offset === 0 && length === buffer.length ? buffer : buffer.subarray(offset, offset + length))
    const bytesWritten = guardedSync(() => this.file.cursor.runSync(position, (at) => {
      const position = seeksEnd(this.file) ? this.handle.stat().size : at
      const written = this.handle.write({ position, data })
      if (position + written > PAGE_CAP) noteLarge()
      return readsAfterAppend(this.file) ? { bytes: written, end: this.handle.stat().size } : written
    }, data.length), { syscall: 'write' })
    if (NodeFileHandle.isSynchronous(this.file.handle)) guardedSync(() => { this.handle.sync() }, { syscall: 'fsync' })
    if (!this.file.device && this.file.detached !== true) announce(this.file.path, 'change', false, this.file.name)
    return { bytesWritten, buffer }
  }

  stat (): NodeStats { return guardedSync(() => statsOfFile(this.file, this.handle.stat()), { syscall: 'fstat' }) }

  /** `futimesSync`: as NodeFileHandle.setTimes. */
  static setTimes (handle: SyncNodeFileHandle, atime: number, mtime: number): void {
    const read = (): FileStat => guardedSync(() => handle.handle.stat(), { syscall: 'futime' })
    let stat = read()
    checkTimes(atime, mtime, 'futime')
    const identity = identityOf(handle.file)
    let written: FileStat | undefined
    // A page's open file answers its stat from memory, so the disk's date would only make the kept one look stale.
    if (syncFsHasOpen() && !handle.file.device && handle.file.detached !== true && onDisk(identity) && diskUtimesSync(identity, diskTimes(atime, mtime), { syscall: 'futime' }, 'fs.futimesSync')) written = read()
    else if (stat.isDirectory && touches(identity, mtime) && touchSync(syncFsForFiles('fs.futimesSync'), identity)) stat = read()
    keepTimes(identity, stat, atime, mtime, 'futime', undefined, written)
    flushRecordsSync('fs.futimesSync')
  }

  truncate (length: number): void {
    if (this.isRoot) rootTruncateError()
    guardedSync(() => { this.handle.truncate(length) }, { syscall: 'ftruncate' })
    if (length > PAGE_CAP) noteLarge()
    if (this.file.detached !== true) announce(this.file.path, 'change', false, this.file.name)
  }

  /** `syscall` is the call Node names in the error: `fsync`, or `fdatasync`, which the one durability primitive of the handle answers too. */
  sync (syscall: 'fsync' | 'fdatasync'): void { guardedSync(() => { this.handle.sync() }, { syscall }) }

  close (): void { NodeFileHandle.closeNow(this.file.handle, (closing) => { reportClose(closing, throwFailure) }) }
}

/** `fs.openSync(path[, flags[, mode]])`. Also fs/core-sync.ts's own writeThroughHandleSync (appendFileSync, a non-'w' writeFileSync flag). `mode` is checked as Node checks it and kept nowhere. */
export function openHandleSync (path: PathLike, flags: string | number | null = DEFAULT_FLAGS, mode?: unknown): SyncNodeFileHandle {
  pathText(path)
  const request = openRequest(flags)
  const parsed = parseFileMode(mode, 'mode', 0o666)
  return SyncNodeFileHandle.open(path, request.flags, request, parsed)
}

export function openSync (path: PathLike, flags: string | number | null = DEFAULT_FLAGS, mode?: unknown): number {
  return openHandleSync(path, flags, mode).fd
}

/**
 * `fs.closeSync(fd)`. A blocking side closes now; the callback side closes behind the calls already started on it, and a
 * close that fails there is the process's uncaught exception, as for `fs.close` with no callback. The descriptor leaves
 * the table at once. Any other number is EBADF.
 */
export function closeSync (fd: number): void {
  const file = openFileOf(fd, 'close')
  if (file.blocking === undefined) reportClose(file.handle.close(), throwFailure)
  else new SyncNodeFileHandle(file).close()
}

/** `fs.readSync(fd, buffer[, offset[, length[, position]]])` and `fs.readSync(fd, buffer[, options])`, every form Node 24 takes (io-arguments.ts reads them). */
export function readSync (fd: number, buffer: ArrayBufferView, offset?: number, length?: number, position?: number | bigint | null): number
export function readSync (fd: number, buffer: ArrayBufferView, options?: ReadOptions | null): number
export function readSync (...args: readonly unknown[]): number {
  const request = readArguments(args, false)
  if (request.length === 0) return 0
  const handle = syncHandleOf(request.fd, 'read')
  if (request.position === PAST_EVERY_FILE) return 0
  return handle.read(request.bytes, request.offset, request.length, request.position).bytesRead
}

/** `fs.writeSync(fd, buffer[, offset[, length[, position]]])`, the same with an options object, and Node's other form, `fs.writeSync(fd, string[, position[, encoding]])` -- the exported `write`'s own doc comment says why the string form shares `encode()` rather than a second copy of it. */
export function writeSync (fd: number, buffer: ArrayBufferView, offset?: number | null, length?: number, position?: number | null): number
export function writeSync (fd: number, buffer: ArrayBufferView, options?: WriteOptions | null): number
export function writeSync (fd: number, data: string, position?: number | null, encoding?: string): number
export function writeSync (...args: readonly unknown[]): number {
  const request = writeArguments(args, false)
  const handle = syncHandleOf(request.fd, 'write')
  return handle.write(request.bytes, request.offset, request.length, request.position).bytesWritten
}

/** `fs.writevSync(fd, buffers[, position])`: the views as one `writeSync`, so it works where `writeSync` works and refuses where that refuses. */
export function writevSync (fd: number, buffers: readonly ArrayBufferView[], position?: number | null): number {
  assertFd(fd)
  assertBufferArray(buffers)
  const joined = joinedViews(buffers)
  return writeSync(fd, joined, 0, joined.length, typeof position === 'number' ? position : null)
}

/** `futimesSync(fd, atime, mtime)`: as `futimes`, over a descriptor of `openSync`, so in a Worker only. */
export function futimesSync (fd: number, atime: unknown, mtime: unknown): void {
  const [accessed, modified] = [toUnixTimestamp(atime, 'atime'), toUnixTimestamp(mtime, 'mtime')]
  assertFd(fd)
  SyncNodeFileHandle.setTimes(syncHandleOf(fd, 'futime'), accessed, modified)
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

export function fstatSync (fd: number, options: StatOptions & { bigint: true }): NodeBigIntStats
export function fstatSync (fd: number, options?: StatOptions): NodeStats
export function fstatSync (fd: number, options?: StatOptions): NodeStats | NodeBigIntStats {
  const bigint = wantsBigInt(options)
  assertFd(fd)
  const handle = syncHandleOf(fd, 'fstat')
  return statsFor(handle.stat(), bigint)
}
