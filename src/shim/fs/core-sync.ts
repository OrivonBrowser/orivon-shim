// The synchronous twin of core.ts's do*() functions -- ADR-0016's amendment:
// every path-based fs *Sync call works in a Worker (a forked child or a
// worker_threads thread) of a cross-origin isolated app, over the Worker's
// synchronous twin (sync-orivon.ts). Elsewhere it throws the same named
// refusal (fs/unsupported.ts's OrivonFsUnsupportedError, thrown by
// sync-orivon.ts's syncFs()).
//
// SHARES CONFINEMENT, ROOT SPECIAL-CASING, STATS CONVERSION AND ENCODING
// WITH core.ts'S ASYNC do*() FUNCTIONS (fs/paths.ts, fs/root.ts, fs/stats.ts,
// encoding.ts) -- the only thing that cannot be shared with them is the
// "await" itself: a *Sync export must return its result, never a Promise,
// so each function below is core.ts's matching do*() with `await` and
// `confine`'s tmpdir Promise both replaced by their synchronous equivalents.

import { direntNamed, direntOf, lazyDirent, toNodeStats, type NodeDirent, type NodeStats } from './stats.js'
import { checkTimes, diskTimes, dropTimesUnder, keepTimes, moveTimes, onDisk } from './times.js'
import { creationMode, keepNewMode, permits, usualMode } from './modes.js'
import { flushRecordsSync, loadRecordsSync, recordOf, setRecord } from './records.js'
import { clearProbesSync, touches, touchSync } from './touch.js'
import { dataKeyOf } from './store-keys.js'
import { followRemoval, followRename } from './open-paths.js'
import { isKeptLinkSync } from './open-links.js'
import { renameWithOpenFilesSync } from './open-moves.js'
import { onWindows } from './host-system.js'
import {
  assertRootMkdirAllowed, isRootPath, rootIsDirectoryError, rootNotRemovableError, rootStat
} from './root.js'
import { asReadlinkError, confineSync, fsError, noSuchLinkError, notALinkError, pathText, throughNewLinksSync, toConfinedPath, nameUsed, type PathLike } from './paths.js'
import { progress } from './progress.js'
import { entryAt, forgetMissing, isEmptyFile, isShared, keyOf, linkAt, linkTargetOfSync, refreshSync, touchesLinks, tableVersion, tooLong } from './links.js'
import { didPlainly } from './link-changes.js'
import { changeForSync, removeOneSync, removeTreeSync, renameOneSync, ROUNDS, writeByPathSync } from './names.js'
import { isSocketEntrySync } from './socket-entries.js'
import { ancestorOf, ancestorStat, assertAncestorMkdirAllowed } from './ancestors.js'
import { entryStatSync } from './entry-kinds.js'
import { nameIn } from './entry-name.js'
import { kindOf, rememberStat } from './kind-cache.js'
import { isPicked, syncTarget, type SyncTarget } from './sync-target.js'
import { openHandleSync, SyncNodeFileHandle } from './handle.js'
import { pickedPresenceSync } from './picked.js'
import { systemAccess, systemExists, systemFound, systemListing, systemMkdir, systemRealpath } from './system-bin.js'
import { announce, announceRenamedTo, announceWrite, watchersExist } from './notices.js'
import { markRoot } from './root-index.js'
import { listRootDiskSync, listRootSync } from './root-list.js'
import { diskRmdirSync, diskUtimesSync, listKindsSync, throughFileSync } from './disk-entries.js'
import { noteLarge, PAGE_CAP } from './sync-agent.js'
import { guardedSync, retriedSync, sleepSync, syncFs, trySyncFs, tryStatSync, type SyncOrivonFs } from './sync-orivon.js'
import { toFsError } from './errors.js'
import { spin } from './sync-agent.js'
import type { FsCall } from './errors.js'
import { toNodeError } from '../node-errors.js'
import { encode, encodingOf } from '../encoding.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { permissionsAsked, assertLinkEncoding, assertNoFolderOverFile, cutAtSeparator, linkTargetResult, pathIsDirectoryError, warnRecursiveRmdir } from './core.js'
import type { Found, MkdirOptions, ReaddirOptions, ReadFileOptions, WriteFileOptions } from './core.js'
import { getOptions, invalidType, removalOptions, warnedOnce } from './arguments.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import type { DirectoryEntry, FileStat } from '../../contracts/handles.js'
import { Buffer } from 'buffer'
import { dirname, join } from 'path/posix'

/** core.ts's findStat, blocking: `api` names the call that asked in the refusal where there is no synchronous channel. */
export function findStatSync (path: PathLike, syscall: string, api: string, follows: boolean): Found {
  const installed = systemFound(path, syscall)
  if (installed !== undefined) return installed
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) return { stat: ancestorStat(), identity: ancestor.path }
  if (isPicked(path)) {
    const target = syncTarget(path, syscall, api)
    return { stat: guardedSync(() => target.fs.stat(target.at), { syscall, path }), identity: target.at }
  }
  let confined = confineSync(path, syscall, api, follows)
  if (isRootPath(confined)) return { stat: rootStat(), identity: confined }
  const statAt = (at: string): FileStat => {
    try {
      return isRootPath(at) ? rootStat() : guardedSync(() => syncFs(api).stat(at), { syscall, path })
    } catch (error) {
      if (!follows) forgetMissing(keyOf(at))
      throughFileSync(at, error, { syscall, path }, api)
      throw error
    }
  }
  if (!follows) return nameStatSync(path, syscall, api, confined, statAt)
  // An empty file may be a link another realm made: it is followed once the table names it.
  const found = throughNewLinksSync(path, syscall, api, confined, statAt, isEmptyFile)
  const { value: stat } = found
  confined = found.confined
  markRoot(confined)
  const socket = isSocketEntrySync(confined, stat)
  if (!socket) rememberStat(confined, stat)
  return { stat, identity: confined, socket }
}

/** core.ts's nameStat, blocking. */
function nameStatSync (path: PathLike, syscall: string, api: string, confined: string, statAt: (at: string) => FileStat): Found {
  for (let round = 0; ; round += 1) {
    const { value: stat } = throughNewLinksSync(path, syscall, api, confined, statAt, undefined, false)
    const key = keyOf(confined)
    markRoot(confined)
    const linkTarget = linkTargetOfSync(key, stat)
    const socket = isSocketEntrySync(confined, stat)
    const group = entryAt(key)?.hard
    if (group === undefined) return { stat, identity: confined, linkTarget, socket }
    const identity = dataKeyOf(group)
    if (linkTarget !== undefined) return { stat, identity, linkTarget, socket }
    try {
      return { stat: statAt(identity), identity, socket }
    } catch (error) {
      // The bytes went back under the last name since the store was asked.
      if ((error as { code?: string }).code !== 'ENOENT' || round === ROUNDS) throw error
    }
  }
}

export function doStatSync (path: PathLike): NodeStats {
  const { stat, identity, socket } = findStatSync(path, 'stat', 'fs.statSync', true)
  return toNodeStats(stat, identity, undefined, socket)
}

/** doStat's `lstat`, blocking: the last component is not followed, so a link answers as one. */
export function doLstatSync (path: PathLike): NodeStats {
  const { stat, identity, linkTarget, socket } = findStatSync(path, 'lstat', 'fs.lstatSync', false)
  return toNodeStats(stat, identity, linkTarget, socket)
}

/** doUtimes, blocking: the same checks and the same table of times (times.ts). */
export function doUtimesSync (path: PathLike, atime: number, mtime: number, syscall: 'utime' | 'lutime'): void {
  const api = syscall === 'utime' ? 'fs.utimesSync' : 'fs.lutimesSync'
  const found = findStatSync(path, syscall, api, syscall === 'utime')
  const { identity } = found
  let { stat } = found
  checkTimes(atime, mtime, syscall, pathText(path))
  const read = (): FileStat => guardedSync(() => syncFs(api).stat(identity), { syscall, path })
  let written: FileStat | undefined
  if (found.linkTarget === undefined && onDisk(identity) && diskUtimesSync(identity, diskTimes(atime, mtime), { syscall, path }, api)) written = read()
  else if (stat.isDirectory && touches(identity, mtime) && touchSync(syncFs(api), identity)) stat = read()
  keepTimes(identity, stat, atime, mtime, syscall, pathText(path), written)
  flushRecordsSync(api)
}

export function doWriteFileSync (path: PathLike, data: unknown, options: WriteFileOptions | string | null | undefined): void {
  const bytes = encode(data, encodingOf(options))
  const flag = typeof options === 'object' && options !== null ? options.flag : undefined
  const mode = typeof options === 'object' && options !== null ? options.mode : undefined
  if (flag && flag !== 'w') { writeThroughHandleSync(path, bytes, flag, mode); return }
  if (isPicked(path)) {
    const target = syncTarget(path, 'open', 'fs.writeFileSync')
    guardedSync(() => { target.fs.writeFile(target.at, bytes) }, { syscall: 'open', path })
    return
  }
  const confined = confineSync(path, 'open', 'fs.writeFileSync')
  if (isRootPath(confined)) rootIsDirectoryError('open')
  const kept = creationMode(mode, false)
  const made = kept !== undefined && tryStatSync(confined) === false
  const existed = kept === undefined ? !watchersExist() || tryStatSync(confined) !== false : !made
  assertParentFolderSync(syncFs('fs.writeFileSync'), confined, path)
  const call = { syscall: 'open', path }
  writeByPathSync('fs.writeFileSync', path, confined, bytes, call, (at) => { guardedSync(() => { syncFs('fs.writeFileSync').writeFile(at, bytes) }, call) })
  if (bytes.length > PAGE_CAP) noteLarge()
  if (made) { keepNewMode(confined, kept, madeAsSync(confined, kept, false)); flushRecordsSync('fs.writeFileSync') }
  announceWrite(confined, existed, nameUsed(path, confined))
}

/** The host's whole-file write makes the folders above a file, where Node fails `ENOENT`: a nested path's folder is asked for first. */
export function assertParentFolderSync (fs: SyncOrivonFs, confined: string, path: PathLike): void {
  const folder = dirname(confined)
  if (folder === '.' || folder === '/' || isRootPath(folder)) return
  const stat = guardedSync(() => fs.stat(folder), { syscall: 'open', path })
  if (!stat.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'open', pathText(path))
}

export function doAppendFileSync (path: PathLike, data: unknown, options: WriteFileOptions | string | null | undefined): void {
  const flag = typeof options === 'object' && options !== null ? options.flag : undefined
  const mode = typeof options === 'object' && options !== null ? options.mode : undefined
  writeThroughHandleSync(path, encode(data, encodingOf(options)), flag || 'a', mode)
}

/** core.ts's writeThroughHandle, blocking: one open plus one cursor-relative write, over fs/handle.ts's SyncNodeFileHandle. */
/** The stat of what was just made, asked only where the mode to keep reads the same without a record. */
function madeAsSync (confined: string, mode: number, directory: boolean): FileStat | undefined {
  if (mode !== usualMode(directory)) return undefined
  try {
    return guardedSync(() => syncFs('fs.writeFileSync').stat(confined), { syscall: 'stat' })
  } catch {
    return undefined
  }
}

function writeThroughHandleSync (path: PathLike, bytes: Uint8Array, flags: string | number, mode?: unknown): void {
  const handle = openHandleSync(path, flags, mode)
  try {
    let offset = 0
    do { offset += progress(handle.write(bytes, offset).bytesWritten, bytes.length - offset) } while (offset < bytes.length)
  } catch (error) {
    try { handle.close() } catch { /* the original error is the one that matters */ }
    throw error
  }
  const { path: at, flags: opened } = SyncNodeFileHandle.fileOf(handle)
  handle.close()
  if (opened.startsWith('a')) didPlainly(keyOf(at), 'appended')
}

/** core.ts's firstFolderMade, blocking: the folder `mkdir` with `recursive` makes first, or `undefined` when the path exists. */
function firstFolderMadeSync (text: string, exists: (spelling: string) => boolean): string | undefined {
  let missing: string | undefined
  for (let spelling: string | undefined = text; spelling !== undefined; spelling = cutAtSeparator(spelling)) {
    if (spelling === '' || exists(spelling)) break
    missing = spelling
  }
  return missing
}

/** core.ts's folderOrFileExists over the synchronous twin. */
function folderOrFileExistsSync (spelling: string): boolean {
  if (ancestorOf(spelling) !== undefined) return true
  try {
    if (isPicked(spelling)) {
      const target = syncTarget(spelling, 'mkdir', 'fs.mkdirSync')
      guardedSync(() => { target.fs.stat(target.at) }, { syscall: 'mkdir', path: spelling })
      return true
    }
    const confined = confineSync(spelling, 'mkdir', 'fs.mkdirSync')
    if (isRootPath(confined)) return true
    guardedSync(() => { syncFs('fs.mkdirSync').stat(confined) }, { syscall: 'mkdir', path: spelling })
    return true
  } catch (error) {
    return (error as { code?: string }).code !== 'ENOENT'
  }
}

/** core.ts's doMkdir, blocking: the same answer, the first folder made when `recursive` made any. */
export function doMkdirSync (path: PathLike, opts: MkdirOptions | undefined, call: FsCall = { syscall: 'mkdir', path }): string | undefined {
  if (systemMkdir(path, opts)) return undefined
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) { assertAncestorMkdirAllowed(ancestor, opts); return undefined }
  if (isPicked(path)) {
    const target = syncTarget(path, 'mkdir', 'fs.mkdirSync')
    const recursive = opts?.recursive === true
    const first = recursive ? firstFolderMadeSync(pathText(path), folderOrFileExistsSync) : undefined
    guardedSync(() => { target.fs.mkdir(target.at, recursive ? { recursive: true } : undefined) }, call)
    return first
  }
  const recursive = opts?.recursive === true
  const confined = confineSync(path, 'mkdir', 'fs.mkdirSync')
  if (isRootPath(confined)) { assertRootMkdirAllowed(opts); return undefined }
  if (!recursive && isKeptLinkSync(path, 'mkdir', 'fs.mkdirSync')) throw fsError('EEXIST', 'file already exists', call.syscall, pathText(path))
  const first = recursive ? firstFolderMadeSync(pathText(path), folderOrFileExistsSync) : undefined
  guardedSync(() => { syncFs('fs.mkdirSync').mkdir(confined, recursive ? { recursive: true } : undefined) }, call)
  if (!recursive || first !== undefined) {
    const kept = creationMode(opts?.mode, true)
    if (kept !== undefined) {
      const top = recursive ? confineSync(first as string, 'mkdir', 'fs.mkdirSync') : confined
      const disk = madeAsSync(confined, kept, true)
      for (let folder = confined; ; folder = dirname(folder)) {
        keepNewMode(folder, kept, disk, true)
        if (folder === top || folder === dirname(folder) || folder === '.') break
      }
      flushRecordsSync('fs.mkdirSync')
    }
    announce(confined, 'rename')
  }
  return first
}

/** core.ts's listWhole, blocking. */
function listWholeSync<T> (list: () => T): T {
  for (let round = 0; ; round += 1) {
    const before = tableVersion()
    const names = list()
    if (!isShared() || round === ROUNDS) return names
    refreshSync()
    if (tableVersion() === before) return names
  }
}

/** core.ts's doReaddir, blocking: `syscall` and `api` name the call that asked (`readdirSync`, `opendirSync`) in its errors and in the refusal where there is no synchronous channel. */
export function doReaddirSync (path: PathLike, options: ReaddirOptions & { withFileTypes: true }, syscall?: string, api?: string): readonly NodeDirent[]
export function doReaddirSync (path: PathLike, options: ReaddirOptions | string | null | undefined, syscall?: string, api?: string): ReadonlyArray<string | Uint8Array | NodeDirent>
export function doReaddirSync (path: PathLike, options: ReaddirOptions | string | null | undefined, syscall = 'scandir', api = 'fs.readdirSync'): ReadonlyArray<string | Uint8Array | NodeDirent> {
  const installed = systemListing(path, options, syscall)
  if (installed !== undefined) return installed
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) {
    const entry = ancestor.child
    if (typeof options === 'object' && options?.withFileTypes === true) {
      return [direntOf(entry, typeof path === 'string' ? path : ancestor.path, ancestorStat())]
    }
    return encodingOf(options) === 'buffer' ? [Buffer.from(entry)] : [entry]
  }
  if (isPicked(path)) return readPickedFolderSync(syncTarget(path, syscall, api), path, options, syscall)
  let confined = confineSync(path, syscall, api)
  const fs = syncFs(api)
  const onDisk = isRootPath(confined) ? listRootDiskSync(syscall, api) : undefined
  const root = isRootPath(confined) && onDisk === undefined ? listRootSync(syscall, api) : undefined
  let names: readonly string[]
  let kinds = onDisk?.kinds
  if (root !== undefined) names = [...root.keys()]
  else if (onDisk !== undefined) names = onDisk.names
  else {
    const listed = throughNewLinksSync(path, syscall, api, confined, (at) => listWholeSync(() => listKindsSync(at, { syscall, path }, api)))
    confined = listed.confined
    ;({ names, kinds } = listed.value)
    markRoot(confined)
  }
  if (typeof options === 'object' && options?.withFileTypes === true) {
    const parentPath = typeof path === 'string' ? path : confined
    // An empty file may be a link another realm made: the store is asked once for the listing, not once a name.
    if (kinds !== undefined && names.some((name) => kinds?.get(name)?.isFile === true)) {
      try { refreshSync() } catch (error) { if (isShared()) throw error }
    }
    return names.map((name) => {
      const at = join(confined, name)
      const listedAs = listedStatSync(kinds?.get(name), at)
      if (listedAs !== undefined) {
        rememberStat(at, listedAs)
        return direntNamed(direntOf(name, parentPath, listedAs), nameIn(name, encodingOf(options)), parentPath)
      }
      const rootStatOfName = root?.get(name)
      const kind = rootStatOfName === undefined ? kindOf(at) : undefined
      // What a stat of this listing or an earlier call has already answered is taken; any other entry is asked when it is looked at.
      const entry = rootStatOfName !== undefined
        ? direntOf(name, parentPath, rootStatOfName, linkTargetOfSync(keyOf(at), rootStatOfName, true) !== undefined, isSocketEntrySync(at, rootStatOfName))
        : kind !== undefined
          ? direntOf(name, parentPath, { size: 0, isFile: kind === 'file', isDirectory: kind === 'dir', mtimeMs: 0 })
          : lazyDirent(name, parentPath, () => {
            const stat = entryStatSync(() => fs.stat(at), { syscall: 'lstat', path: join(parentPath, name) })
            const link = stat !== undefined && linkTargetOfSync(keyOf(at), stat, true) !== undefined
            const socket = stat !== undefined && isSocketEntrySync(at, stat)
            if (!link && !socket) rememberStat(at, stat)
            return { stat, link, socket }
          })
      return direntNamed(entry, nameIn(name, encodingOf(options)), parentPath)
    })
  }
  return names.map((name) => nameIn(name, encodingOf(options)))
}

/** core.ts's listedStat, blocking. */
function listedStatSync (entry: DirectoryEntry | undefined, at: string): FileStat | undefined {
  if (entry === undefined || (!entry.isFile && !entry.isDirectory)) return undefined
  if (entry.isFile) {
    const key = keyOf(at)
    if (linkAt(key) !== undefined || recordOf(key)?.socket === true) return undefined
  }
  return { size: 0, isFile: entry.isFile, isDirectory: entry.isDirectory, mtimeMs: 0 }
}

/** doReaddirSync over what is held of a pick. */
function readPickedFolderSync (target: SyncTarget, path: PathLike, options: ReaddirOptions | string | null | undefined, syscall: string): ReadonlyArray<string | Uint8Array | NodeDirent> {
  const { at, fs } = target
  const names = guardedSync(() => fs.readdir(at), { syscall, path })
  if (typeof options === 'object' && options?.withFileTypes === true) {
    const parentPath = typeof path === 'string' ? path : at
    return names.map((name) => direntOf(name, parentPath, entryStatSync(() => fs.stat(join(at, name)), { syscall: 'lstat', path: join(parentPath, name) })))
  }
  return encodingOf(options) === 'buffer' ? names.map((name) => Buffer.from(name)) : names
}

export function doRmSync (path: PathLike, opts: unknown): void {
  const options = removalOptions(opts, true)
  if (isPicked(path)) {
    const target = syncTarget(path, 'rm', 'fs.rmSync', false)
    try {
      if (!options.recursive && guardedSync(() => target.fs.stat(target.at), { syscall: 'lstat', path }).isDirectory) throw pathIsDirectoryError(path)
      guardedSync(() => { target.fs.rm(target.at, { recursive: options.recursive }) }, { syscall: 'lstat', path })
    } catch (error) {
      if (!options.force || (error as { code?: string }).code !== 'ENOENT') throw error
    }
    return
  }
  const confined = confineSync(path, 'rm', 'fs.rmSync', false)
  if (isRootPath(confined)) rootNotRemovableError('rm')
  const brokerOpts = { recursive: options.recursive }
  try {
    if (!options.recursive && guardedSync(() => syncFs('fs.rmSync').stat(confined), { syscall: 'lstat', path }).isDirectory) throw pathIsDirectoryError(path)
    // Node's rm reports a missing path from the lstat it makes first.
    const call = { syscall: 'lstat', path }
    const plainly = (): void => { guardedSync(() => { syncFs('fs.rmSync').rm(confined, brokerOpts) }, call) }
    if (options.recursive) removeTreeSync('fs.rmSync', confined, call, plainly)
    else removeOneSync('fs.rmSync', confined, call, plainly)
  } catch (error) {
    if (options.force && (error as { code?: string }).code === 'ENOENT') return
    throw error
  }
  dropRecordsUnderSync(confined)
  announce(confined, 'rename', true)
}

/** A removal took `confined` and what was inside it: the times and modes kept there go too. */
function dropRecordsUnderSync (confined: string): void {
  followRemoval(confined)
  dropTimesUnder(confined)
  try { flushRecordsSync('fs.rmSync') } catch { /* kept for the next write */ }
}

/**
 * doRmdir's synchronous twin (core.ts's own doc comment has the detail):
 * `ENOENT` missing, `ENOTDIR` a file, `ENOTEMPTY` a non-empty directory. An
 * empty folder goes in one step (`rmdir`); a browser without it is asked for
 * `rm` with `recursive`, after the looks above.
 * `{ recursive: true }` skips every check and removes the whole tree.
 */
export function doRmdirSync (path: PathLike, opts: unknown): void {
  const options = removalOptions(opts, false)
  if (options.recursive) warnRecursiveRmdir()
  if (isPicked(path)) {
    const target = syncTarget(path, 'rmdir', 'fs.rmdirSync', false)
    const call = { syscall: 'rmdir', path }
    if (!guardedSync(() => target.fs.stat(target.at), call).isDirectory) throw fsError('ENOTDIR', 'not a directory', 'rmdir', pathText(path))
    if (options.recursive) guardedSync(() => { target.fs.rm(target.at, { recursive: true }) }, call)
    else {
      if (guardedSync(() => target.fs.readdir(target.at), call).length > 0) throw fsError('ENOTEMPTY', 'directory not empty', 'rmdir', pathText(path))
      guardedSync(() => { target.fs.rmdir!(target.at) }, call)
    }
    return
  }
  const confined = confineSync(path, 'rmdir', 'fs.rmdirSync', false)
  if (isRootPath(confined)) rootNotRemovableError('rmdir')
  const fs = syncFs('fs.rmdirSync')
  const call = { syscall: 'rmdir', path }
  if (options.recursive) {
    const found = guardedSync(() => fs.stat(confined), { syscall: 'lstat', path })
    if (!found.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'rmdir', pathText(path))
    removeTreeSync('fs.rmdirSync', confined, call, () => { guardedSync(() => { fs.rm(confined, { recursive: true }) }, call) })
    dropRecordsUnderSync(confined)
    announce(confined, 'rename', true)
    return
  }
  try {
    removeEmptyFolderSync(confined, path, call)
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOTEMPTY' || !clearProbesSync(fs, confined)) throw error
    removeEmptyFolderSync(confined, path, call)
  }
}

/** `rmdirSync` of one of the app's own folders, without `recursive`. */
function removeEmptyFolderSync (confined: string, path: PathLike, call: FsCall): void {
  const fs = syncFs('fs.rmdirSync')
  if (!isShared() && !touchesLinks(keyOf(confined))) {
    const none = new Error('no rmdir')
    try {
      removeTreeSync('fs.rmdirSync', confined, call, () => { if (!diskRmdirSync(confined, call, 'fs.rmdirSync')) throw none })
      dropRecordsUnderSync(confined)
      announce(confined, 'rename', true)
      return
    } catch (error) {
      if (error !== none) throw error
    }
  }
  const stat = guardedSync(() => fs.stat(confined), call)
  if (!stat.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'rmdir', pathText(path))
  const entries = guardedSync(() => fs.readdir(confined), call)
  if (entries.length > 0) throw fsError('ENOTEMPTY', 'directory not empty', 'rmdir', pathText(path))
  removeTreeSync('fs.rmdirSync', confined, call, () => {
    if (!diskRmdirSync(confined, call, 'fs.rmdirSync')) guardedSync(() => { fs.rm(confined, { recursive: true }) }, call)
  }, true)
  dropRecordsUnderSync(confined)
  announce(confined, 'rename', true)
}

/** doRealpath's synchronous twin (core.ts's own doc comment has the detail): confirms the confined path, its links already followed, exists (over the twin's `stat`), then returns its normalised absolute path under the virtual root. */
export function doRealpathSync (path: PathLike): string {
  const installed = systemRealpath(path)
  if (installed !== undefined) return installed
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) return ancestor.path
  if (isPicked(path)) {
    const target = syncTarget(path, 'lstat', 'fs.realpathSync')
    guardedSync(() => { target.fs.stat(target.at) }, { syscall: 'lstat', path })
    return target.at
  }
  const confined = confineSync(path, 'lstat', 'fs.realpathSync', 'names')
  if (isRootPath(confined)) return VIRTUAL_ROOT
  const found = throughNewLinksSync(path, 'lstat', 'fs.realpathSync', confined, (at) => guardedSync(() => syncFs('fs.realpathSync').stat(at), { syscall: 'lstat', path }), undefined, 'names')
  return join(VIRTUAL_ROOT, found.confined)
}

export function doRenameSync (from: PathLike, to: PathLike): void {
  if (isPicked(from) || isPicked(to)) {
    const source = isPicked(from) ? syncTarget(from, 'rename', 'fs.renameSync') : undefined
    const dest = isPicked(to) ? syncTarget(to, 'rename', 'fs.renameSync') : undefined
    guardedSync(() => { (source ?? dest)!.fs.rename(source?.at ?? pathText(from), dest?.at ?? pathText(to)) }, { syscall: 'rename', path: from, dest: to })
    return
  }
  toConfinedPath(from, 'rename')
  toConfinedPath(to, 'rename')
  const source = confineSync(from, 'rename', 'fs.renameSync', false)
  const target = confineSync(to, 'rename', 'fs.renameSync', false)
  if (isRootPath(source) || isRootPath(target)) rootNotRemovableError('rename')
  const call = { syscall: 'rename', path: from, dest: to }
  if (onWindows()) {
    const statNow = (path: string): FileStat | undefined => {
      try { return guardedSync(() => syncFs('fs.renameSync').stat(path)) } catch { return undefined }
    }
    assertNoFolderOverFile(statNow(source), statNow(target), from, to)
  }
  const plainly = (): void => {
    const fs = syncFs('fs.renameSync')
    if (!onWindows()) { guardedSync(() => { fs.rename(source, target) }, call); return }
    // What is refused is looked at as the browser says it, and put in Node's words at the end.
    try {
      renameWithOpenFilesSync(source, target, {
        rename: (from, to) => { retriedSync(() => { fs.rename(from, to) }) },
        rm: (path) => { retriedSync(() => { fs.rm(path) }) },
        stat: (path) => {
          try { return retriedSync(() => fs.stat(path)) } catch (error) {
            if ((error as { code?: unknown }).code === 'notFound') return undefined
            throw error
          }
        },
        pause: (ms) => { if (!sleepSync(ms)) spin(ms) }
      })
    } catch (error) {
      throw toFsError(error, call)
    }
  }
  if (!renameOneSync('fs.renameSync', source, target, call, plainly)) return
  followRename(source, target)
  moveTimes(source, target)
  try { flushRecordsSync('fs.renameSync') } catch { /* kept for the next write */ }
  announce(source, 'rename', true)
  announceRenamedTo(target)
}

export function doUnlinkSync (path: PathLike): void {
  if (isPicked(path)) {
    const target = syncTarget(path, 'unlink', 'fs.unlinkSync', false)
    guardedSync(() => { target.fs.rm(target.at) }, { syscall: 'unlink', path })
    return
  }
  const confined = confineSync(path, 'unlink', 'fs.unlinkSync', false)
  if (isRootPath(confined)) rootNotRemovableError('unlink')
  const call = { syscall: 'unlink', path }
  removeOneSync('fs.unlinkSync', confined, call, () => { guardedSync(() => { syncFs('fs.unlinkSync').rm(confined) }, call) })
  followRemoval(confined)
  setRecord(keyOf(confined), null)
  try { flushRecordsSync('fs.unlinkSync') } catch { /* kept for the next write */ }
  announce(confined, 'rename', true)
}

export function doAccessSync (path: PathLike, syscall = 'access', api = 'fs.accessSync', mode?: unknown): void {
  if (systemAccess(path, syscall, mode)) return
  if (ancestorOf(pathText(path)) !== undefined) return
  if (isPicked(path)) {
    const target = syncTarget(path, syscall, api)
    guardedSync(() => { target.fs.stat(target.at) }, { syscall, path })
    return
  }
  const confined = confineSync(path, syscall, api)
  if (isRootPath(confined)) return
  const wanted = permissionsAsked(mode)
  if (wanted === 0) {
    throughNewLinksSync(path, syscall, api, confined, (at) => { if (!isRootPath(at)) guardedSync(() => syncFs(api).stat(at), { syscall, path }) })
    return
  }
  const { stat, identity } = findStatSync(path, syscall, api, true)
  loadRecordsSync()
  if (!permits(wanted, identity, stat)) throw fsError('EACCES', 'permission denied', syscall, pathText(path))
}

/** doReadlink's synchronous twin (core.ts's own doc comment has the detail). */
export function doReadlinkSync (path: PathLike, options?: ReadFileOptions | string | null): string | Buffer {
  const text = pathText(path)
  const encoding = encodingOf(options)
  assertLinkEncoding(encoding)
  const presence = pickedPresenceSync(path)
  if (presence === 'present') throw notALinkError(text)
  if (presence === 'absent') throw noSuchLinkError(text)
  if (systemAccess(path, 'readlink')) throw notALinkError(text)
  try {
    // A pick holds no links: what is there is EINVAL, what is not is ENOENT.
    if (isPicked(path)) {
      doAccessSync(path, 'readlink', 'fs.readlinkSync')
      throw notALinkError(text)
    }
    if (ancestorOf(text) !== undefined) throw notALinkError(text)
    const confined = confineSync(path, 'readlink', 'fs.readlinkSync', false)
    if (isRootPath(confined)) throw notALinkError(text)
    const { value: stat } = throughNewLinksSync(path, 'readlink', 'fs.readlinkSync', confined, (at) => {
      try {
        return guardedSync(() => syncFs('fs.readlinkSync').stat(at), { syscall: 'readlink', path })
      } catch (error) {
        forgetMissing(keyOf(at))
        throw error
      }
    }, undefined, false)
    const target = linkTargetOfSync(keyOf(confined), stat)
    if (target === undefined) throw notALinkError(text)
    return linkTargetResult(target, encoding)
  } catch (error) {
    throw asReadlinkError(error, text)
  }
}

/** doSymlink's synchronous twin (core.ts's own doc comment has the detail). */
export function doSymlinkSync (target: PathLike, path: PathLike): void {
  const to = pathText(target)
  const at = pathText(path)
  const refuse = (code: string, description: string): Error => fsError(code, description, 'symlink', to, at)
  if (to === '') throw refuse('ENOENT', 'no such file or directory')
  if (tooLong(to)) throw refuse('ENAMETOOLONG', 'name too long')
  if (resolvePickedPath(at) !== undefined) throw refuse('EPERM', 'operation not permitted')
  if (ancestorOf(at) !== undefined) throw refuse('EEXIST', 'file already exists')
  const confined = confineSync(path, 'symlink', 'fs.symlinkSync', false)
  if (isRootPath(confined)) throw refuse('EEXIST', 'file already exists')
  changeForSync('fs.symlinkSync', { syscall: 'symlink', path: target, dest: path }, ['symlinking', keyOf(confined), to])
  announce(confined, 'rename')
}

const MKDTEMP_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
/** The largest multiple of the alphabet's length a byte can reach: a byte past it is drawn again, so every character is as likely as any other. */
const MKDTEMP_LIMIT = 256 - (256 % MKDTEMP_CHARS.length)

/** How many names `mkdtemp` tries before giving up on a folder that keeps existing. */
export const MKDTEMP_ATTEMPTS = 10

const warnNonPortable = warnedOnce()

/**
 * The checks Node makes of `mkdtemp`'s arguments before it asks for a folder, thrown from the call itself in the callback and
 * synchronous forms: the options (an encoding), then the prefix's type, then a warning, printed once, for a prefix ending in `X`
 * (templates ending in `X` are not portable). `text` is the prefix as a string.
 */
export function mkdtempArguments (prefix: unknown, options: unknown): { readonly text: string, readonly encoding: string | null | undefined } {
  const given = getOptions(options, {} as { encoding?: string | null })
  if (typeof prefix !== 'string' && !(prefix instanceof Uint8Array) && !(prefix instanceof URL)) {
    throw invalidType('prefix', 'of type string or an instance of Buffer or URL', prefix)
  }
  const text = pathText(prefix)
  if (text.endsWith('X')) warnNonPortable('mkdtemp() templates ending with X are not portable. For details see: https://nodejs.org/api/fs.html')
  return { text, encoding: given.encoding }
}

/** An empty prefix is `EINVAL`, which Node words with a path of five `X`. */
export function assertMkdtempPrefix (text: string): void {
  if (text === '') throw fsError('EINVAL', 'invalid argument', 'mkdtemp', 'XXXXX')
}

/** mkdtempSync over mkdir: orivon.fs has no atomic exclusive-create, so a name collision (vanishingly unlikely at six random characters) retries with a fresh one instead of failing. */
export function doMkdtempSync (prefix: PathLike, options?: unknown): string | Buffer {
  const { text, encoding } = mkdtempArguments(prefix, options)
  assertMkdtempPrefix(text)
  const fs = syncFs('fs.mkdtempSync')
  const call = { syscall: 'mkdtemp', path: `${text}XXXXXX` }
  for (let attempt = 0; attempt < MKDTEMP_ATTEMPTS; attempt++) {
    const path = `${text}${randomSuffix()}`
    if (isPicked(path)) {
      const target = syncTarget(path, 'mkdtemp', 'fs.mkdtempSync')
      guardedSync(() => { target.fs.mkdir(target.at) }, call)
      return linkTargetResult(path, encoding)
    }
    const confined = confineSync(path, 'mkdtemp', 'fs.mkdtempSync')
    try {
      guardedSync(() => { fs.mkdir(confined) }, call)
      announce(confined, 'rename')
      // Node makes the folder 0o700, whatever the umask.
      keepNewMode(confined, 0o700)
      flushRecordsSync('fs.mkdtempSync')
      return linkTargetResult(path, encoding)
    } catch (error) {
      // guardedSync already mapped this to a Node-shaped error -- checking
      // toNodeError(error).code again here would overwrite a real errno with
      // 'internal' (core.ts's own header warns against exactly this).
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
  throw fsError('EEXIST', 'file already exists', 'mkdtemp', `${text}XXXXXX`)
}

/** The six random characters Node's `mkdtemp` adds, from its alphabet (letters and digits). */
export function randomSuffix (): string {
  let out = ''
  const bytes = new Uint8Array(16)
  while (out.length < 6) {
    globalThis.crypto.getRandomValues(bytes)
    for (const byte of bytes) {
      if (byte < MKDTEMP_LIMIT && out.length < 6) out += MKDTEMP_CHARS[byte % MKDTEMP_CHARS.length]
    }
  }
  return out
}

/**
 * existsSync's shared decision: a stat in a Worker, or the page's own
 * whole-file-read fallback (fs.ts keeps that route, over the one call
 * ADR-0016 always grants everywhere). `readFileSyncFallback` must be the
 * RAW orivon.fs.readFileSync call, not fs.ts's own Node-mapped export --
 * this maps its error exactly once, itself.
 */
export function existsSyncCore (path: PathLike, readFileSyncFallback: (confined: string) => Uint8Array): boolean {
  // What only a stat could tell of a picked folder is left to the check below.
  const presence = pickedPresenceSync(path)
  if (presence === 'present') return true
  if (presence === 'absent') return false
  const installed = systemExists(path)
  if (installed !== undefined) return installed
  let confined: string
  try {
    if (isPicked(path)) {
      try { doAccessSync(path) } catch (error) { return (error as { there?: boolean }).there === true }
      return true
    }
    if (ancestorOf(pathText(path)) !== undefined) return true
    confined = confineSync(path, 'access', 'fs.existsSync')
  } catch {
    return false
  }
  if (isRootPath(confined)) return true
  if (trySyncFs() !== undefined) {
    try {
      throughNewLinksSync(path, 'access', 'fs.existsSync', confined, (at) => isRootPath(at) || guardedSync(() => syncFs('fs.existsSync').stat(at), { syscall: 'access' }))
      return true
    } catch {
      return false
    }
  }
  try {
    readFileSyncFallback(confined)
    return true
  } catch (error) {
    return toNodeError(error).code === 'EISDIR'
  }
}
