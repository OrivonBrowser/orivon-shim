// `cpSync`: Node 24's synchronous copy over the sync calls of core-sync.ts, so it works where they work (a Worker of a
// cross-origin isolated app, and the page over its twin) and fails ENOSYS on a pick, which has no synchronous wire. Node
// makes the checks of its first step in C++ and copies a folder with no `filter` there too, and words those errors in
// plain text, so this does the same: the same checks in the same order, worded as that code words them. `cp` is in cp.ts.

import { dirname, isAbsolute, join } from 'path/posix'
import { codedError } from '../node-errors.js'
import { doCopyFileSync } from './copy-sync.js'
import { isPicked } from './sync-target.js'
import { sameFile } from './picked.js'
import {
  doLstatSync, doMkdirSync, doReaddirSync, doReadlinkSync, doStatSync, doSymlinkSync, doUnlinkSync, doUtimesSync, findStatSync
} from './core-sync.js'
import { validatedPath } from './copy-arguments.js'
import { cpError, existsError, guestResolve, isSrcSubdir, linkTarget, validateCpOptions, type CpOptions, type ResolvedCpOptions } from './cp-options.js'
import type { PathLike } from './paths.js'
import type { NodeStats } from './stats.js'
import { toUnixTimestamp } from './timestamp.js'

const API = 'fs.cpSync'

function plain (code: string, message: string): Error {
  return codedError(Error, code, message)
}

/** The stat of `path` as `statSync` (`follows`) or `lstatSync` makes it, or `undefined` for a path that is not there. */
function statOf (path: string, follows: boolean): NodeStats | undefined {
  try {
    return follows ? doStatSync(path) : doLstatSync(path)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

/** What the filter said: a promise is refused, as Node refuses it, before anything is read from it. */
function accepted (filter: NonNullable<ResolvedCpOptions['filter']>, src: string, dest: string): boolean {
  const answer = filter(src, dest)
  if (answer instanceof Promise) {
    throw codedError(TypeError, 'ERR_INVALID_RETURN_VALUE', 'Expected boolean to be returned from the "filter" function but got an instance of Promise.')
  }
  return Boolean(answer)
}

/**
 * Node's first step, made in C++ there: `src` must exist (followed, whatever `dereference` says; the syscall named is
 * `lstat`, or `stat` with `dereference`), and nothing is written until the copies that cannot be made are refused: a path
 * onto itself, a folder over a file or a file over a folder, a folder into itself, a folder with no `recursive`. Then the
 * destination's folder is made, which Node does before it copies anything.
 */
function checkPaths (src: string, dest: string, opts: ResolvedCpOptions): void {
  const found = findStatSync(src, opts.dereference ? 'stat' : 'lstat', API, true)
  let target: ReturnType<typeof findStatSync> | undefined
  try {
    target = findStatSync(dest, opts.dereference ? 'stat' : 'lstat', API, true)
  } catch {
    target = undefined
  }
  const srcIsDir = found.stat.isDirectory
  if (target !== undefined) {
    if (sameFile(target.identity, found.identity)) throw plain('ERR_FS_CP_EINVAL', `src and dest cannot be the same ${dest}`)
    // A link at the destination is a non-directory here, even one that leads to a folder.
    const targetIsDir = findStatSync(dest, 'lstat', API, false).stat.isDirectory
    if (srcIsDir && !targetIsDir) throw plain('ERR_FS_CP_DIR_TO_NON_DIR', `Cannot overwrite non-directory ${dest} with directory ${src}`)
    if (!srcIsDir && targetIsDir) throw plain('ERR_FS_CP_NON_DIR_TO_DIR', `Cannot overwrite directory ${dest} with non-directory ${src}`)
  }
  const folder = src.endsWith('/') ? src : `${src}/`
  if (srcIsDir && dest.startsWith(folder)) throw plain('ERR_FS_CP_EINVAL', `Cannot copy ${folder} to a subdirectory of self ${dest}`)
  if (srcIsDir) {
    for (let parent = dirname(dest); parent !== dirname(parent); parent = dirname(parent)) {
      let above: ReturnType<typeof findStatSync>
      try {
        above = findStatSync(parent, 'stat', API, true)
      } catch {
        break
      }
      if (sameFile(above.identity, found.identity)) throw plain('ERR_FS_CP_EINVAL', `Cannot copy ${folder} to a subdirectory of self ${dest}`)
    }
    if (!opts.recursive) throw plain('ERR_FS_EISDIR', `Recursive option not enabled, cannot copy a directory: ${folder}`)
  }
  try {
    doMkdirSync(dirname(dest), { recursive: true })
  } catch {
    // The copy that follows meets the same failure and reports it with its own call.
  }
}

function setTimes (src: string, dest: string): void {
  // The source's own times are read again: reading it moved its access time.
  const { atime, mtime } = doStatSync(src)
  doUtimesSync(dest, toUnixTimestamp(atime), toUnixTimestamp(mtime), 'utime')
}

function copyOne (src: string, dest: string, opts: ResolvedCpOptions): void {
  doCopyFileSync(src, dest, opts.mode)
  if (opts.preserveTimestamps) setTimes(src, dest)
}

/** `viaFolder` is a file met inside a folder copied with no `filter`, whose refusal Node words itself. */
function onFile (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions, viaFolder: boolean): void {
  if (destStat === undefined) return copyOne(src, dest, opts)
  if (opts.force) {
    // As cp.ts: a picked file is written over where it is.
    if (!isPicked(dest)) doUnlinkSync(dest)
    return copyOne(src, dest, opts)
  }
  if (!opts.errorOnExist) return
  if (viaFolder) throw plain('ERR_FS_CP_EEXIST', `[ERR_FS_CP_EEXIST]: Target already exists: cp returned EEXIST (${dest} already exists)`)
  throw existsError(dest)
}

function onDir (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): void {
  if (destStat === undefined) doMkdirSync(dest, undefined)
  const filter = opts.filter
  for (const name of doReaddirSync(src, undefined, 'opendir', API) as string[]) {
    const [from, to] = [join(src, name), join(dest, name)]
    if (filter !== undefined && !accepted(filter, from, to)) continue
    getStats(from, to, opts, filter === undefined)
  }
}

function onLink (destStat: NodeStats | undefined, src: string, dest: string, opts: ResolvedCpOptions): void {
  const resolvedSrc = linkTarget(doReadlinkSync(src) as string, src, opts.verbatimSymlinks)
  if (destStat === undefined) return doSymlinkSync(resolvedSrc, dest)
  let resolvedDest: string
  try {
    resolvedDest = doReadlinkSync(dest) as string
  } catch (error) {
    // The destination is a file or a folder: making the link fails there, as Node's does.
    if ((error as { code?: string }).code === 'EINVAL') return doSymlinkSync(resolvedSrc, dest)
    throw error
  }
  if (!isAbsolute(resolvedDest)) resolvedDest = guestResolve(dirname(dest), resolvedDest)
  if (statOf(src, true)?.isDirectory() === true && isSrcSubdir(resolvedSrc, resolvedDest)) {
    throw cpError('ERR_FS_CP_EINVAL', 'Invalid src or dest', 'EINVAL', `cannot copy ${resolvedSrc} to a subdirectory of self ${resolvedDest}`, dest)
  }
  if (doStatSync(dest).isDirectory() && isSrcSubdir(resolvedDest, resolvedSrc)) {
    throw cpError('ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY', 'Cannot overwrite symlink in subdirectory of self', 'EINVAL', `cannot overwrite ${resolvedDest} with ${resolvedSrc}`, dest)
  }
  doUnlinkSync(dest)
  doSymlinkSync(resolvedSrc, dest)
}

function getStats (src: string, dest: string, opts: ResolvedCpOptions, viaFolder = false): void {
  const srcStat = opts.dereference ? doStatSync(src) : doLstatSync(src)
  const destStat = statOf(dest, opts.dereference)
  if (srcStat.isDirectory() && opts.recursive) return onDir(destStat, src, dest, opts)
  if (srcStat.isSymbolicLink()) return onLink(destStat, src, dest, opts)
  onFile(destStat, src, dest, opts, viaFolder)
}

/** `cpSync`: the filter is asked first, then the checks, then the copy; the options are Node's (cp-options.ts). */
export function doCpSync (src: PathLike, dest: PathLike, options?: CpOptions | null): void {
  const opts = validateCpOptions(options)
  const from = validatedPath(src, 'src')
  const to = validatedPath(dest, 'dest')
  if (opts.filter !== undefined && !accepted(opts.filter, from, to)) return
  checkPaths(from, to, opts)
  getStats(from, to, opts)
}
