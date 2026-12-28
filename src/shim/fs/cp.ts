// The async core of `cp` (callback and promise forms alike): Node 24's copy, step for step, over the shim's own calls. It
// stats both ends with `lstat` (`stat` for `dereference`), refuses what Node refuses before anything is written, makes the
// destination's folder, and then copies a file with `copyFile` (after removing a file that is there, under `force`), a
// folder entry by entry, and a link as a link. Each call goes through core.ts and copy.ts, so a pick answers for its paths and any
// other path is confined to the app's files, and a copy may cross between the two. `cpSync` is in cp-sync.ts.

import { dirname, isAbsolute, join, parse } from 'path/posix'
import { doMkdir, doReaddir, doReadlink, doStat, doSymlink, doUnlink, doUtimes } from './core.js'
import { doCopyFile } from './copy.js'
import { isPicked } from './sync-target.js'
import { learnCopyPlaces, sameFile } from './picked.js'
import { validatedPath } from './copy-arguments.js'
import {
  cpError, dirToNonDirError, existsError, guestResolve, intoSelfError, isSrcSubdir, linkTarget, nonDirToDirError, samePathError, validateCpOptions,
  type CpOptions, type ResolvedCpOptions
} from './cp-options.js'
import type { PathLike } from './paths.js'
import type { NodeStats } from './stats.js'
import { toUnixTimestamp } from './timestamp.js'

export type { CpOptions }

async function statOrMissing (path: string, syscall: 'stat' | 'lstat'): Promise<NodeStats | undefined> {
  try {
    return await doStat(path, syscall)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

/** Whether two stats are of one file: Node's test, the inode and the device. */
function areIdentical (a: NodeStats, b: NodeStats): boolean {
  return b.ino !== 0 && b.dev !== 0 && b.ino === a.ino && b.dev === a.dev
}

interface Checked {
  readonly skipped: boolean
  readonly srcStat?: NodeStats
  readonly destStat?: NodeStats | undefined
}

/** `filter` is asked first, then both ends are stat-ed and the copies that cannot be made are refused: a path onto itself, a folder over a file or a file over a folder, a folder into itself. */
async function checkPaths (src: string, dest: string, opts: ResolvedCpOptions): Promise<Checked> {
  if (opts.filter !== undefined && !(await opts.filter(src, dest))) return { skipped: true }
  const syscall = opts.dereference ? 'stat' : 'lstat'
  const srcStat = await doStat(src, syscall)
  const destStat = await statOrMissing(dest, syscall)
  if (destStat !== undefined) {
    const picked = isPicked(src) && isPicked(dest)
    if (picked && srcStat.isDirectory() === destStat.isDirectory()) await learnCopyPlaces(src, dest, srcStat.isDirectory())
    // What was just found of two picks is not in the stats taken before it.
    if (areIdentical(srcStat, destStat) || (picked && sameFile(src, dest))) throw samePathError(dest)
    if (srcStat.isDirectory() && !destStat.isDirectory()) throw dirToNonDirError(src, dest)
    if (!srcStat.isDirectory() && destStat.isDirectory()) throw nonDirToDirError(src, dest)
  }
  if (srcStat.isDirectory() && isSrcSubdir(src, dest)) throw intoSelfError(src, dest)
  return { skipped: false, srcStat, destStat }
}

/** Walks up from the destination's folder and refuses a copy of a folder into one of its own subfolders that a link hides from the text of the paths. */
async function checkParentPaths (src: string, srcStat: NodeStats, dest: string): Promise<void> {
  const srcParent = guestResolve(dirname(src))
  let destParent = guestResolve(dirname(dest))
  while (destParent !== srcParent && destParent !== parse(destParent).root) {
    let destStat: NodeStats
    try {
      destStat = await doStat(destParent, 'stat')
    } catch (error) {
      // A folder that is not there ends the walk, and so does one outside the app's files, which has no stat here.
      const code = (error as { code?: string }).code
      if (code === 'ENOENT' || code === 'EACCES') return
      throw error
    }
    if (areIdentical(srcStat, destStat)) throw intoSelfError(src, dest)
    destParent = guestResolve(dirname(destParent))
  }
}

/** The list of picks is above a picked folder: it is there, and nothing can stat it. */
async function hasNoParent (dest: string): Promise<boolean> {
  try {
    return await statOrMissing(dirname(dest), 'stat') === undefined
  } catch (error) {
    if ((error as { code?: string }).code === 'EACCES' && isPicked(dest)) return false
    throw error
  }
}

/**
 * The names under a picked folder, read before anything is written. Two picks may be of one folder, or of a folder and
 * one inside it, and nothing tells: a copy read as it goes would then copy what it had just written, without end.
 */
async function listTree (src: string, opts: ResolvedCpOptions, listed: Map<string, string[]>): Promise<void> {
  const names = await doReaddir(src, undefined, 'opendir') as string[]
  listed.set(src, names)
  for (const name of names) {
    const from = join(src, name)
    if (await isFolder(from)) await listTree(from, opts, listed)
  }
}

async function checkParentDir (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): Promise<void> {
  if (await hasNoParent(dest)) await doMkdir(dirname(dest), { recursive: true })
  await getStatsForCopy(destStat, src, dest, opts)
}

async function getStatsForCopy (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): Promise<void> {
  const srcStat = await doStat(src, opts.dereference ? 'stat' : 'lstat')
  if (srcStat.isDirectory() && opts.recursive) return await onDir(destStat, src, dest, opts)
  if (srcStat.isDirectory()) throw cpError('ERR_FS_EISDIR', 'Path is a directory', 'EISDIR', `${src} is a directory (not copied)`, src)
  if (srcStat.isSymbolicLink()) return await onLink(destStat, src, dest, opts)
  await onFile(destStat, src, dest, opts)
}

/** A file: copied to a destination that is not there, or, where there is one, over it after it is removed (`force`), left alone, or an error (`errorOnExist`). */
async function onFile (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): Promise<void> {
  if (destStat !== undefined) {
    // A picked file is written over where it is: its pick removes no file of its own, and it may be the source.
    if (opts.force) { if (!isPicked(dest)) await doUnlink(dest) } else if (opts.errorOnExist) throw existsError(dest)
    else return
  }
  await doCopyFile(src, dest, opts.mode)
  if (opts.preserveTimestamps) {
    // The source's own times are read again: reading it moved its access time.
    const { atime, mtime } = await doStat(src, 'stat')
    await doUtimes(dest, toUnixTimestamp(atime), toUnixTimestamp(mtime), 'utime')
  }
}

async function onDir (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): Promise<void> {
  if (destStat === undefined) await doMkdir(dest, undefined)
  for (const name of opts.listed?.get(src) ?? await doReaddir(src, undefined, 'opendir') as string[]) {
    const [from, to] = [join(src, name), join(dest, name)]
    const checked = await checkPaths(from, to, opts)
    if (!checked.skipped) await getStatsForCopy(checked.destStat, from, to, opts)
  }
}

/** Whether `path`, followed, is a folder: Node's `internalModuleStat`, which reads a path that is not there as no. */
async function isFolder (path: string): Promise<boolean> {
  try {
    return (await doStat(path, 'stat')).isDirectory()
  } catch {
    return false
  }
}

/**
 * A link is copied as a link. Its target is resolved against the folder it was read from unless it is absolute already or
 * `verbatimSymlinks` keeps it as written. A destination that is a link is replaced, unless the copy would make a folder of
 * itself or leave a link pointing into the folder it was made from.
 */
async function onLink (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): Promise<void> {
  const resolvedSrc = linkTarget(await doReadlink(src) as string, src, opts.verbatimSymlinks)
  if (destStat === undefined) return await doSymlink(resolvedSrc, dest)
  let resolvedDest: string
  try {
    resolvedDest = await doReadlink(dest) as string
  } catch (error) {
    // The destination is a file or a folder: making the link fails there, as Node's does.
    if ((error as { code?: string }).code === 'EINVAL') return await doSymlink(resolvedSrc, dest)
    throw error
  }
  if (!isAbsolute(resolvedDest)) resolvedDest = guestResolve(dirname(dest), resolvedDest)
  if (await isFolder(src) && isSrcSubdir(resolvedSrc, resolvedDest)) {
    throw cpError('ERR_FS_CP_EINVAL', 'Invalid src or dest', 'EINVAL', `cannot copy ${resolvedSrc} to a subdirectory of self ${resolvedDest}`, dest)
  }
  if ((await doStat(src, 'stat')).isDirectory() && isSrcSubdir(resolvedDest, resolvedSrc)) {
    throw cpError('ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY', 'Cannot overwrite symlink in subdirectory of self', 'EINVAL', `cannot overwrite ${resolvedDest} with ${resolvedSrc}`, dest)
  }
  await doUnlink(dest)
  await doSymlink(resolvedSrc, dest)
}

/**
 * `cp`: the checks Node makes first and in its order (the filter, both stats, the destination against the source, the
 * folders above the destination), then the copy. The options are Node's (`recursive`, `force`, `errorOnExist`, `filter`,
 * `mode`, `dereference`, `preserveTimestamps`, `verbatimSymlinks`).
 */
export async function doCp (src: PathLike, dest: PathLike, options?: CpOptions | null): Promise<void> {
  const opts = validateCpOptions(options)
  const from = validatedPath(src, 'src')
  const to = validatedPath(dest, 'dest')
  const checked = await checkPaths(from, to, opts)
  if (checked.skipped) return
  await checkParentPaths(from, checked.srcStat as NodeStats, to)
  let copying: ResolvedCpOptions = opts
  if (opts.recursive && isPicked(from) && isPicked(to) && (checked.srcStat as NodeStats).isDirectory()) {
    const listed = new Map<string, string[]>()
    await listTree(from, opts, listed)
    copying = { ...opts, listed }
  }
  await checkParentDir(checked.destStat, from, to, copying)
}
