// Every fs path a caller passes, turned into the confined relative path
// orivon.fs takes: an absolute path under the virtual root (virtual-root.ts)
// is stripped to what follows it, a relative one passes through exactly as
// written, and one outside the root fails EACCES here. README.md's Design
// notes, "One virtual root", says why. The errors are errors.ts's: `guarded`
// maps a failed orivon.fs call through its toFsError.

import { isAbsolute, normalize } from 'path/posix'
import { getOrivon } from '../orivon-global.js'
import { codedError } from '../node-errors.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { syncFs } from './sync-orivon.js'
import { fsError, pathText, toFsError, type FsCall, type NodeFsError, type PathLike } from './errors.js'

export { fsError, pathText, type FsCall, type NodeFsError, type PathLike }

/** `readlink` of a path that exists: orivon.fs has no symbolic links, so nothing it holds is one, and Node answers EINVAL for a path that is not a link. */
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

/**
 * Runs one orivon.fs call, rethrowing its OrivonError as a Node-shaped one:
 * Node's own error for `call` (the syscall, and the paths as the app passed
 * them) where Node has words for it (errors.ts's toFsError). Wrap the
 * orivon.fs call only: an error already Node-shaped (from this file, or
 * fs/root.ts) would come out of toNodeError as 'internal'.
 */
export async function guarded<T> (run: () => Promise<T>, call?: FsCall, pause?: (ms: number) => Promise<void>): Promise<T> {
  try {
    return await fsQueue(async () => await retryLimited(run, pause))
  } catch (error) {
    throw toFsError(error, call)
  }
}

/** A picked path (shim-electron/picked-paths.ts) reaches the asynchronous fs calls through fs/picked.ts; every other route meets this. */
export function pickedSyncError (syscall: string, path: string): NodeFsError {
  return fsError('ENOSYS',
    'function not implemented (a picked path is served by the asynchronous fs calls only: a pick has no synchronous wire)',
    syscall, path)
}

/** POSIX-normalised, with any trailing slash dropped so `/orivon/app/` is the root. */
function normalized (text: string): string {
  return normalize(text).replace(/(.)\/+$/, '$1')
}

/** The path orivon.fs takes for `path`: `.` for the root itself. Throws EACCES, naming `syscall`, for one outside the root, and ENOSYS for a picked path, which has no synchronous wire. */
export function toConfinedPath (path: PathLike, syscall: string): string {
  const text = pathText(path)
  if (resolvePickedPath(text) !== undefined) throw pickedSyncError(syscall, text)
  const resolved = normalized(text)
  if (isAbsolute(resolved)) {
    if (resolved === VIRTUAL_ROOT) return '.'
    if (resolved.startsWith(`${VIRTUAL_ROOT}/`)) return resolved.slice(VIRTUAL_ROOT.length + 1)
  } else if (resolved !== '..' && !resolved.startsWith('../')) {
    return text
  }
  throw fsError('EACCES', `permission denied (outside this app's files, which live under ${VIRTUAL_ROOT})`, syscall, text)
}

export const TMPDIR_CONFINED = VIRTUAL_TMPDIR.slice(VIRTUAL_ROOT.length + 1)
let tmpdirReady: Promise<void> | undefined
let tmpdirReadySync = false

export function isInTmpdir (path: PathLike): boolean {
  const resolved = normalized(pathText(path))
  return resolved === VIRTUAL_TMPDIR || resolved.startsWith(`${VIRTUAL_TMPDIR}/`)
}

/**
 * toConfinedPath, plus making os.tmpdir() exist the first time a path inside
 * it is used: Node's tmpdir always exists, the app's files root starts empty.
 * A failed mkdir is not reported here; the call that needed it reports its
 * own failure instead, and the next one tries again.
 */
export async function confine (path: PathLike, syscall: string): Promise<string> {
  const confined = toConfinedPath(path, syscall)
  if (isInTmpdir(path)) {
    tmpdirReady ??= getOrivon().fs.mkdir(TMPDIR_CONFINED, { recursive: true }).catch(() => { tmpdirReady = undefined })
    await tmpdirReady
  }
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
export function confineSync (path: PathLike, syscall: string, api: string): string {
  const confined = toConfinedPath(path, syscall)
  if (!tmpdirReadySync && isInTmpdir(path)) {
    try {
      syncFs(api).mkdir(TMPDIR_CONFINED, { recursive: true })
      tmpdirReadySync = true
    } catch {
      // Best effort, same as confine()'s async twin: the call that needed the directory reports its own failure, and the next one tries again.
    }
  }
  return confined
}

/** Node's own check: a uint32, or a string of octal digits. */
export function assertMode (mode: unknown): void {
  if (typeof mode === 'string' ? /^[0-7]+$/.test(mode) : typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 0xffffffff) return
  throw codedError(TypeError, typeof mode === 'string' ? 'ERR_INVALID_ARG_VALUE' : 'ERR_INVALID_ARG_TYPE',
    `The argument 'mode' must be a 32-bit unsigned integer or an octal string. Received ${String(mode)}`)
}
