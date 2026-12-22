// What each path call does once its path is resolved, shared by the
// preview1 functions (preview1/path.ts) and the WASI 0.2 filesystem
// (../wasi-p2/filesystem.ts), so both refuse the same things the same way.
// Each is an effect generator run by drivers.ts; a refusal throws the
// PathError whose errno the call reports.

import { dirname } from 'path/posix'
import type { FileStat } from '../../contracts/handles.js'
import { dropLink, dropLinksUnder, keyOf, linkAt, makeLink, makeLinkSync, moveLinks, touchesLinks } from '../fs/links.js'
import { isRootPath } from '../fs/root.js'
import { dropTimesUnder, keepTimesNs, moveTimes } from '../fs/times.js'
import { type HostContext, filestatOf, orivonCode } from './context.js'
import { type Op, fsCall, handleCall, shimCall } from './effects.js'
import { Errno } from './errno.js'
import { type FileEntry, PathError, type ResolvedPath } from './fds.js'
import { flushLinks, hasLinkStore, linkOf } from './link-resolve.js'
import { Filetype, type Filestat, encodeUtf8 } from './memory.js'
import { markRoot, rootName, unmarkRoot } from './root-marks.js'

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

/** The broker does not list the site's root, so what is made or found there is remembered (root-marks.ts). */
function meet (ctx: HostContext, path: string): void {
  const name = rootName(path)
  if (name !== undefined) ctx.metAtRoot.add(name)
}

function * markName (path: string): Op<void> {
  const name = rootName(path)
  if (name !== undefined) yield * markRoot(name)
}

function * unmarkName (path: string): Op<void> {
  const name = rootName(path)
  if (name !== undefined) yield * unmarkRoot(name)
}

function refuseRoot (resolved: ResolvedPath, errno: number): void {
  if (isRootPath(resolved.path)) throw new PathError(errno)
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
 * `stat` and a create without EXCL is simply opened: the program asked for
 * O_CREAT, not O_EXCL, so it must not see EEXIST.
 */
function * openFile (path: string, intent: OpenIntent, exists: boolean): Op<FileEntry['handle']> {
  try {
    return yield * fsCall<FileEntry['handle']>('open', path, openFlags(intent, exists))
  } catch (error) {
    const raced = !exists && !intent.excl && (error as { code?: unknown } | null)?.code === 'exists'
    if (!raced) throw error
    return yield * fsCall<FileEntry['handle']>('open', path, openFlags({ ...intent, trunc: false }, true))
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
  if (existing !== undefined) meet(ctx, resolved.path)
  if (existing?.isDirectory === true) {
    if (intent.write) throw new PathError(Errno.ISDIR)
    return { kind: 'directory', path: resolved.path }
  }
  if (wantsDirectory) throw new PathError(existing === undefined ? Errno.NOENT : Errno.NOTDIR)
  if (existing === undefined && !intent.creat) throw new PathError(Errno.NOENT)
  if (existing === undefined && resolved.trailingSlash) throw new PathError(Errno.ISDIR)
  const handle = yield * openFile(resolved.path, intent, existing !== undefined)
  if (existing === undefined) yield * markName(resolved.path)
  return { kind: 'file', path: resolved.path, handle }
}

export function * statPath (ctx: HostContext, given: ResolvedPath): Op<FileStat> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  meet(ctx, resolved.path)
  return stat
}

/** What `stat` or, for a path that is not followed, `lstat` tells a program: a link answers as one, sized as its target. */
export function * filestatPath (ctx: HostContext, given: ResolvedPath): Op<Filestat> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  meet(ctx, resolved.path)
  const target = resolved.nofollow === true ? yield * linkOf(resolved.path, stat) : undefined
  const filestat = filestatOf(resolved.path, stat)
  return target === undefined ? filestat : { ...filestat, filetype: Filetype.SYMBOLIC_LINK, size: BigInt(encodeUtf8(target).length) }
}

export function * createDirectory (resolved: ResolvedPath): Op<void> {
  refuseRoot(resolved, Errno.EXIST)
  yield * fsCall('mkdir', resolved.path)
  yield * markName(resolved.path)
}

/** The broker removes a directory only recursively, so it is moved aside first: nothing can then be added to it by its name. */
export function * removeDirectory (ctx: HostContext, resolved: ResolvedPath): Op<void> {
  refuseRoot(resolved, Errno.INVAL)
  const stat = yield * ctx.stat(resolved.path)
  if (!stat.isDirectory) throw new PathError(Errno.NOTDIR)
  yield * assertEmpty(resolved.path)
  const aside = `${resolved.path}.rmdir-${crypto.randomUUID()}`
  let moved = true
  try {
    yield * fsCall('rename', resolved.path, aside)
  } catch (error) {
    // Where the platform will not move it (a watched folder on Windows), it is removed where it stands.
    if (orivonCode(error) === 'notFound') throw error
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
  yield * forgetUnder(resolved.path)
  yield * unmarkName(resolved.path)
}

function * assertEmpty (path: string): Op<void> {
  const entries = yield * fsCall<readonly string[]>('readdir', path)
  if (entries.length > 0) throw new PathError(Errno.NOTEMPTY)
}

/** A removal takes the times and the links kept for `path` and what was inside it. */
function * forgetUnder (path: string): Op<void> {
  dropTimesUnder(path)
  if (!hasLinkStore() || !touchesLinks(keyOf(path))) return
  dropLinksUnder(keyOf(path))
  yield * flushLinks('wasi path_remove_directory')
}

export function * unlinkFile (ctx: HostContext, resolved: ResolvedPath): Op<void> {
  refuseRoot(resolved, Errno.ISDIR)
  const stat = yield * ctx.stat(resolved.path)
  if (stat.isDirectory) throw new PathError(Errno.ISDIR)
  assertTrailingSlashFits(resolved, stat)
  yield * fsCall('rm', resolved.path)
  yield * unmarkName(resolved.path)
  dropTimesUnder(resolved.path)
  if (hasLinkStore() && linkAt(keyOf(resolved.path)) !== undefined) {
    dropLink(keyOf(resolved.path))
    yield * flushLinks('wasi path_unlink_file')
  }
}

export function * renamePath (ctx: HostContext, from: ResolvedPath, to: ResolvedPath): Op<void> {
  refuseRoot(from, Errno.ACCES)
  refuseRoot(to, Errno.ACCES)
  const source = yield * ctx.stat(from.path)
  assertTrailingSlashFits(from, source)
  if (to.trailingSlash && !source.isDirectory) throw new PathError(Errno.NOTDIR)
  // Windows would put the folder in the file's place and lose the file.
  if (source.isDirectory && (yield * ctx.statIfExists(to.path))?.isDirectory === false) throw new PathError(Errno.NOTDIR)
  yield * fsCall('rename', from.path, to.path)
  yield * unmarkName(from.path)
  yield * markName(to.path)
  moveTimes(from.path, to.path)
  const [oldKey, newKey] = [keyOf(from.path), keyOf(to.path)]
  if (hasLinkStore() && (touchesLinks(oldKey) || touchesLinks(newKey))) {
    moveLinks(oldKey, newKey)
    yield * flushLinks('wasi path_rename')
  }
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

/** `symlink(target, at)`: the link's entry is made first, then the empty file at `at`, as fs.symlink does. `target` is kept as written. */
export function * createSymlink (ctx: HostContext, at: ResolvedPath, target: string): Op<void> {
  if (target === '') throw new PathError(Errno.NOENT)
  refuseRoot(at, Errno.EXIST)
  if ((yield * ctx.statIfExists(at.path)) !== undefined) throw new PathError(Errno.EXIST)
  if (at.trailingSlash) throw new PathError(Errno.NOENT)
  if (encodeUtf8(target).length > MAX_TARGET) throw new PathError(Errno.NAMETOOLONG)
  yield * assertParent(ctx, at.path)
  if (!hasLinkStore()) throw new PathError(Errno.NOTSUP)
  const key = keyOf(at.path)
  const made = yield * shimCall(async () => await makeLink(key, target), () => makeLinkSync('wasi path_symlink', key, target))
  if (!made) throw new PathError(Errno.EXIST)
  try {
    const handle = yield * fsCall<FileEntry['handle']>('open', at.path, 'wx')
    yield * handleCall(handle, 'close')
    yield * markName(at.path)
  } catch (error) {
    dropLink(key)
    yield * flushLinks('wasi path_symlink')
    throw error
  }
}

/**
 * `link(from, to)`, and the one place that makes a second name for a file. The failures that come first are checked
 * here; orivon.fs has no hard links, so what is left refuses as fs.link does, and as a volume without them does: EPERM.
 */
export function * createHardLink (ctx: HostContext, from: ResolvedPath, to: ResolvedPath): Op<void> {
  yield * statPath(ctx, from)
  if ((yield * ctx.statIfExists(to.path)) !== undefined || isRootPath(to.path)) throw new PathError(Errno.EXIST)
  if (to.trailingSlash) throw new PathError(Errno.NOENT)
  yield * assertParent(ctx, to.path)
  throw new PathError(Errno.PERM)
}

/** Sets the times of what `resolved` names; an undefined time is left as it is (fs/times.ts keeps them). */
export function * setPathTimes (ctx: HostContext, given: ResolvedPath, atimeNs: bigint | undefined, mtimeNs: bigint | undefined): Op<void> {
  const { resolved, stat } = yield * settled(ctx, given)
  assertTrailingSlashFits(resolved, stat)
  keepTimesNs(resolved.path, stat, atimeNs, mtimeNs)
}
