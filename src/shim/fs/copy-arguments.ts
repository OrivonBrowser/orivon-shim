// What `copyFile`, `cp` and `cpSync` check in their arguments before they touch a file, and how a failure inside a copy
// is worded: as the `copyfile` call Node makes. A leaf: copy.ts, cp.ts, cp-sync.ts, core-sync.ts and the two `fs`
// surfaces all import it.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { fsError, NODE_FS_ERRORS, pathText } from './errors.js'

/** `COPYFILE_EXCL`: fail with EEXIST when the destination exists. */
export const COPYFILE_EXCL = 1
/** `COPYFILE_FICLONE_FORCE`: a copy-on-write clone or an error. Nothing here can clone, so it is an error. */
export const COPYFILE_FICLONE_FORCE = 4
const COPYFILE_MODES = 7

/** `src` and `dest` as Node's `getValidatedPath` takes them: a string, a Buffer or a `file:` URL, named in the error. */
export function validatedPath (value: unknown, name: string): string {
  if (typeof value === 'string' || value instanceof Uint8Array || value instanceof URL) return pathText(value)
  throw invalidArgType(name, 'of type string or an instance of Buffer or URL', value)
}

/**
 * `copyFile`'s `mode` as Node's own binding takes it: nothing or `null` is 0, a number is cut to a whole number and must
 * then be 0 to 7, and anything else is the binding's own sentence, not the `ERR_*` words of a JavaScript check.
 */
export function copyFileMode (mode: unknown): number {
  if (mode === undefined || mode === null) return 0
  if (typeof mode !== 'number') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'mode must be int32 or null/undefined')
  if (!Number.isFinite(mode)) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'mode is out of range')
  const whole = Math.trunc(mode)
  if (whole < 0 || whole > COPYFILE_MODES) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'mode is out of range: >= 0 && <= 7')
  return whole
}

/** A failed step of a copy as `copyfile` fails, naming both paths as the app wrote them. */
export function copyfileError (code: string, from: string, to: string): Error {
  return fsError(code, NODE_FS_ERRORS[code]?.description ?? 'unknown error', 'copyfile', from, to)
}

/**
 * An error a step of a copy raised (a stat, an open, a read, a write) worded as the one `copyfile` raises: the same code
 * and errno, the syscall `copyfile` and both paths. Only an error worded exactly as Node words that call is changed: the
 * refusal of a path outside the app's files, a pick's, and a code Node's table has no sentence for pass as they are.
 */
export function asCopyFileError (error: unknown, from: string, to: string): unknown {
  const failure = error as { code?: unknown, syscall?: unknown, path?: unknown, dest?: unknown, message?: unknown } | null
  const known = typeof failure?.code === 'string' ? NODE_FS_ERRORS[failure.code] : undefined
  if (failure === null || known === undefined || typeof failure.code !== 'string' || typeof failure.syscall !== 'string') return error
  const own = fsError(failure.code, known.description, failure.syscall, failure.path as string | undefined, failure.dest as string | undefined)
  return own.message === failure.message ? copyfileError(failure.code, from, to) : error
}
