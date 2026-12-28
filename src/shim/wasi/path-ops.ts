// What each path call does once its path is resolved, shared by the
// preview1 functions (preview1/path.ts) and the WASI 0.2 filesystem
// (../wasi-p2/filesystem.ts), so both refuse the same things the same way.
// Each is an effect generator run by drivers.ts; a refusal throws the
// PathError whose errno the call reports.

import { dirname } from 'path/posix'
import type { FileStat } from '../../contracts/handles.js'
import { change, changeSync, type Order } from '../fs/link-changes.js'
import { keyOf, sameFile } from '../fs/links.js'
import { hasStore } from '../fs/link-store.js'
import { flushRecords, flushRecordsSync } from '../fs/records.js'
import { isRootPath } from '../fs/root.js'
import { keepTimesNs } from '../fs/times.js'
import { type HostContext, fileOf, filestatOf } from './context.js'
import { type Op, fsCall, shimCall } from './effects.js'
import { Errno, errnoFor } from './errno.js'
import { type FileEntry, PathError, type ResolvedPath } from './fds.js'
import { linkOf } from './link-resolve.js'
import { Filetype, type Filestat, encodeUtf8 } from './memory.js'
import { changed, met } from './root-marks.js'

export { resolveAt } from './link-resolve.js'

export interface OpenIntent {
  readonly read: boolean
  readonly write: boolean
  readonly creat: boolean
  readonly excl: boolean
  readonly trunc: boolean
}

/** Linux's PATH_MAX, which bounds what a link may say. */
const MAX_TARGET = 4096

export type Opened = { readonly kind: 'directory' } | { readonly kind: 'file', readonly handle: FileEntry['handle'] }

/** A name that refers to a regular file but was written with a trailing slash. */
function assertTrailingSlashFits (resolved: ResolvedPath, stat: FileStat | undefined): void {
  if (resolved.trailingSlash && stat !== undefined && !stat.isDirectory) throw new PathError(Errno.NOTDIR)
}

/** A call that changes a directory's entry is refused for the descriptor's own directory, as for the root. */
function refuseOwn (resolved: ResolvedPath, errno: number): void {
  if (isRootPath(resolved.path) || resolved.isBase === true) throw new PathError(errno)
}

/**
 * The Node flags string orivon.fs.open takes. A file that exists and is not
 * truncated never gets a `w` flag (which would empty it), and one being
 * created always gets `x`, so two programs cannot both create it.
 */
export function openFlags (intent: OpenIntent, exists: boolean): string {
  if (!exists) return intent.read || !intent.write ? 'wx+' : 'wx'
  if (intent.trunc) return intent.read ? 'w+' : 'w'
  return intent.write ? 'r+' : 'r'
}

/**
 * Opens with the flags `openFlags` picks. A file that appeared between the
 * `stat` and a create without EXCL is simply opened, emptied where O_TRUNC
 * asks: the program asked for O_CREAT, not O_EXCL, so it must not see EEXIST.
 */
function * openFile (path: string, intent: OpenIntent, exists: boolean): Op<FileEntry['handle']> {
  try {
    return yield * fsCall<FileEntry['handle']>('open', path, openFlags(intent, exists))
  } catch (error) {
    const raced = !exists && !intent.excl && (error as { code?: unknown } | null)?.code === 'exists'
    if (!raced) throw error
    return yield * fsCall<FileEntry['handle']>('open', path, openFlags(intent, true))
  }
}

interface Settled { readonly resolved: ResolvedPath, readonly stat: FileStat | undefined }

/**
 * The stat of a resolved path. An empty file the path was to be followed to may be a link another realm made since this
 * one read the entries, so it is resolved once more.
 */
function * settle (ctx: HostContext, resolved: ResolvedPath): Op<Settled> {
  const stat = yield * ctx.statIfExists(resolved.path)
  if (stat === undefined || resolved.again === undefined || stat.size !== 0 || !stat.isFile) return { resolved, stat }
  if ((yield * linkOf(resolved.path, stat)) === undefined) return { resolved, stat }
  const again = yield * resolved.again()
  return { resolved: again, stat: yield * ctx.statIfExists(again.path) }
}

function * settled (ctx: HostContext, resolved: ResolvedPath): Op<{ resolved: ResolvedPath, stat: FileStat }> {
  const found = yield * settle(ctx, resolved)
  if (found.stat !== undefined) return { resolved: found.resolved, stat: found.stat }
  return { resolved: found.resolved, stat: yield * ctx.stat(found.resolved.path) }
}

export function * openPath (ctx: HostContext, given: ResolvedPath, intent: OpenIntent, wantsDirectory: boolean): Op<Opened & { readonly path: string }> {
  const { resolved, stat: existing } = yield * settle(ctx, given)
  assertTrailingSlashFits(resolved, existing)
  if (intent.creat && intent.excl && existing !== undefined) throw new PathError(Errno.EXIST)
  if (resolved.nofollow === true && existing !== undefined && (yield * linkOf(resolved.path, existing)) !== undefined) {
    throw new PathError(wantsDirectory ? Errno.NOTDIR : Errno.LOOP)
  }
  if (existing !== undefined) met(resolved.path)
  if (existing?.isDirectory === true) {
    if (intent.write) throw new PathError(Errno.ISDIR)
    return { kind: 'directory', path: resolved.path }
  }
  if (wantsDirectory) throw new PathError(existing === undefined ? Errno.NOENT : Errno.NOTDIR)
  if (existing === undefined && !intent.creat) throw new PathError(Errno.NOENT)
  if (existing === undefined && resolved.trailingSlash) throw new PathError(Errno.ISDIR)
  const handle = yield * openFile(resolved.path, intent, existing !== undefined)
  if (existing === undefined) yield * changed(resolved.path)
  return { kind: 'file', path: resolved.path, handle }
}

export function * statPath (ctx: HostContext, given: ResolvedPath): Op<FileStat> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  met(resolved.path)
  return stat
}

/** What `stat` or, for a path that is not followed, `lstat` tells a program: a link answers as one, sized as its target. */
export function * filestatPath (ctx: HostContext, given: ResolvedPath): Op<Filestat> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  met(resolved.path)
  const target = resolved.nofollow === true ? yield * linkOf(resolved.path, stat) : undefined
  const filestat = filestatOf(resolved.path, stat)
  return target === undefined ? filestat : { ...filestat, filetype: Filetype.SYMBOLIC_LINK, size: BigInt(encodeUtf8(target).length) }
}

export function * createDirectory (resolved: ResolvedPath): Op<void> {
  refuseOwn(resolved, Errno.EXIST)
  yield * fsCall('mkdir', resolved.path)
  yield * changed(resolved.path)
}

/** The broker removes a directory only recursively, so it is moved aside first: nothing can then be added to it by its name. */
export function * removeDirectory (ctx: HostContext, resolved: ResolvedPath): Op<void> {
  refuseOwn(resolved, Errno.INVAL)
  const stat = yield * ctx.stat(resolved.path)
  if (!stat.isDirectory) throw new PathError(Errno.NOTDIR)
  yield * assertEmpty(resolved.path)
  const aside = `${resolved.path}.rmdir-${crypto.randomUUID()}`
  let moved = true
  try {
    yield * fsCall('rename', resolved.path, aside)
  } catch (error) {
    // Where the platform will not move it (a watched folder on Windows), it is removed where it stands.
    if (errnoFor(error) === Errno.NOENT) throw error
    moved = false
  }
  const at = moved ? aside : resolved.path
  if (moved) {
    try {
      yield * assertEmpty(at)
    } catch (error) {
      yield * fsCall('rename', at, resolved.path)
      throw error
    }
  }
  yield * fsCall('rm', at, { recursive: true })
  yield * changed(resolved.path, true)
}

function * assertEmpty (path: string): Op<void> {
  const entries = yield * fsCall<readonly string[]>('readdir', path)
  if (entries.length > 0) throw new PathError(Errno.NOTEMPTY)
}

export function * unlinkFile (ctx: HostContext, resolved: ResolvedPath): Op<void> {
  refuseOwn(resolved, Errno.ISDIR)
  const stat = yield * ctx.stat(resolved.path)
  if (stat.isDirectory) throw new PathError(Errno.ISDIR)
  assertTrailingSlashFits(resolved, stat)
  yield * fsCall('rm', resolved.path)
  yield * changed(resolved.path, true)
}

export function * renamePath (ctx: HostContext, from: ResolvedPath, to: ResolvedPath): Op<void> {
  refuseOwn(from, Errno.ACCES)
  refuseOwn(to, Errno.ACCES)
  const source = yield * ctx.stat(from.path)
  assertTrailingSlashFits(from, source)
  if (to.trailingSlash && !source.isDirectory) throw new PathError(Errno.NOTDIR)
  // Windows would put the folder in the file's place and lose the file.
  if (source.isDirectory && (yield * ctx.statIfExists(to.path))?.isDirectory === false) throw new PathError(Errno.NOTDIR)
  yield * fsCall('rename', from.path, to.path)
  // Two names of one file: both stay, as rename(2) leaves them.
  if (sameFile(keyOf(from.path), keyOf(to.path))) return
  yield * changed(from.path, true)
  yield * changed(to.path)
}

/** The target of the link at a resolved, not followed path; a name that exists and is not one is POSIX's EINVAL. */
export function * readlink (ctx: HostContext, resolved: ResolvedPath): Op<string> {
  const stat = yield * ctx.stat(resolved.path)
  const target = yield * linkOf(resolved.path, stat)
  if (target === undefined) throw new PathError(Errno.INVAL)
  return target
}

/** The parent of a name about to be made has to be a directory that exists. */
function * assertParent (ctx: HostContext, path: string): Op<void> {
  const parent = dirname(path)
  if (isRootPath(parent)) return
  if (!(yield * ctx.stat(parent)).isDirectory) throw new PathError(Errno.NOTDIR)
}

/** The errno of each refusal of the link store. */
const REFUSED = { ENOENT: Errno.NOENT, EEXIST: Errno.EXIST, ENOTDIR: Errno.NOTDIR, EPERM: Errno.PERM } as const

/** Has the site's link store make a second name or a link at `made`, one change at a time across the site's realms. */
function * linked (order: Order, made: string): Op<void> {
  const { errno } = yield * shimCall(async () => await change(order), () => changeSync('wasi', order))
  if (errno !== undefined) throw new PathError(REFUSED[errno])
  yield * changed(made)
}

/** `symlink(target, at)`, kept as fs.symlink keeps one, `target` as written. */
export function * createSymlink (ctx: HostContext, at: ResolvedPath, target: string): Op<void> {
  if (target === '') throw new PathError(Errno.NOENT)
  refuseOwn(at, Errno.EXIST)
  if ((yield * ctx.statIfExists(at.path)) !== undefined) throw new PathError(Errno.EXIST)
  if (at.trailingSlash) throw new PathError(Errno.NOENT)
  if (encodeUtf8(target).length > MAX_TARGET) throw new PathError(Errno.NAMETOOLONG)
  yield * assertParent(ctx, at.path)
  if (!hasStore()) throw new PathError(Errno.NOTSUP)
  yield * linked(['symlinking', keyOf(at.path), target], at.path)
}

/** `link(from, to)`, and the one place that makes a second name for a file: the name is one `fs.link` would make. A link that is not followed gets a second name itself. */
export function * createHardLink (ctx: HostContext, from: ResolvedPath, to: ResolvedPath): Op<void> {
  yield * statPath(ctx, from)
  refuseOwn(to, Errno.EXIST)
  if ((yield * ctx.statIfExists(to.path)) !== undefined) throw new PathError(Errno.EXIST)
  if (to.trailingSlash) throw new PathError(Errno.NOENT)
  yield * assertParent(ctx, to.path)
  if (isRootPath(from.path) || !hasStore()) throw new PathError(Errno.PERM)
  yield * linked(['linking', keyOf((yield * settled(ctx, from)).resolved.path), keyOf(to.path)], to.path)
}

/** Sets the times of what `resolved` names; an undefined time is left as it is (fs/times.ts keeps them). */
export function * setPathTimes (ctx: HostContext, given: ResolvedPath, atimeNs: bigint | undefined, mtimeNs: bigint | undefined): Op<void> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  yield * keepPathTimes(resolved.path, stat, atimeNs, mtimeNs)
}

/** Keeps the times of the file at `path`, whose stat is `stat`, on the disk before the program goes on: every program of the site reads them. */
export function * keepPathTimes (path: string, stat: FileStat, atimeNs: bigint | undefined, mtimeNs: bigint | undefined): Op<void> {
  keepTimesNs(fileOf(path), stat, atimeNs, mtimeNs)
  if (hasStore()) yield * shimCall(flushRecords, () => { flushRecordsSync('wasi') })
}
