// Every fs path a caller passes, turned into the confined relative path
// orivon.fs takes: an absolute path under the virtual root (virtual-root.ts)
// is stripped to what follows it, a relative one is normalised, and one
// outside the root fails EACCES here. The links of the app's
// files (links.ts) are followed first, in the same step, so every call that
// confines a path follows them and the confinement judges where they lead.
// README.md's Design notes, "One virtual root", says why. The errors are
// errors.ts's: `guarded` maps a failed orivon.fs call through its toFsError.

import { unansweredCalls } from './unanswered.js'
import { isAbsolute, normalize } from 'path/posix'
import { codedError } from '../node-errors.js'
import { fsQueue, retryLimitedInLine } from '../limit-retry.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { guardedSync, syncFs } from './sync-orivon.js'
import { fsError, pathText, toFsError, type FsCall, type NodeFsError, type PathLike } from './errors.js'
import { followLinks, hasEntry, hasLinks, isHidden, isShared, keyOf, learnLinks, learnLinksSync, loadTable, loadTableSync, namesAnything, refresh, refreshSync, tableVersion, wasNameSince } from './links.js'
import { pageHooks } from './page-hooks.js'
import { systemRefusal } from './system-bin.js'
import { appFs } from './disk-names.js'
import { isShimFolder } from './shim-folders.js'
import { isRootPath } from './root-path.js'
import type { FileStat } from '../../contracts/handles.js'

export { fsError, pathText, type FsCall, type NodeFsError, type PathLike }

/** `readlink` of a path that exists and is not a link: Node answers EINVAL. */
export function notALinkError (path: string): NodeFsError {
  return fsError('EINVAL', 'invalid argument', 'readlink', path)
}

/** `readlink` of a path that is not there. */
export function noSuchLinkError (path: string): NodeFsError {
  return fsError('ENOENT', 'no such file or directory', 'readlink', path)
}

/** What `readlink` throws for a failed existence check: ENOENT becomes Node's own for a missing link, naming the path as written; any other failure (a denial, a confinement EACCES) stays as it came. */
export function asReadlinkError (error: unknown, path: string): unknown {
  const failure = error as { code?: unknown, syscall?: unknown } | null
  return failure?.code === 'ENOENT' && failure.syscall !== 'readlink' ? noSuchLinkError(path) : error
}

/** Whether `run` of a `guarded` call is starting: a `guarded` called then is nested in one, which can never be answered. */
let asking = false

/**
 * Runs one orivon.fs call, rethrowing its OrivonError as a Node-shaped one:
 * Node's own error for `call` (the syscall, and the paths as the app passed
 * them) where Node has words for it (errors.ts's toFsError). Wrap the
 * orivon.fs call only: an error already Node-shaped (from this file, or
 * fs/root.ts) would come out of toNodeError as 'internal'. A call the limiter
 * refuses asks again through the realm's one line (limit-retry.ts's
 * retryLimitedInLine, which says what `wanted` does).
 */
export async function guarded<T> (run: () => Promise<T>, call?: FsCall, pause?: (ms: number) => Promise<void>, wanted?: () => void): Promise<T> {
  if (asking) throw new Error('guarded() was called from inside a guarded call: the inner call would wait in the line for the turn that waits for it')
  unansweredCalls.began()
  try {
    return await fsQueue(async () => await retryLimitedInLine(() => {
      // Only the first moment of `run` is watched: a call made after its first await is not seen.
      asking = true
      try {
        return run()
      } finally {
        asking = false
      }
    }, pause, wanted))
  } catch (error) {
    throw toFsError(error, call)
  } finally {
    unansweredCalls.ended()
  }
}

/** A picked path (shim-electron/picked-paths.ts) reaches the asynchronous fs calls through fs/picked.ts; every other route meets this. */
export function pickedSyncError (syscall: string, path: string): NodeFsError {
  return fsError('ENOSYS',
    'function not implemented (this call on a picked path has no synchronous form: use the asynchronous one)',
    syscall, path)
}

/** POSIX-normalised, with any trailing slash dropped so `/orivon/app/` is the root. */
function normalized (text: string): string {
  return normalize(text).replace(/(.)\/+$/, '$1')
}

/** A folder the shim keeps for itself (shim-folders.ts) is not there for a path of the program's, as for a WASI program. */
function refuseShimFolder (confined: string, syscall: string, text: string): void {
  if (isShimFolder(confined)) throw fsError('ENOENT', 'no such file or directory', syscall, text)
}

function outsideError (syscall: string, text: string): NodeFsError {
  return systemRefusal(syscall, text) ?? fsError('EACCES', `permission denied (outside this app's files, which live under ${VIRTUAL_ROOT})`, syscall, text)
}

/**
 * The working directory `process.chdir` set, when it names a folder below the root: what a relative path is relative to.
 * A `process` that is not the shim's (a test run on Node's own, whose cwd is a real folder) or a directory outside the
 * root answers the root itself, where a relative path means what it says.
 */
export function workingDirectory (): string {
  const cwd = (globalThis as { process?: { cwd?: () => unknown } }).process?.cwd?.()
  return typeof cwd === 'string' && cwd.startsWith(`${VIRTUAL_ROOT}/`) ? normalized(cwd) : VIRTUAL_ROOT
}

/** `text` made absolute against the working directory when it is relative and the directory is not the root; every other path as written. Links and the tmpdir are judged on this, as the confined path is. */
function againstWorkingDirectory (text: string): string {
  if (isAbsolute(text)) return text
  const directory = workingDirectory()
  return directory === VIRTUAL_ROOT ? text : `${directory}/${text}`
}

/** The path orivon.fs takes for `path`: `.` for the root itself. Throws EACCES, naming `syscall`, for one outside the root (a relative path is read from the working directory `process.chdir` set, so a `..` can never leave the root), and ENOSYS for a picked path, which has no synchronous wire. Links are not followed: `confine` and `confineSync` do that. */
export function toConfinedPath (path: PathLike, syscall: string): string {
  const text = pathText(path)
  if (resolvePickedPath(text) !== undefined) throw pickedSyncError(syscall, text)
  const resolved = normalized(againstWorkingDirectory(text))
  if (isAbsolute(resolved)) {
    if (resolved === VIRTUAL_ROOT) return '.'
    if (resolved.startsWith(`${VIRTUAL_ROOT}/`)) {
      const confined = resolved.slice(VIRTUAL_ROOT.length + 1)
      refuseShimFolder(confined, syscall, text)
      return confined
    }
  } else if (resolved !== '..' && !resolved.startsWith('../')) {
    refuseShimFolder(resolved, syscall, text)
    // One spelling for each file: what is kept by path (the inode, the open file, what watchers hear) is one for all its
    // names. A trailing slash stays, and an empty path stays nothing at all.
    return text === '' ? text : resolved === '.' ? resolved : normalize(text)
  }
  throw outsideError(syscall, text)
}

/** A confined path, and whether it lies in os.tmpdir(), which is made the first time it is used. */
interface Confined { readonly confined: string, readonly inTmpdir: boolean }

/**
 * `lexical` (what toConfinedPath made of `path`) with the app's links followed, `followLast` saying whether the last
 * component is one of them: `lstat`, `readlink`, `symlink`, `unlink`, `rm` and `rename` leave it alone. A link that leads
 * outside the app's files, or into a picked path, fails as any path there fails, naming the path as the app passed it.
 * The table must be loaded; with no link in it this answers `lexical`, as before links existed.
 */
function follow (path: PathLike, syscall: string, followLast: boolean | 'names', lexical: string): Confined {
  const text = againstWorkingDirectory(pathText(path))
  const followed = hasLinks() ? followLinks(text, followLast, syscall) : undefined
  if (followed === undefined) return { confined: lexical, inTmpdir: isInTmpdir(path) }
  if ('outside' in followed) {
    if (resolvePickedPath(followed.outside) !== undefined) throw pickedLinkError(syscall, text)
    throw outsideError(syscall, text)
  }
  // Only the bytes several names share are kept where a link may lead into a shim folder.
  if (!isHidden(followed.inside)) refuseShimFolder(followed.inside, syscall, text)
  return { confined: followed.inside, inTmpdir: isInTmpdir(followed.inside === '.' ? VIRTUAL_ROOT : `${VIRTUAL_ROOT}/${followed.inside}`) }
}

/** A link in the app's files whose target is a picked path: the pick answers through its own handle, which the path a link was resolved to cannot reach. */
function pickedLinkError (syscall: string, path: string): NodeFsError {
  return fsError('EACCES', "permission denied (a link in this app's files that leads to a picked path is not followed: use the picked path itself)", syscall, path)
}

/** `toConfinedPath` after the links in `path` are followed (links.ts), the entries listed and read by the synchronous twin (with none, the links this realm already holds). */
function linkedSync (path: PathLike, syscall: string, followLast: boolean | 'names'): Confined {
  const lexical = toConfinedPath(path, syscall)
  if (namesAnything(againstWorkingDirectory(pathText(path)))) loadTableSync()
  let found = follow(path, syscall, followLast, lexical)
  while (isHidden(found.confined)) {
    refreshSync()
    const now = follow(path, syscall, followLast, lexical)
    if (now.confined === found.confined) break
    found = now
  }
  return found
}

export function toLinkedConfinedPath (path: PathLike, syscall: string, followLast: boolean | 'names' = true): string {
  return folderWhereAskedSync(path, syscall, 'fs.readFileSync', linkedSync(path, syscall, followLast).confined, followLast)
}

const MAKES_A_NAME: ReadonlySet<string> = new Set(['mkdir', 'symlink', 'link'])

/**
 * Whether `path`, which leads to `confined`, ends in `/` and so asks for a folder. The browser drops the slash, on every
 * system, and would answer a file there as if it had been named without it. Linux says `ENOTDIR`, and so do `confine` and
 * `confineSync`; what is not there is for the call itself to answer. A call that makes a name says `EEXIST` of whatever is
 * there, Node's `realpath` drops the slash itself, and a link a call acts on is an empty file to the browser.
 */
function asksForFolder (path: PathLike, syscall: string, confined: string, followLast: boolean | 'names'): boolean {
  if (!pathText(path).endsWith('/') || MAKES_A_NAME.has(syscall) || followLast === 'names' || isRootPath(confined)) return false
  return followLast || !hasEntry(keyOf(confined))
}

const isNoFolder = (stat: FileStat): boolean => !stat.isDirectory

const notAFolder = (path: PathLike, syscall: string): NodeFsError => fsError('ENOTDIR', 'not a directory', syscall, pathText(path))

export const TMPDIR_CONFINED = VIRTUAL_TMPDIR.slice(VIRTUAL_ROOT.length + 1)
let tmpdirReady: Promise<void> | undefined
let tmpdirReadySync = false

export function isInTmpdir (path: PathLike): boolean {
  const resolved = normalized(againstWorkingDirectory(pathText(path)))
  return resolved === VIRTUAL_TMPDIR || resolved.startsWith(`${VIRTUAL_TMPDIR}/`)
}

/**
 * toConfinedPath, plus following the app's links and making os.tmpdir() exist the first time a path inside
 * it is used: Node's tmpdir always exists, the app's files root starts empty. A failed mkdir is not reported
 * here; the call that needed it reports its own failure instead, and the next one tries again. The first path
 * call of a realm lists the link entries (links.ts); a path outside the root fails before anything is asked.
 * `followLast` is false for the calls that act on a link itself.
 */
export async function confine (path: PathLike, syscall: string, followLast: boolean | 'names' = true): Promise<string> {
  let at = await linked(path, syscall, followLast)
  if (!asksForFolder(path, syscall, at, followLast)) return at
  for (let round = 0; await guarded(async () => await appFs().stat(at)).then(isNoFolder, () => false); round += 1) {
    // An empty file may be a link this realm does not know yet.
    const next = round < ROUNDS && await learnLinks(keyOf(at)) ? await linked(path, syscall, followLast) : at
    if (next === at) throw notAFolder(path, syscall)
    at = next
  }
  return at
}

/** What `confine` does of a path that ends in `/`, blocking; with no channel to ask, `confined` as it is. */
function folderWhereAskedSync (path: PathLike, syscall: string, api: string, confined: string, followLast: boolean | 'names'): string {
  if (!asksForFolder(path, syscall, confined, followLast)) return confined
  const noFolder = (at: string): boolean => {
    try { return isNoFolder(guardedSync(() => syncFs(api).stat(at))) } catch { return false }
  }
  let at = confined
  for (let round = 0; noFolder(at); round += 1) {
    const next = round < ROUNDS && learnLinksSync(keyOf(at)) ? linkedSync(path, syscall, followLast).confined : at
    if (next === at) throw notAFolder(path, syscall)
    at = next
  }
  return at
}

/** `confine`, whatever is at the end of the path. */
async function linked (path: PathLike, syscall: string, followLast: boolean | 'names'): Promise<string> {
  const lexical = toConfinedPath(path, syscall)
  if (namesAnything(againstWorkingDirectory(pathText(path)))) await loadTable()
  let found = follow(path, syscall, followLast, lexical)
  // A path that leads to the bytes several names share is checked before it is used: the name may be another file's by now.
  while (isHidden(found.confined)) {
    await refresh()
    const now = follow(path, syscall, followLast, lexical)
    if (now.confined === found.confined) break
    found = now
  }
  const { confined, inTmpdir } = found
  if (inTmpdir) {
    tmpdirReady ??= appFs().mkdir(TMPDIR_CONFINED, { recursive: true }).catch(() => { tmpdirReady = undefined })
    await tmpdirReady
  }
  // A path call of the callback family sees what an open descriptor of the page has written.
  pageHooks.settle(confined)
  return confined
}

/**
 * confine's synchronous twin, over the Worker's synchronous fs twin instead
 * of a Promise: every path-based *Sync export (fs/core-sync.ts, and
 * fs/handle.ts's SyncNodeFileHandle.open) calls this, not toConfinedPath
 * directly, so a tmpdir path made through any of them gets the same
 * first-use bootstrap the async do*() functions get from confine() above --
 * `api` names the call for `syncFs`'s own refusal outside a Worker, where
 * the mkdir attempt below throws and is swallowed the same "best effort" way.
 */
export function confineSync (path: PathLike, syscall: string, api: string, followLast: boolean | 'names' = true): string {
  const { confined, inTmpdir } = linkedSync(path, syscall, followLast)
  if (!tmpdirReadySync && inTmpdir) {
    try {
      syncFs(api).mkdir(TMPDIR_CONFINED, { recursive: true })
      tmpdirReadySync = true
    } catch {
      // Best effort, same as confine()'s async twin: the call that needed the directory reports its own failure, and the next one tries again.
    }
  }
  return folderWhereAskedSync(path, syscall, api, confined, followLast)
}

/** The name `path` gave a file whose bytes are at `at`, a hard link's hidden file: what its folder's watchers hear (notices.ts). */
export function nameUsed (path: PathLike, at: string): string | undefined {
  if (!isHidden(at)) return undefined
  // Only what the table in memory says: the call has just followed the path, and this asks the store nothing.
  const followed = followLinks(againstWorkingDirectory(pathText(path)), 'names', 'open')
  if (followed === undefined) return toConfinedPath(path, 'open')
  return 'inside' in followed ? followed.inside : undefined
}

/** Node's own check: a uint32, or a string of octal digits. */
export function assertMode (mode: unknown): void {
  if (typeof mode === 'string' ? /^[0-7]+$/.test(mode) : typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 0xffffffff) return
  throw codedError(TypeError, typeof mode === 'string' ? 'ERR_INVALID_ARG_VALUE' : 'ERR_INVALID_ARG_TYPE',
    `The argument 'mode' must be a 32-bit unsigned integer or an octal string. Received ${String(mode)}`)
}

/** How often a call is made again because the links it went by had changed meanwhile, before its last answer stands. */
const ROUNDS = 8

/**
 * Whether `error` could be a link another realm made that this one has not met: the host sees its empty file where a folder
 * should be, or, on a site whose files have several names, a name that is being made or whose bytes just moved.
 */
const mayBeALink = (error: unknown): boolean => {
  const { code } = error as { code?: string }
  return code === 'ENOTDIR' || (code === 'ENOENT' && isShared())
}

/** What one try of a call came to. */
type Tried<T> = { readonly value: T } | { readonly error: unknown }

/**
 * `run` of the confined `path`, and again where the outcome (one of `mayBeALink`'s, or what `unsure` says of the answer)
 * may be a link this realm does not know yet and asking the store changes where the path leads, or shows that the file
 * that was missing, or held nothing, was or became a name of a hard link just then.
 */
export async function throughNewLinks<T> (path: PathLike, syscall: string, confined: string, run: (at: string) => Promise<T>, unsure: (value: T) => boolean = () => false, followLast: boolean | 'names' = true): Promise<{ readonly value: T, readonly confined: string }> {
  for (let at = confined, round = 0; ; round += 1) {
    const before = tableVersion()
    const tried: Tried<T> = await run(at).then((value) => ({ value }), (error: unknown) => ({ error }))
    const asks = round < ROUNDS && ('error' in tried ? mayBeALink(tried.error) : !isHidden(at) && unsure(tried.value))
    const next = asks && await learnLinks(keyOf(at)) ? await confine(path, syscall, followLast) : at
    if (next !== at || (asks && ('error' in tried ? tableVersion() !== before : isShared() && wasNameSince(keyOf(at), before)))) {
      at = next
      continue
    }
    if ('error' in tried) throw tried.error
    return { value: tried.value, confined: at }
  }
}

export function throughNewLinksSync<T> (path: PathLike, syscall: string, api: string, confined: string, run: (at: string) => T, unsure: (value: T) => boolean = () => false, followLast: boolean | 'names' = true): { readonly value: T, readonly confined: string } {
  for (let at = confined, round = 0; ; round += 1) {
    const before = tableVersion()
    let tried: Tried<T>
    try {
      tried = { value: run(at) }
    } catch (error) {
      tried = { error }
    }
    const asks = round < ROUNDS && ('error' in tried ? mayBeALink(tried.error) : !isHidden(at) && unsure(tried.value))
    const next = asks && learnLinksSync(keyOf(at)) ? confineSync(path, syscall, api, followLast) : at
    if (next !== at || (asks && ('error' in tried ? tableVersion() !== before : isShared() && wasNameSince(keyOf(at), before)))) {
      at = next
      continue
    }
    if ('error' in tried) throw tried.error
    return { value: tried.value, confined: at }
  }
}

/** Whether something is at `confined`. Only a not-found answer says no: a call refused for the moment is asked again, and any other failure counts as there. */
export async function isThere (confined: string, path: PathLike): Promise<boolean> {
  return await guarded(async () => await appFs().stat(confined), { syscall: 'stat', path })
    .then(() => true, (error: unknown) => !['ENOENT', 'notFound'].includes(String((error as { code?: unknown }).code)))
}
