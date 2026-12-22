// What `Module`'s resolution statics are made of: the file helper over the app's own fs, the test for a builtin id, and the
// install of `_findPath`, `_resolveFilename`, `_resolveLookupPaths`, `_nodeModulePaths`, `_initPaths`, `_pathCache`,
// `globalPaths`, `_stat`, `_readPackage` and `findPackageJSON` on a `Module` class. The algorithm itself is
// module-resolution.ts; this file is its seam to the rest of the shim.

import { SHIM_MODULE_MAP } from '../module-map.js'
import { readFileSync, realpathSync, statSync } from '../fs/fs.js'
import { hasOrivon } from '../orivon-global.js'
import { hasBuiltin } from './cjs-builtins.js'
import {
  findPackageJson, findPath, initPaths, nodeModulePaths, resolveFilename, resolveLookupPaths,
  type ModuleLike, type ModuleStatics, type ResolutionEnv
} from './module-resolution.js'
import { readPackage, type PackageConfig, type ResolveFs } from './module-package-json.js'

/** Error codes of a path that is not there, or not reachable: Node's `internalModuleStat` and file reads count each as "nothing". */
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP', 'ENAMETOOLONG', 'EISDIR'])

function codeOf (error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code
}

/** Whether a call failed only because the path is not a readable file or folder of the app's own. */
function isAbsent (error: unknown): boolean {
  const code = codeOf(error)
  return code !== undefined && ABSENT.has(code)
}

/**
 * The text of the file `statByReading` read last, with its path. A page with no synchronous channel finds a file by reading it,
 * and the load that follows takes that text (`takeProbed`) instead of reading the file again.
 */
let probed: { path: string, text: string } | undefined

/** What the last probe of `path` read, once; undefined when the last probe was of another file or has been taken. */
export function takeProbed (path: string): string | undefined {
  const held = probed
  probed = undefined
  return held !== undefined && held.path === path ? held.text : undefined
}

/** A page with no synchronous channel can still read a file: a read that works is a file, and one that fails EISDIR is a folder. */
function statByReading (path: string, isLoaded: ((path: string) => boolean) | undefined): number {
  // A file a module was loaded from is a file: there is nothing to read to learn it, which is the one cost a spelling of an already loaded file would have.
  if (isLoaded?.(path) === true) return 0
  try {
    probed = { path, text: readFileSync(path, 'utf8') as string }
    return 0
  } catch (error) {
    if (codeOf(error) === 'EISDIR') return 1
    if (isAbsent(error)) return -2
    throw error
  }
}

/** The app's own fs, as resolution reads it; `isLoaded` says which file names a module has been loaded from, so a page without a synchronous channel does not read them to find them. */
export function makeShimResolveFs (isLoaded?: (path: string) => boolean): ResolveFs {
  return {
    stat (path) {
      try {
        const stats = statSync(path, { throwIfNoEntry: false })
        if (stats === undefined) return -2
        return stats.isDirectory() ? 1 : 0
      } catch (error) {
        if (codeOf(error) === 'ERR_ORIVON_FS_SYNC_UNSUPPORTED') return statByReading(path, isLoaded)
        if (isAbsent(error)) return -2
        throw error
      }
    },
    readText (path) {
      if (probed?.path === path) return probed.text
      try {
        return readFileSync(path, 'utf8') as string
      } catch (error) {
        if (isAbsent(error)) return undefined
        throw error
      }
    },
    realpath (path) {
      try {
        return realpathSync(path) as string
      } catch {
        return path
      }
    },
    noFolder: hasNoFolder
  }
}

/**
 * Whether a failure of the app's own fs says it has no folder to search: there is no `orivon` at all, or this is a Worker of an app
 * that is not cross-origin isolated, whose synchronous read refuses by name (a `stat` there falls back to that read).
 */
function hasNoFolder (error: unknown): boolean {
  if (!hasOrivon()) return true
  const refusal = error as { name?: unknown, api?: unknown, reason?: unknown } | null
  return refusal?.name === 'OrivonShimError' && refusal.api === 'orivon.fs.readFileSync' && refusal.reason === 'not-applicable'
}

export const shimResolveFs: ResolveFs = makeShimResolveFs()

const MAPPED = new Map(SHIM_MODULE_MAP.map((entry) => [entry.specifier, entry.prefixOnly === true] as const))

/** Node's `canBeRequiredWithoutScheme`: a builtin that `require` takes by its bare name (the ones only `node:` names are left out). */
export function canBeRequiredWithoutScheme (id: string): boolean {
  if (id.startsWith('node:')) return false
  const prefixOnly = MAPPED.get(id)
  return prefixOnly === undefined ? hasBuiltin(id) : !prefixOnly
}

/** Node's `normalizeRequirableId`, as a yes or no: `require(request)` names a builtin of this package, with `node:` or without. */
export function isBuiltinRequest (request: string): boolean {
  if (request.startsWith('node:')) {
    const id = request.slice(5)
    return MAPPED.has(id) || hasBuiltin(id)
  }
  return canBeRequiredWithoutScheme(request)
}

/** A request for a native addon: its `.node` file is a WebAssembly build fetched by its address (addon/), so it is never looked for in the app's fs. */
export function isAddonRequest (request: string): boolean {
  return request.endsWith('.node')
}

const experimentalWarned = new Set<string>()

function emitExperimentalWarning (feature: string): void {
  if (experimentalWarned.has(feature)) return
  experimentalWarned.add(feature)
  ;(globalThis as unknown as { process: { emitWarning: (message: string, type: string) => void } }).process.emitWarning(`${feature} is an experimental feature and might change at any time`, 'ExperimentalWarning')
}

/** What a `Module` class has to offer the installer: a constructor for the throwaway parents resolution makes, and `_extensions`, which another file fills. */
export interface ResolutionTarget {
  _extensions?: Record<string, unknown>
}

export interface InstallOptions {
  readonly fs?: ResolveFs
  readonly isBuiltin?: (request: string) => boolean
  readonly canBeRequiredWithoutScheme?: (id: string) => boolean
  /** Which requests are answered as written, with no file looked for; the shim's `Module` passes `isAddonRequest`. */
  readonly answeredAsWritten?: (request: string) => boolean
  /** Which file names a module has been loaded from; the shim's `Module` passes a look in `Module._cache`. */
  readonly isLoaded?: (filename: string) => boolean
}

/**
 * Puts the resolution statics on `Module` and runs `_initPaths` once, as Node's startup does. Each static is a plain
 * assignment, so a library may replace it, and every call inside resolution goes through `Module`, so the replacement is the
 * one that runs. `_stat` and `_readPackage` are accessors that warn on assignment, as in Node.
 */
export function installResolution (Module: Function & ResolutionTarget, options: InstallOptions = {}): ResolutionEnv {
  const statics = Module as unknown as ModuleStatics & { findPackageJSON: (specifier?: unknown, base?: unknown) => string | undefined }
  const fs = options.fs ?? (options.isLoaded === undefined ? shimResolveFs : makeShimResolveFs(options.isLoaded))
  const env: ResolutionEnv = {
    fs,
    module: statics,
    createModule: (id, parent) => new (Module as unknown as new (id: string, parent: ModuleLike | null) => ModuleLike)(id, parent),
    isBuiltin: options.isBuiltin ?? isBuiltinRequest,
    canBeRequiredWithoutScheme: options.canBeRequiredWithoutScheme ?? canBeRequiredWithoutScheme,
    ...(options.answeredAsWritten === undefined ? {} : { answeredAsWritten: options.answeredAsWritten })
  }
  let stat = (filename: string): number => fs.stat(filename)
  let readPackageOf = (requestPath: string): PackageConfig => readPackage(fs, `${requestPath.replace(/\/+$/, '')}/package.json`)
  statics._pathCache = Object.create(null) as Record<string, string>
  statics.globalPaths = []
  statics._nodeModulePaths = function (from: string): string[] { return nodeModulePaths(from) }
  statics._resolveLookupPaths = function (request: string, parent?: ModuleLike | null): string[] | null { return resolveLookupPaths(env, request, parent) }
  statics._findPath = function (request: string, paths: readonly string[] | null | undefined, isMain: boolean, ...rest: [conditions?: ReadonlySet<string>]): string | false {
    probed = undefined
    return findPath(env, request, paths, isMain, ...rest)
  }
  statics._resolveFilename = function (request: string, parent?: ModuleLike | null, isMain?: boolean, resolveOptions?: unknown): string {
    probed = undefined
    return resolveFilename(env, request, parent, isMain, resolveOptions)
  }
  ;(statics as unknown as { _initPaths: () => void })._initPaths = function (): void { initPaths(env) }
  Object.defineProperty(Module, '_stat', {
    get () { return stat },
    set (replacement: (filename: string) => number) {
      emitExperimentalWarning('Module._stat')
      stat = replacement
      return true
    },
    configurable: true
  })
  Object.defineProperty(Module, '_readPackage', {
    get () { return readPackageOf },
    set (replacement: (requestPath: string) => PackageConfig) {
      emitExperimentalWarning('Module._readPackage')
      readPackageOf = replacement
      return true
    },
    configurable: true
  })
  const findPackageJSON = function (): string | undefined {
    // eslint-disable-next-line prefer-rest-params
    return findPackageJson(env, Array.prototype.slice.call(arguments))
  }
  // Written out, so a build that renames a local does not rename the function.
  Object.defineProperty(findPackageJSON, 'name', { value: 'findPackageJSON', configurable: true })
  Object.defineProperty(findPackageJSON, 'length', { value: 1, configurable: true })
  statics.findPackageJSON = findPackageJSON
  ;(statics as unknown as { _initPaths: () => void })._initPaths()
  return env
}
