// The Node-shaped errors of every fs call in this package, and the text of a path they quote. `fsError` builds one
// the shim raises itself. `toFsError` is the one place a failed orivon.fs call becomes the error an app reads: the
// broker writes a message of its own on purpose (the confined path must never reach a page), so where Node has a
// sentence for the errno the broker caught, the error is worded as Node's (`ENOENT: no such file or directory, open
// 'x'`) and carries `errno`, `syscall`, `path` and `dest`, the paths being the app's own arguments as it wrote them.
// A leaf: paths.ts and sync-orivon.ts both map through it.

import { receivedText } from '../arg-errors.js'
import { codedError, isOrivonError, toNodeError, type NodeShapedError } from '../node-errors.js'
import { textOfBytes } from './name-bytes.js'
import { fileURLToPath } from '../polyfills/url-file.js'

export type PathLike = string | Uint8Array | URL

export interface NodeFsError extends Error {
  code: string
  errno: number | undefined
  syscall: string
  path?: string
  dest?: string
}

/**
 * Node's errno and sentence for each code a file call can fail with, Linux's numbering as Node reports it on the
 * platform the broker runs on (libuv's words). tests/missing-path.test.ts holds each to the Node running the tests.
 */
export const NODE_FS_ERRORS: Readonly<Record<string, { readonly errno: number, readonly description: string }>> = {
  EPERM: { errno: -1, description: 'operation not permitted' },
  ENOENT: { errno: -2, description: 'no such file or directory' },
  EINTR: { errno: -4, description: 'interrupted system call' },
  EIO: { errno: -5, description: 'i/o error' },
  ENXIO: { errno: -6, description: 'no such device or address' },
  EBADF: { errno: -9, description: 'bad file descriptor' },
  EAGAIN: { errno: -11, description: 'resource temporarily unavailable' },
  ENOMEM: { errno: -12, description: 'not enough memory' },
  EACCES: { errno: -13, description: 'permission denied' },
  EBUSY: { errno: -16, description: 'resource busy or locked' },
  EEXIST: { errno: -17, description: 'file already exists' },
  EXDEV: { errno: -18, description: 'cross-device link not permitted' },
  ENODEV: { errno: -19, description: 'no such device' },
  ENOTDIR: { errno: -20, description: 'not a directory' },
  EISDIR: { errno: -21, description: 'illegal operation on a directory' },
  EINVAL: { errno: -22, description: 'invalid argument' },
  ENFILE: { errno: -23, description: 'file table overflow' },
  EMFILE: { errno: -24, description: 'too many open files' },
  ETXTBSY: { errno: -26, description: 'text file is busy' },
  EFBIG: { errno: -27, description: 'file too large' },
  ENOSPC: { errno: -28, description: 'no space left on device' },
  ESPIPE: { errno: -29, description: 'invalid seek' },
  EROFS: { errno: -30, description: 'read-only file system' },
  EMLINK: { errno: -31, description: 'too many links' },
  ENAMETOOLONG: { errno: -36, description: 'name too long' },
  ENOSYS: { errno: -38, description: 'function not implemented' },
  ENOTEMPTY: { errno: -39, description: 'directory not empty' },
  ELOOP: { errno: -40, description: 'too many symbolic links encountered' },
  EOVERFLOW: { errno: -75, description: 'value too large for defined data type' },
  ENOTSUP: { errno: -95, description: 'operation not supported on socket' },
  ECANCELED: { errno: -125, description: 'operation canceled' }
}

/** A Node-shaped fs error: `EISDIR: illegal operation on a directory, read`, with `code`, `errno`, `syscall` and, when there is one, `path` (and `dest`, for a call that names two). */
export function fsError (code: string, description: string, syscall: string, path?: string, dest?: string): NodeFsError {
  const where = path === undefined ? syscall : `${syscall} '${path}'${dest === undefined ? '' : ` -> '${dest}'`}`
  const error = Object.assign(new Error(`${code}: ${description}, ${where}`), { code, errno: NODE_FS_ERRORS[code]?.errno, syscall })
  if (path !== undefined) Object.assign(error, { path })
  return dest === undefined ? error : Object.assign(error, { dest })
}

function invalidPath (path: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "path" argument must be of type string or an instance of Buffer or URL. ${receivedText(path)}`)
}

/** A path as Node quotes it: a string as written, a Buffer's text, a `file:` URL's path. */
export function pathText (path: PathLike): string {
  if (typeof path === 'string') return path
  if (path instanceof Uint8Array) return textOfBytes(path)
  if (path instanceof URL) {
    if (path.protocol !== 'file:') throw codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file')
    return fileURLToPath(path, { windows: false })
  }
  throw invalidPath(path)
}

/** One fs call as the app made it: the syscall Node names for it, and its paths as the app passed them. */
export interface FsCall {
  readonly syscall: string
  readonly path?: PathLike
  readonly dest?: PathLike
}

function quoted (path: PathLike | undefined): string | undefined {
  if (path === undefined) return undefined
  try {
    return pathText(path)
  } catch {
    return String(path)
  }
}

/** What the browser threw, by the error an app reads in its place. */
const thrownFirst = new WeakMap<object, unknown>()

/** `error` as the browser threw it: a refusal that passes is told by the browser's own words (while-held.ts), which Node's say nothing of. */
export const asThrown = (error: unknown): unknown => thrownFirst.get(error as object) ?? error

/**
 * The error an app reads for a failed orivon.fs call. Without `call`, toNodeError's alone. With it, a broker error
 * whose code is an errno Node has a sentence for becomes Node's own error for that call, `name` Node's `Error`, and
 * `orivonCode` keeps the broker's code; any other broker error (`denied`, a `limit` with no errno) keeps the broker's
 * words and gains `syscall`, `path` and `dest`. An error that is not the broker's (a refusal, one this package built)
 * passes as toNodeError leaves it.
 */
export function toFsError (error: unknown, call?: FsCall): NodeShapedError {
  const worded = inNodesWords(error, call)
  if (worded !== error) thrownFirst.set(worded, error)
  return worded
}

function inNodesWords (error: unknown, call: FsCall | undefined): NodeShapedError {
  const mapped = toNodeError(error, call === undefined ? {} : { syscall: call.syscall })
  if (call === undefined || !isOrivonError(error)) return mapped
  const path = quoted(call.path)
  const dest = quoted(call.dest)
  const known = NODE_FS_ERRORS[mapped.code]
  if (known === undefined) {
    if (path !== undefined) Object.assign(mapped, { path })
    return dest === undefined ? mapped : Object.assign(mapped, { dest })
  }
  return Object.assign(fsError(mapped.code, known.description, call.syscall, path, dest), { errno: known.errno, orivonCode: mapped.orivonCode })
}
