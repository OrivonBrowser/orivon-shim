// What `cp` and `cpSync` take and how they fail, as Node 24 does it: the options checked in Node's order and words, the
// `SystemError` a refused copy raises, and the two tests on paths both copies make (a path inside another, a link's
// target resolved against its folder). A leaf both cp.ts and cp-sync.ts import.

import { dirname, isAbsolute, resolve } from 'path/posix'
import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { workingDirectory } from './paths.js'

export interface CpOptions {
  recursive?: boolean
  force?: boolean
  errorOnExist?: boolean
  filter?: (source: string, destination: string) => boolean | Promise<boolean>
  mode?: number
  dereference?: boolean
  preserveTimestamps?: boolean
  verbatimSymlinks?: boolean
}

export interface ResolvedCpOptions {
  readonly recursive: boolean
  readonly force: boolean
  readonly errorOnExist: boolean
  readonly dereference: boolean
  readonly preserveTimestamps: boolean
  readonly verbatimSymlinks: boolean
  readonly filter: CpOptions['filter'] | undefined
  readonly mode: number
  /** The names under the source, read ahead of a copy between picks (cp.ts). */
  readonly listed?: ReadonlyMap<string, readonly string[]>
}

const DEFAULTS = {
  dereference: false, errorOnExist: false, filter: undefined, force: true, preserveTimestamps: false, recursive: false, verbatimSymlinks: false
}

const BOOLEANS = ['dereference', 'errorOnExist', 'force', 'preserveTimestamps', 'recursive', 'verbatimSymlinks'] as const

/** `validateInteger(mode, 'mode', 0, 7)`, which `cp` runs on its `mode` where `copyFile` has the binding's own check. */
function copyMode (mode: unknown): number {
  if (mode === undefined || mode === null) return 0
  if (typeof mode !== 'number') throw invalidArgType('mode', 'of type number', mode)
  if (!Number.isInteger(mode)) throw outOfRangeError('mode', 'an integer', mode)
  if (mode < 0 || mode > 7) throw outOfRangeError('mode', '>= 0 && <= 7', mode)
  return mode
}

/**
 * `validateCpOptions`: an object (not `null`, not an array), then each boolean, then the mode, the pair that cannot be
 * given together, and the filter, each named as Node names it. A key given as `undefined` is not the default: it is not a
 * boolean, as in Node.
 */
export function validateCpOptions (options: unknown): ResolvedCpOptions {
  if (options === undefined) return { ...DEFAULTS, mode: 0 }
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
  const given = { ...DEFAULTS, ...options } as Record<string, unknown>
  for (const name of BOOLEANS) {
    if (typeof given[name] !== 'boolean') throw invalidOption(name, 'of type boolean', given[name])
  }
  const mode = copyMode(given.mode)
  if (given.dereference === true && given.verbatimSymlinks === true) {
    throw codedError(TypeError, 'ERR_INCOMPATIBLE_OPTION_PAIR', 'Option "dereference" cannot be used in combination with option "verbatimSymlinks"')
  }
  if (given.filter !== undefined && typeof given.filter !== 'function') throw invalidOption('filter', 'of type function', given.filter)
  return { ...(given as unknown as ResolvedCpOptions), mode }
}

const ERRNOS: Readonly<Record<string, number>> = { EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22 }

/**
 * The `SystemError` a refused copy raises: `code` is the ERR_FS_* name and `errno` the positive number it reports, the
 * message `<title>: cp returned <errno name> (<detail>) <path>`, and `info` carries the same in Node's own shape.
 */
export function cpError (code: string, title: string, errnoName: string, detail: string, path: string): Error {
  const errno = ERRNOS[errnoName]
  const info = { message: detail, path, syscall: 'cp', errno, code: errnoName }
  const error = Object.assign(new Error(`${title}: cp returned ${errnoName} (${detail}) ${path}`), { code, info, errno, syscall: 'cp', path })
  Object.defineProperty(error, 'name', { value: 'SystemError', writable: true, configurable: true })
  return error
}

/** The refusal of a copy of a folder into a folder of its own. */
export function intoSelfError (from: string, to: string): Error {
  return cpError('ERR_FS_CP_EINVAL', 'Invalid src or dest', 'EINVAL', `cannot copy ${from} to a subdirectory of self ${to}`, to)
}

export function samePathError (to: string): Error {
  return cpError('ERR_FS_CP_EINVAL', 'Invalid src or dest', 'EINVAL', 'src and dest cannot be the same', to)
}

export function dirToNonDirError (from: string, to: string): Error {
  return cpError('ERR_FS_CP_DIR_TO_NON_DIR', 'Cannot overwrite non-directory with directory', 'EISDIR', `cannot overwrite non-directory ${to} with directory ${from}`, to)
}

export function nonDirToDirError (from: string, to: string): Error {
  return cpError('ERR_FS_CP_NON_DIR_TO_DIR', 'Cannot overwrite directory with non-directory', 'ENOTDIR', `cannot overwrite directory ${to} with non-directory ${from}`, to)
}

export function existsError (to: string): Error {
  return cpError('ERR_FS_CP_EEXIST', 'Target already exists', 'EEXIST', `${to} already exists`, to)
}

/** `path` as an absolute guest path: a relative one is read against the app's root, not against the directory `process.chdir` set, so a `cp` after a `chdir` compares its two paths from the root (the fs README says so). */
export function guestResolve (...segments: string[]): string {
  return resolve(workingDirectory(), ...segments)
}

/** Whether `dest` lies at or inside `src`, comparing the paths' parts as text, as Node does (`isSrcSubdir`). */
export function isSrcSubdir (src: string, dest: string): boolean {
  const parts = (path: string): string[] => guestResolve(path).split('/').filter(Boolean)
  const destParts = parts(dest)
  return parts(src).every((part, index) => destParts[index] === part)
}

/** A link's target as `cp` stores it: kept as written when `verbatim` or already absolute, else resolved against the folder of the link it was read from. */
export function linkTarget (target: string, from: string, verbatim: boolean): string {
  if (verbatim || isAbsolute(target)) return target
  return guestResolve(dirname(from), target)
}
