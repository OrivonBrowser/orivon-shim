// The compile cache of `module` (`enableCompileCache`, `getCompileCacheDir`, `flushCompileCache`) and the `constants` that
// name its status. Node keeps compiled code on disk for the files it loads; a page has no code cache an app can switch on,
// so every call answers as Node does when the cache is off (`NODE_DISABLE_COMPILE_CACHE`): `enableCompileCache` reports
// `DISABLED`, there is no directory, and a flush has nothing to write. The arguments are checked as Node checks them.

import { codedError } from '../node-errors.js'

/** What Node's status codes are called, and their values. */
export interface CompileCacheStatus {
  readonly FAILED: 0
  readonly ENABLED: 1
  readonly ALREADY_ENABLED: 2
  readonly DISABLED: 3
}

const compileCacheStatus: CompileCacheStatus = Object.freeze({ __proto__: null, FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 } as const as CompileCacheStatus)

/** `module.constants`: a frozen object with no prototype, holding the frozen `compileCacheStatus`. */
export const constants: { readonly compileCacheStatus: CompileCacheStatus } = Object.freeze({ __proto__: null, compileCacheStatus } as { readonly compileCacheStatus: CompileCacheStatus })

/** What `enableCompileCache` answers: the status, and the reason when there is one. */
export interface CompileCacheResult {
  status: number
  message?: string
  directory?: string
}

/** Node's check of an argument, thrown by the engine's own code: the message names the parameter and no more. */
function badArgument (message: string): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', message)
}

/** Asks for a compile cache in `cacheDir`; a page keeps none, so the answer is always `DISABLED`. */
export function enableCompileCache (cacheDir?: string): CompileCacheResult {
  if (cacheDir !== undefined && typeof cacheDir !== 'string') throw badArgument('cacheDir should be a string')
  return { status: compileCacheStatus.DISABLED, message: 'A page keeps no compile cache' }
}

/** The directory of the compile cache when it is on: a page has none, so never a directory. */
export function getCompileCacheDir (): string | undefined {
  return undefined
}

/** Writes the cache out to disk; a page has no cache to write. The one argument is `keepDeserializedCache`, a boolean. */
export function flushCompileCache (...args: [keepDeserializedCache?: boolean]): void {
  if (args.length > 0 && args[0] !== undefined && typeof args[0] !== 'boolean') throw badArgument('keepDeserializedCache should be a boolean')
}
