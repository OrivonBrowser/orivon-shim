// `fs` module target (module-map.ts). Wraps orivon.fs's promise-returning
// methods (capability-api.ts) in Node's callback shape -- every confirmed
// caller (fs-chunk-store, webtorrent's own torrent.js, and now
// @seald-io/nedb's Node storage layer) uses plain callback-style fs or
// fs.promises, never a hand-rolled one.
//
// ENCODING IS THE SHIM'S JOB, NOT ORIVON'S (handles.ts's OrivonFs doc, A12):
// encoding.ts. Every callback export below is a thin wrapper over
// fs/core.ts's do*() functions, the SAME core fs.promises
// (fs/promises.ts) calls, so the two surfaces cannot drift
// (code-guidelines.md Rule 3). fs.open
// (fs/handle.ts) and fs.createReadStream/createWriteStream
// (fs/streams.ts, over that same local FileHandle) are real, and so are
// writev (fs/handle.ts) and opendir with Dir (fs/dir.ts); see each
// file's own header. symlink, readlink and a link-aware lstat answer for the
// symbolic links the shim keeps itself (fs/links.ts; orivon.fs has none), and
// every call that takes a path follows them (fs/paths.ts). FileHandle#createReadStream/createWriteStream -- a
// different surface -- still refuses.
//
// SYNCHRONOUS EXPORTS: readFileSync/existsSync work everywhere (ADR-0016);
// every other *Sync export works only in a Worker (fs/core-sync.ts), else
// refuses (fs/unsupported.ts) -- README.md's own Design notes has the detail.
//
// EVERY OTHER fs MEMBER (A135) names its gap: 'unimplemented'. The chmod
// family succeeds after an existence check (fs/permissions.ts), and so does
// the chown family (fs/ownership.ts).

import {
  Dirent,
  FsStats,
  statsFor,
  wantsBigInt,
  type NodeBigIntStats,
  type NodeStats,
  type StatOptions
} from './stats.js'
import { checkedTimes, toUnixTimestamp } from './timestamp.js'
import {
  close,
  closeSync,
  fchmod,
  fchmodSync,
  fstat,
  fstatSync,
  fsync,
  ftruncate,
  futimes,
  futimesSync,
  open,
  openHandle,
  openSync,
  read,
  readSync,
  readv,
  readvSync,
  write,
  writeSync,
  writev,
  writevSync,
  type NodeCallback
} from './handle.js'
import {
  Dir,
  opendir,
  opendirSync
} from './dir.js'
import {
  glob,
  globSync
} from './glob.js'
import {
  ReadStream,
  WriteStream,
  createReadStream,
  createWriteStream
} from './streams.js'
import {
  chmod,
  chmodSyncWith,
  lchmod
} from './permissions.js'
import {
  chown,
  chownSyncWith,
  fchown,
  fchownSync,
  lchown
} from './ownership.js'
import { link, linkSync } from './hard-links.js'
import {
  fdatasync,
  fdatasyncSync,
  fsyncSync
} from './durability.js'
import {
  ftruncateSync,
  truncate,
  truncateSync
} from './truncate.js'
import { exists } from './exists.js'
import {
  statfs,
  statfsSyncWith,
  type StatfsOptions
} from './statfs.js'
import { mkdtempDisposableSync } from './disposable.js'
import { watch } from './watch.js'
import {
  unwatchFile,
  watchFile
} from './watch-file.js'
import { openAsBlob } from './blob.js'
import {
  Utf8Stream,
  useFsMembers,
  type Utf8StreamMembers
} from './utf8-stream.js'
import promises from './promises.js'
import {
  doCopyFile,
  doMkdtemp
} from './copy.js'
import { abortError, getOptions, isDescriptor, mkdirOptions, removalOptions, validateFunction } from './arguments.js'
import { openRequest } from './flags.js'
import { syncFsHasOpen } from './sync-orivon.js'
import { descriptorPath } from './std-descriptors.js'
import { prepareWriteFile, readDescriptorSync, readFlaggedSync, writeDescriptorSync, writeFilePrepared, writePathSync } from './write-file.js'
import { copyFileMode, validatedPath } from './copy-arguments.js'
import { doCp, type CpOptions } from './cp.js'
import { doCopyFileSync } from './copy-sync.js'
import { doCpSync } from './cp-sync.js'
import { FS_CONSTANTS } from './constants.js'
import { systemBytes } from './system-bin.js'
import {
  appendPrepared,
  assertNoSocket,
  decodeFile,
  doAccess,
  doMkdir,
  doReadFile,
  doReaddir,
  doReadlink,
  doRealpath,
  doRename,
  doRm,
  doRmdir,
  doStat,
  doSymlink,
  doUnlink,
  doUtimes,
  prepareAppend,
  type MkdirOptions,
  type ReadFileOptions,
  type ReaddirOptions,
  type RmOptions,
  type RmdirOptions,
  type WriteFileOptions
} from './core.js'
import {
  mkdtempArguments,
  doAccessSync,
  doLstatSync,
  doMkdirSync,
  doMkdtempSync,
  doReaddirSync,
  doReadlinkSync,
  doRealpathSync,
  doRenameSync,
  doRmSync,
  doRmdirSync,
  doStatSync,
  doSymlinkSync,
  doUnlinkSync,
  doUtimesSync,
  existsSyncCore
} from './core-sync.js'
import type { NodeDirent } from './stats.js'
import { Buffer } from 'buffer'
import { encodingOf } from '../encoding.js'
import { fsError, pathText, toLinkedConfinedPath, type PathLike, throughNewLinksSync } from './paths.js'
import { isRootPath, rootIsDirectoryError } from './root.js'
import { readdirRecursiveCallback, readdirRecursiveSync, wantsRecursive } from './readdir-recursive.js'
import { guardedSync, readWholeSync, retriedSync } from './sync-orivon.js'
import { isPicked, syncTarget } from './sync-target.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import { otherFsMember } from './unsupported.js'
import { toNodeError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { fromEventLoop } from '../uncaught.js'

export {
  close,
  closeSync,
  fchmod,
  fchmodSync,
  fstat,
  fstatSync,
  fsync,
  ftruncate,
  futimes,
  futimesSync,
  open,
  openSync,
  read,
  readSync,
  readv,
  readvSync,
  write,
  writeSync,
  writev,
  writevSync
} from './handle.js'
export {
  Dir,
  opendir,
  opendirSync
} from './dir.js'
export {
  Dirent,
  FsStats as Stats
} from './stats.js'
export { toUnixTimestamp as _toUnixTimestamp } from './timestamp.js'
export {
  chmod,
  lchmod
} from './permissions.js'
export {
  chown,
  fchown,
  fchownSync,
  lchown
} from './ownership.js'
export { link, linkSync } from './hard-links.js'
export {
  fdatasync,
  fdatasyncSync,
  fsyncSync
} from './durability.js'
export {
  ftruncateSync,
  truncate,
  truncateSync
} from './truncate.js'
export { exists } from './exists.js'
export { statfs } from './statfs.js'
export { mkdtempDisposableSync } from './disposable.js'
export { watch } from './watch.js'
export {
  glob,
  globSync
} from './glob.js'
export {
  unwatchFile,
  watchFile
} from './watch-file.js'
export { openAsBlob } from './blob.js'
export { Utf8Stream } from './utf8-stream.js'
export {
  ReadStream,
  WriteStream,
  ReadStream as FileReadStream,
  WriteStream as FileWriteStream,
  createReadStream,
  createWriteStream
} from './streams.js'
import { pinNames } from '../pin-names.js'
export { default as promises } from './promises.js'
// Named as well as on the default export below: a bundled `require('fs')`
// reads named exports only, so data living solely on `default` is undefined.
export { FS_CONSTANTS as constants } from './constants.js'

/** Pops a trailing callback and an optional options object from a variadic tail -- the shape every fs.* call below shares once its own required leading args are removed. */
function splitTail<Options> (args: readonly unknown[]): { options: Options | undefined, callback: NodeCallback<unknown> } {
  const rest = [...args]
  const callback = rest.pop() as NodeCallback<unknown>
  const options = rest.length > 0 ? rest[0] as Options : undefined
  return { options, callback }
}


// Every function below is declared with real Node-shaped overloads (options
// optional, before the callback) rather than one loose `...args: unknown[]`
// signature, so a caller's callback parameters are inferred, not `any` --
// the implementation signature (the last one) still accepts the same
// variadic tail every overload above it can produce.

export function readFile (path: PathLike | number, callback: NodeCallback<Uint8Array | string>): void
export function readFile (path: PathLike | number, options: ReadFileOptions | string | null, callback: NodeCallback<Uint8Array | string>): void
export function readFile (path: PathLike | number, ...args: readonly unknown[]): void {
  // Node's own order: the callback, the options (encoding, flag, signal), an already aborted signal, then the flag and the path.
  const callback = (args[1] ?? args[0]) as NodeCallback<Uint8Array | string>
  validateFunction(callback, 'cb')
  const options = getOptions(args[0], { flag: 'r' } as ReadFileOptions) as ReadFileOptions
  if (!isDescriptor(path)) {
    if (options.signal?.aborted === true) { callback(abortError(options.signal)); return }
    openRequest(options.flag)
    pathText(path)
  }
  // `.then(onFulfilled, onRejected)`, never `.then(onFulfilled).catch(onRejected)`:
  // the two-callback form is the only one where a throw INSIDE onFulfilled
  // (here, inside the user's own callback) does not fall into onRejected and
  // re-invoke callback a second time. Node calls a callback exactly once --
  // every wrapper below relies on this same shape for that guarantee. What the
  // callback throws is the process's uncaught exception (../uncaught.ts), as in
  // Node, and never a rejection of this promise.
  doReadFile(path, options.encoding, { flag: options.flag, signal: options.signal }).then(
    (result) => { fromEventLoop(() => { callback(null, result) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function readFileSync (path: PathLike | number, options?: ReadFileOptions | string | null): Uint8Array | string {
  const descriptor = typeof path === 'number' ? path : descriptorPath(path)
  if (descriptor !== undefined) return decodeFile(readDescriptorSync(descriptor), encodingOf(options))
  path = path as PathLike
  const installed = systemBytes(path)
  if (installed !== undefined) return decodeFile(installed, encodingOf(options))
  const flag = typeof options === 'object' && options !== null ? options.flag : undefined
  if (flag !== undefined && flag !== 'r' && syncFsHasOpen()) return decodeFile(readFlaggedSync(path, flag), encodingOf(options))
  // A page opens nothing synchronously, so a link is told here: following the last name leads elsewhere.
  if (typeof flag === 'number' && (flag & FS_CONSTANTS.O_NOFOLLOW) !== 0 && !isPicked(path) &&
    toLinkedConfinedPath(path, 'open', false) !== toLinkedConfinedPath(path, 'open')) {
    throw fsError('ELOOP', 'too many symbolic links encountered', 'open', pathText(path))
  }
  // Still the one call with no async core to share: ADR-0016's synchronous
  // exception exists because orivon.fs.readFileSync itself is the only
  // synchronous orivon.fs entry point, so there is no async do*() version
  // of this call for fs/core.ts to hold -- decode() is shared, the
  // orivon.fs call underneath it is not.
  if (isPicked(path)) {
    const target = syncTarget(path, 'open', 'fs.readFileSync')
    return decodeFile(guardedSync(() => target.fs.readFile(target.at), { syscall: 'open', path }), encodingOf(options))
  }
  const confined = toLinkedConfinedPath(path, 'open')
  if (isRootPath(confined)) rootIsDirectoryError('read')
  const { value: bytes } = throughNewLinksSync(path, 'open', 'fs.readFileSync', confined,
    (at) => guardedSync(() => readWholeSync(at), { syscall: 'open', path }), (read) => read.length === 0)
  assertNoSocket(bytes, path)
  return decodeFile(bytes, encodingOf(options))
}

/**
 * With a synchronous twin (the page's, or a Worker's), a stat answers it
 * directly (core-sync.ts's existsSyncCore). Without one, it goes over
 * readFileSync, the one synchronous orivon.fs call (ADR-0016) -- a file it
 * can read exists, and so does a directory, which fails EISDIR. That route
 * cannot tell a missing path from one it may not read, so both are false,
 * as Node's own existsSync reports any failure.
 */
export function existsSync (path: PathLike): boolean {
  return existsSyncCore(path, (confined) => retriedSync(() => readWholeSync(confined)))
}

export interface StatSyncOptions extends StatOptions { throwIfNoEntry?: boolean }

/** statSync/lstatSync's shared `{ throwIfNoEntry: false }`: Node returns `undefined` for a missing path, and one through a file, instead of throwing (measured) -- any OTHER failure (a denial, EACCES) still throws, exactly as it always did. */
function statOrUndefined (run: () => NodeStats, options: StatSyncOptions | undefined): NodeStats | NodeBigIntStats | undefined {
  const bigint = wantsBigInt(options)
  if (options?.throwIfNoEntry === false) {
    try { return statsFor(run(), bigint) } catch (error) {
      const { code } = error as { code?: string }
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
      throw error
    }
  }
  return statsFor(run(), bigint)
}

/** ADR-0016's Worker amendment: works only in a Worker of a cross-origin isolated app (core-sync.ts's doStatSync); elsewhere it throws the same named refusal it always has. */
export function statSync (path: PathLike, options: StatSyncOptions & { bigint: true }): NodeBigIntStats | undefined
export function statSync (path: PathLike, options?: StatSyncOptions): NodeStats | undefined
export function statSync (path: PathLike, options?: StatSyncOptions): NodeStats | NodeBigIntStats | undefined {
  return statOrUndefined(() => doStatSync(path), options)
}

export function lstatSync (path: PathLike, options: StatSyncOptions & { bigint: true }): NodeBigIntStats | undefined
export function lstatSync (path: PathLike, options?: StatSyncOptions): NodeStats | undefined
export function lstatSync (path: PathLike, options?: StatSyncOptions): NodeStats | NodeBigIntStats | undefined {
  return statOrUndefined(() => doLstatSync(path), options)
}

/**
 * `utimes(path, atime, mtime, callback)`, which Node checks in this order: the callback, the path, each time. The times
 * are kept in a table of this page or Worker (times.ts), not on the disk, and a `stat` of the file answers them.
 */
export function utimes (path: PathLike, atime: unknown, mtime: unknown, callback: NodeCallback<void>): void {
  const done = callbackOf(callback)
  const times = checkedTimes(path, atime, mtime)
  doUtimes(path, times.atime, times.mtime, 'utime').then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/** `lutimes`: as `utimes`, but a link the shim keeps is not followed: its own times are set. */
export function lutimes (path: PathLike, atime: unknown, mtime: unknown, callback: NodeCallback<void>): void {
  const done = callbackOf(callback)
  const times = checkedTimes(path, atime, mtime)
  doUtimes(path, times.atime, times.mtime, 'lutime').then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function utimesSync (path: PathLike, atime: unknown, mtime: unknown): void {
  const times = checkedTimes(path, atime, mtime)
  doUtimesSync(path, times.atime, times.mtime, 'utime')
}

export function lutimesSync (path: PathLike, atime: unknown, mtime: unknown): void {
  const times = checkedTimes(path, atime, mtime)
  doUtimesSync(path, times.atime, times.mtime, 'lutime')
}

export function writeFileSync (path: PathLike | number, data: unknown, options?: WriteFileOptions | string | null): void {
  if (typeof path === 'number') { writeDescriptorSync(path, data, options); return }
  writePathSync(path, data, options, 'w')
}

export function appendFileSync (path: PathLike | number, data: unknown, options?: WriteFileOptions | string | null): void {
  if (typeof path === 'number') { writeDescriptorSync(path, data, options); return }
  writePathSync(path, data, options, 'a')
}

/** The folder `mkdir` with `recursive` made first, as Node answers; `undefined` when it made none. */
export function mkdirSync (path: PathLike, options?: MkdirOptions | number | string | null): string | undefined {
  const { recursive, mode } = mkdirOptions(options)
  pathText(path)
  return doMkdirSync(path, { recursive, mode })
}

export function readdirSync (path: PathLike, options?: ReaddirOptions | string | null): ReturnType<typeof doReaddirSync> {
  if (wantsRecursive(options, true)) return readdirRecursiveSync(path, options) as ReturnType<typeof doReaddirSync>
  return doReaddirSync(path, options)
}

export function rmSync (path: PathLike, opts?: RmOptions): void {
  pathText(path)
  doRmSync(path, opts)
}

export function rmdirSync (path: PathLike, opts?: RmdirOptions): void {
  pathText(path)
  doRmdirSync(path, opts)
}

export function renameSync (from: PathLike, to: PathLike): void {
  doRenameSync(from, to)
}

export function unlinkSync (path: PathLike): void {
  doUnlinkSync(path)
}

export function accessSync (path: PathLike, mode?: number): void {
  doAccessSync(path, 'access', 'fs.accessSync', mode)
}

export function copyFileSync (src: PathLike, dest: PathLike, mode?: number): void {
  doCopyFileSync(src, dest, mode)
}

export function mkdtempSync (prefix: PathLike, options: 'buffer' | { encoding: 'buffer' }): Buffer
export function mkdtempSync (prefix: PathLike, options?: { encoding?: string | null } | string | null): string
export function mkdtempSync (prefix: PathLike, options?: { encoding?: string | null } | string | null): string | Buffer {
  return doMkdtempSync(prefix, options)
}

export interface RealpathOptions { encoding?: string | null }

/** realpathSync/realpath share this: `encoding: 'buffer'` returns the path as a Buffer, same as readdir's own encoding option. */
function realpathResult (path: string, options: RealpathOptions | string | null | undefined): string | Buffer {
  return encodingOf(options) === 'buffer' ? Buffer.from(path) : path
}

/** ADR-0016's Worker amendment: works only in a Worker of a cross-origin isolated app (core-sync.ts's doRealpathSync); elsewhere it throws the same named refusal every other *Sync export does. `.native` bypasses Node's own realpath cache -- this shim keeps none, so it is the exact same call. */
export function realpathSync (path: PathLike, options?: RealpathOptions | string | null): string | Buffer {
  return realpathResult(doRealpathSync(path), options)
}
export namespace realpathSync {
  export function native (path: PathLike, options?: RealpathOptions | string | null): string | Buffer {
    return realpathResult(doRealpathSync(path), options)
  }
}

export function writeFile (path: PathLike | number, data: unknown, callback: NodeCallback<void>): void
export function writeFile (path: PathLike | number, data: unknown, options: WriteFileOptions | string, callback: NodeCallback<void>): void
export function writeFile (path: PathLike | number, data: unknown, ...args: readonly unknown[]): void {
  // Node's order: the callback, then the options, the data and the path, all thrown from the call.
  const { options, callback } = splitTail<WriteFileOptions | string>(args)
  validateFunction(callback, 'cb')
  const request = prepareWriteFile(path, data, options, false)
  writeFilePrepared(path, data, request).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function appendFile (path: PathLike | number, data: unknown, callback: NodeCallback<void>): void
export function appendFile (path: PathLike | number, data: unknown, options: WriteFileOptions | string | null, callback: NodeCallback<void>): void
export function appendFile (path: PathLike | number, data: unknown, ...args: readonly unknown[]): void {
  // Node's own order: the callback, then the options, the data and its encoding; an already aborted signal calls back at once.
  const callback = (args[1] ?? args[0]) as NodeCallback<void>
  validateFunction(callback, 'cb')
  const request = prepareAppend(path, data, args[0])
  if (request.signal?.aborted === true) { callback(abortError(request.signal)); return }
  appendPrepared(path, request).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function mkdir (path: PathLike, callback: NodeCallback<string | undefined>): void
export function mkdir (path: PathLike, options: MkdirOptions | number | string | null, callback: NodeCallback<string | undefined>): void
export function mkdir (path: PathLike, ...args: readonly unknown[]): void {
  // Node's own order: the mode and `recursive`, then the callback, then the path. A call with `recursive` calls back with the
  // first folder it made; one without calls back with the error slot alone.
  const callback = (typeof args[0] === 'function' ? args[0] : args[1]) as NodeCallback<string | undefined>
  const { recursive, mode } = mkdirOptions(typeof args[0] === 'function' ? undefined : args[0])
  validateFunction(callback, 'cb')
  pathText(path)
  doMkdir(path, { recursive, mode }).then(
    (first) => { fromEventLoop(() => { if (recursive) callback(null, first); else callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

type ReaddirEntries = ReadonlyArray<string | Uint8Array | NodeDirent>

export function readdir (path: PathLike, callback: NodeCallback<ReaddirEntries>): void
export function readdir (path: PathLike, options: ReaddirOptions | string | null, callback: NodeCallback<ReaddirEntries>): void
export function readdir (path: PathLike, ...args: readonly unknown[]): void {
  pathText(path) // Node throws for a path of the wrong type before any call, never through the callback
  const { options, callback } = splitTail<ReaddirOptions | string | null>(args)
  const listed = wantsRecursive(options, true) ? readdirRecursiveCallback(path, options) : doReaddir(path, options)
  listed.then(
    (entries) => { fromEventLoop(() => { callback(null, entries) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function stat (path: PathLike, callback: NodeCallback<NodeStats>): void
export function stat (path: PathLike, options: StatOptions & { bigint: true }, callback: NodeCallback<NodeBigIntStats>): void
export function stat (path: PathLike, options: StatOptions | undefined, callback: NodeCallback<NodeStats>): void
export function stat (path: PathLike, ...args: readonly unknown[]): void {
  const { options, callback } = splitTail<StatOptions>(args)
  const bigint = wantsBigInt(options)
  doStat(path).then(
    (result) => { fromEventLoop(() => { callback(null, statsFor(result, bigint)) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function lstat (path: PathLike, callback: NodeCallback<NodeStats>): void
export function lstat (path: PathLike, options: StatOptions & { bigint: true }, callback: NodeCallback<NodeBigIntStats>): void
export function lstat (path: PathLike, options: StatOptions | undefined, callback: NodeCallback<NodeStats>): void
export function lstat (path: PathLike, ...args: readonly unknown[]): void {
  const { options, callback } = splitTail<StatOptions>(args)
  const bigint = wantsBigInt(options)
  doStat(path, 'lstat').then(
    (result) => { fromEventLoop(() => { callback(null, statsFor(result, bigint)) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function rm (path: PathLike, callback: NodeCallback<void>): void
export function rm (path: PathLike, options: RmOptions, callback: NodeCallback<void>): void
export function rm (path: PathLike, ...args: readonly unknown[]): void {
  const callback = (typeof args[0] === 'function' ? args[0] : args[1]) as NodeCallback<void>
  pathText(path)
  const options = typeof args[0] === 'function' ? undefined : args[0]
  removalOptions(options, true)
  validateFunction(callback, 'cb')
  doRm(path, options).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function rename (from: PathLike, to: PathLike, callback: NodeCallback<void>): void {
  doRename(from, to).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function unlink (path: PathLike, callback: NodeCallback<void>): void {
  doUnlink(path).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function rmdir (path: PathLike, callback: NodeCallback<void>): void
export function rmdir (path: PathLike, options: RmdirOptions, callback: NodeCallback<void>): void
export function rmdir (path: PathLike, ...args: readonly unknown[]): void {
  // Node's own order: the callback, the path, then the options.
  const callback = (typeof args[0] === 'function' ? args[0] : args[1]) as NodeCallback<void>
  validateFunction(callback, 'cb')
  pathText(path)
  const options = typeof args[0] === 'function' ? undefined : args[0]
  removalOptions(options, false)
  doRmdir(path, options).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

function realpathCallback (path: PathLike, args: readonly unknown[]): void {
  const { options, callback } = splitTail<RealpathOptions | string | null>(args)
  doRealpath(path).then(
    (result) => { fromEventLoop(() => { callback(null, realpathResult(result, options)) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

export function realpath (path: PathLike, callback: NodeCallback<string | Buffer>): void
export function realpath (path: PathLike, options: RealpathOptions | string | null, callback: NodeCallback<string | Buffer>): void
export function realpath (path: PathLike, ...args: readonly unknown[]): void {
  realpathCallback(path, args)
}
export namespace realpath {
  export function native (path: PathLike, callback: NodeCallback<string | Buffer>): void
  export function native (path: PathLike, options: RealpathOptions | string | null, callback: NodeCallback<string | Buffer>): void
  export function native (path: PathLike, ...args: readonly unknown[]): void {
    realpathCallback(path, args)
  }
}

export function access (path: PathLike, callback: NodeCallback<void>): void
export function access (path: PathLike, mode: number, callback: NodeCallback<void>): void
export function access (path: PathLike, ...args: readonly unknown[]): void {
  const { options: mode, callback } = splitTail<unknown>(args)
  doAccess(path, 'access', mode).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

/** Node refuses a call without its callback before doing anything, with the callback named `cb`. */
function callbackOf (callback: unknown): NodeCallback<unknown> {
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  return callback as NodeCallback<unknown>
}

export function copyFile (src: PathLike, dest: PathLike, callback: NodeCallback<void>): void
export function copyFile (src: PathLike, dest: PathLike, mode: number, callback: NodeCallback<void>): void
export function copyFile (src: PathLike, dest: PathLike, ...args: readonly unknown[]): void {
  // Node checks the paths, then the callback, and the mode last, in the call itself: a lone argument that is not a function is the mode.
  validatedPath(src, 'src')
  validatedPath(dest, 'dest')
  const [first, second] = args
  const done = callbackOf(typeof first === 'function' ? first : second)
  const mode = typeof first === 'function' ? undefined : first
  copyFileMode(mode)
  doCopyFile(src, dest, mode).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function cp (src: PathLike, dest: PathLike, callback: NodeCallback<void>): void
export function cp (src: PathLike, dest: PathLike, options: CpOptions, callback: NodeCallback<void>): void
export function cp (src: PathLike, dest: PathLike, ...args: readonly unknown[]): void {
  const done = callbackOf(typeof args[0] === 'function' ? args[0] : args[1])
  doCp(src, dest, typeof args[0] === 'function' ? undefined : args[0] as CpOptions).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function cpSync (src: PathLike, dest: PathLike, options?: CpOptions): void {
  doCpSync(src, dest, options)
}

export function mkdtemp (prefix: PathLike, callback: NodeCallback<string | Buffer>): void
export function mkdtemp (prefix: PathLike, options: { encoding?: string | null } | string | null, callback: NodeCallback<string | Buffer>): void
export function mkdtemp (prefix: PathLike, ...args: readonly unknown[]): void {
  const done = callbackOf(typeof args[0] === 'function' ? args[0] : args[1])
  const options = typeof args[0] === 'function' ? undefined : args[0]
  mkdtempArguments(prefix, options)
  doMkdtemp(prefix, options).then(
    (path) => { fromEventLoop(() => { done(null, path) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export interface ReadlinkOptions { encoding?: string | null }

/** `readlink(path[, options], callback)`: the target of a link the shim keeps (links.ts); `options` is an encoding, `'buffer'` for a Buffer. */
export function readlink (path: PathLike, callback: NodeCallback<string | Buffer>): void
export function readlink (path: PathLike, options: ReadlinkOptions | string | null, callback: NodeCallback<string | Buffer>): void
export function readlink (path: PathLike, ...args: readonly unknown[]): void {
  const done = callbackOf(args.at(-1))
  doReadlink(path, args.length > 1 ? args[0] as ReadlinkOptions | string | null : undefined).then(
    (target) => { fromEventLoop(() => { done(null, target) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function readlinkSync (path: PathLike, options?: ReadlinkOptions | string | null): string | Buffer {
  return doReadlinkSync(path, options)
}

/** `symlink(target, path[, type], callback)`: `type` is accepted and changes nothing, since a link here leads to a file or a folder alike. */
export function symlink (target: PathLike, path: PathLike, callback: NodeCallback<void>): void
export function symlink (target: PathLike, path: PathLike, type: string | null, callback: NodeCallback<void>): void
export function symlink (target: PathLike, path: PathLike, ...args: readonly unknown[]): void {
  const done = callbackOf(args.at(-1))
  doSymlink(target, path).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function symlinkSync (target: PathLike, path: PathLike, _type?: string | null): void {
  doSymlinkSync(target, path)
}

export type { NodeBigIntStats, NodeStats }

export function chmodSync (path: PathLike, mode: unknown): void {
  chmodSyncWith(existsSync, path, mode)
}

/** As `chmodSync`; a function of its own, so it carries Node's name, `lchmodSync`, where Node has it (macOS). */
export function lchmodSync (path: PathLike, mode: unknown): void {
  chmodSyncWith(existsSync, path, mode)
}

/** Nothing is set (ownership.ts): the arguments are checked and the path must exist, as for `chmodSync`, so it works on a page too. */
export function chownSync (path: PathLike, uid: number, gid: number): void {
  chownSyncWith(existsSync, 'chown', path, uid, gid)
}

export function lchownSync (path: PathLike, uid: number, gid: number): void {
  chownSyncWith(existsSync, 'lchown', path, uid, gid)
}

export function statfsSync (path: PathLike, options?: StatfsOptions & { bigint?: false }): ReturnType<typeof statfsSyncWith>
export function statfsSync (path: PathLike, options: StatfsOptions & { bigint: true }): ReturnType<typeof statfsSyncWith>
export function statfsSync (path: PathLike, options?: StatfsOptions): ReturnType<typeof statfsSyncWith> {
  return statfsSyncWith(existsSync, path, options)
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/fs.js'

const fsMembers = refusingProxy({
  Dir,
  Dirent,
  FileReadStream: ReadStream,
  FileWriteStream: WriteStream,
  ReadStream,
  Stats: FsStats,
  Utf8Stream,
  WriteStream,
  _toUnixTimestamp: toUnixTimestamp,
  access,
  accessSync,
  appendFile,
  appendFileSync,
  chmod,
  chmodSync,
  chown,
  chownSync,
  close,
  closeSync,
  // fs.constants is data (POSIX flag numbers), not a function -- a
  // throwing-function refusal (A169) would misreport its own type, so this
  // is a real object rather than routed through otherFsMember.
  constants: FS_CONSTANTS,
  copyFile,
  copyFileSync,
  cp,
  cpSync,
  createReadStream,
  createWriteStream,
  exists,
  existsSync,
  fchmod,
  fchmodSync,
  fchown,
  fchownSync,
  fdatasync,
  fdatasyncSync,
  fstat,
  fstatSync,
  fsync,
  fsyncSync,
  ftruncate,
  ftruncateSync,
  futimes,
  futimesSync,
  glob,
  globSync,
  lchmod,
  lchmodSync,
  lchown,
  lchownSync,
  link,
  linkSync,
  lstat,
  lstatSync,
  lutimes,
  lutimesSync,
  mkdir,
  mkdirSync,
  mkdtemp,
  mkdtempDisposableSync,
  mkdtempSync,
  open,
  openAsBlob,
  openSync,
  opendir,
  opendirSync,
  promises,
  read,
  readFile,
  readFileSync,
  readSync,
  readdir,
  readdirSync,
  readlink,
  readlinkSync,
  readv,
  readvSync,
  realpath,
  realpathSync,
  rename,
  renameSync,
  rm,
  rmSync,
  rmdir,
  rmdirSync,
  stat,
  statSync,
  statfs,
  statfsSync,
  symlink,
  symlinkSync,
  truncate,
  truncateSync,
  unlink,
  unlinkSync,
  unwatchFile,
  utimes,
  utimesSync,
  watch,
  watchFile,
  write,
  writeFile,
  writeFileSync,
  writeSync,
  writev,
  writevSync
}, otherFsMember, REFUSED_NAMES.fs ?? [])

// A `Utf8Stream` calls the members of `fs` as they are when it is made, those of a branch that adds one included.
useFsMembers(() => fsMembers as unknown as Partial<Utf8StreamMembers>)

// The registered slot `Symbol.for('orivon.process.fs')` on the realm's global object: the synchronous calls `process.chdir`,
// `process.report.writeReport` and `process.loadEnvFile` make, which globals.ts may not import. Unset until this module loads.
;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.process.fs')] = { statSync, readFileSync, writeFileSync }
// `process.binding('constants').fs`: the table of `fs.constants`, in the object of parts polyfills/process-slots.ts describes,
// which this folder may not import.
const PARTS = Symbol.for('orivon.process.parts')
;((globalThis as Record<symbol, Record<string, unknown> | undefined>)[PARTS] ??= Object.create(null) as Record<string, unknown>)['constants.fs'] = FS_CONSTANTS

// Gives each function the name Node has for it: a bundle renames the bindings the names come from. fs.promises is pinned in promises.ts.
export default pinNames(fsMembers, {
  'FileReadStream#_construct': '_construct',
  'FileReadStream#_destroy': '_destroy',
  'FileReadStream#_read': '_read',
  'FileReadStream#close': 'close',
  'FileReadStream#open': 'open',
  'FileWriteStream#_construct': '_construct',
  'FileWriteStream#_destroy': '_destroy',
  'FileWriteStream#_write': '_write',
  'FileWriteStream#_writev': '_writev',
  'FileWriteStream#close': 'close',
  'FileWriteStream#destroySoon': 'destroySoon',
  'FileWriteStream#open': 'open',
  'ReadStream#_construct': '_construct',
  'ReadStream#_destroy': '_destroy',
  'ReadStream#_read': '_read',
  'ReadStream#close': 'close',
  'ReadStream#open': 'open',
  'WriteStream#_construct': '_construct',
  'WriteStream#_destroy': '_destroy',
  'WriteStream#_write': '_write',
  'WriteStream#_writev': '_writev',
  'WriteStream#close': 'close',
  'WriteStream#destroySoon': 'destroySoon',
  'WriteStream#open': 'open',
  _toUnixTimestamp: 'toUnixTimestamp',
  access: 'access',
  accessSync: 'accessSync',
  appendFile: 'appendFile',
  appendFileSync: 'appendFileSync',
  chmod: 'chmod',
  chmodSync: 'chmodSync',
  lchmod: 'lchmod',
  lchmodSync: 'lchmodSync',
  chown: 'chown',
  chownSync: 'chownSync',
  close: 'close',
  closeSync: 'closeSync',
  copyFile: 'copyFile',
  copyFileSync: 'copyFileSync',
  cp: 'cp',
  cpSync: 'cpSync',
  createReadStream: 'createReadStream',
  createWriteStream: 'createWriteStream',
  exists: 'exists',
  existsSync: 'existsSync',
  fchmod: 'fchmod',
  fchmodSync: 'fchmodSync',
  fchown: 'fchown',
  fchownSync: 'fchownSync',
  fdatasync: 'fdatasync',
  fdatasyncSync: 'fdatasyncSync',
  fstat: 'fstat',
  fstatSync: 'fstatSync',
  fsync: 'fsync',
  fsyncSync: 'fsyncSync',
  ftruncate: 'ftruncate',
  ftruncateSync: 'ftruncateSync',
  futimes: 'futimes',
  futimesSync: 'futimesSync',
  glob: 'glob',
  globSync: 'globSync',
  lchown: 'lchown',
  lchownSync: 'lchownSync',
  link: 'link',
  linkSync: 'linkSync',
  lstat: 'lstat',
  lstatSync: 'lstatSync',
  lutimes: 'lutimes',
  lutimesSync: 'lutimesSync',
  mkdir: 'mkdir',
  mkdirSync: 'mkdirSync',
  mkdtemp: 'mkdtemp',
  mkdtempDisposableSync: 'mkdtempDisposableSync',
  mkdtempSync: 'mkdtempSync',
  open: 'open',
  openAsBlob: 'openAsBlob',
  openSync: 'openSync',
  opendir: 'opendir',
  opendirSync: 'opendirSync',
  read: 'read',
  readFile: 'readFile',
  readFileSync: 'readFileSync',
  readSync: 'readSync',
  readdir: 'readdir',
  readdirSync: 'readdirSync',
  readlink: 'readlink',
  readlinkSync: 'readlinkSync',
  readv: 'readv',
  readvSync: 'readvSync',
  realpath: 'realpath',
  'realpath.native': 'native',
  realpathSync: 'realpathSync',
  'realpathSync.native': 'native',
  rename: 'rename',
  renameSync: 'renameSync',
  rm: 'rm',
  rmSync: 'rmSync',
  rmdir: 'rmdir',
  rmdirSync: 'rmdirSync',
  stat: 'stat',
  statSync: 'statSync',
  statfs: 'statfs',
  statfsSync: 'statfsSync',
  symlink: 'symlink',
  symlinkSync: 'symlinkSync',
  truncate: 'truncate',
  truncateSync: 'truncateSync',
  unlink: 'unlink',
  unlinkSync: 'unlinkSync',
  unwatchFile: 'unwatchFile',
  utimes: 'utimes',
  utimesSync: 'utimesSync',
  watch: 'watch',
  watchFile: 'watchFile',
  write: 'write',
  writeFile: 'writeFile',
  writeFileSync: 'writeFileSync',
  writeSync: 'writeSync',
  writev: 'writev',
  writevSync: 'writevSync'
})
