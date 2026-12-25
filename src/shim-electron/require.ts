// `require` as the code around the runtime sees it: the table of modules behind `RuntimeApi.require`, which the
// stubs of every bundle call, and the page's global `require` over that same table, for a page script whose
// `require` argument its build could not read.
//
// The table holds what the runtime puts in it: `electron` under each of its specifiers, and every built-in the
// shared-runtime script carries, each given to `RuntimeApi.define` by the script, never imported here. A built-in is
// defined by its bare name (`fs`), which answers `node:fs` too; one Node offers only with the prefix (`node:sqlite`)
// is defined with it, so the bare name stays free for the npm package of that name.
//
// `require.resolve` is the second half: `createResolver` answers it for a module that knows the folder it stands in.

import { refuse, type ElectronShimError } from './errors.js'
import type { RealmGlobal, RuntimeApi } from './seams.js'

/** The modules `require` answers from. Each member is a plain function, so it can be handed on alone. */
export interface ModuleTable {
  /** The module defined under `specifier`, or under its bare name for a `node:` specifier. Anything else throws `moduleNotFound`. */
  require (specifier: string): unknown
  /** Puts `exports` under `specifier`, replacing what was there. */
  define (specifier: string, exports: unknown): void
  has (specifier: string): boolean
}

export function createModuleTable (): ModuleTable {
  const modules = new Map<string, unknown>()
  const keyOf = (specifier: string): string | undefined => {
    if (modules.has(specifier)) return specifier
    const bare = specifier.startsWith('node:') ? specifier.slice('node:'.length) : undefined
    return bare !== undefined && modules.has(bare) ? bare : undefined
  }
  return {
    require: (specifier) => {
      const key = keyOf(specifier)
      if (key === undefined) throw moduleNotFound(specifier)
      return modules.get(key)
    },
    define: (specifier, exports) => { modules.set(specifier, exports) },
    has: (specifier) => keyOf(specifier) !== undefined
  }
}

/**
 * What `require` throws for a specifier it has no module for. Its `code` is Node's, `MODULE_NOT_FOUND`, which code
 * that requires an optional package checks for. A tab has no files to resolve a path or a package from: the build
 * bundles the app's own files and packages into the scripts that require them, and only the built-ins and
 * `electron` are left for this table.
 */
export function moduleNotFound (specifier: string): ElectronShimError & { readonly code: 'MODULE_NOT_FOUND' } {
  const error = refuse(`require('${specifier}')`, 'unimplemented',
    `Cannot find module '${specifier}'. In an Orivon tab, require answers the Node built-in modules this runtime ` +
      'carries and `electron`; the build bundles the app\'s own files and packages into the scripts that require them.')
  return Object.assign(error, { code: 'MODULE_NOT_FOUND' as const })
}

/**
 * Makes the runtime's `require` the page's global `require`: the same function, so a page script and a bundle get
 * the same modules. A plain assignment, which the page may replace. The boot installs it for a page whose code calls
 * `require` itself, as a page of an Electron window with Node integration does.
 */
export function installPageRequire (global: RealmGlobal, runtime: Pick<RuntimeApi, 'require'>): void {
  global.require = runtime.require
}

// ---- require.resolve

/** Whether the app's source tree holds a file at this absolute path, as far as the page can tell. */
export type SourceFiles = (path: string) => boolean

/** What Node tries after a request, in its order: the file as named, the extensions, then a folder's index. */
const SUFFIXES = ['', '.js', '.json', '.node', '/index.js', '/index.json', '/index.node'] as const

/** A request Node reads as a path and not as a package: `.`, `..`, or one that starts `./`, `../` or `/`. */
function isPath (request: string): boolean {
  return request === '.' || request === '..' || request.startsWith('./') || request.startsWith('../') || request.startsWith('/')
}

/** `request` placed in `folder`, as an absolute POSIX path with its `.` and `..` segments folded; a request that starts `/` ignores the folder. */
export function placeIn (folder: string, request: string): string {
  const parts: string[] = []
  for (const part of (request.startsWith('/') ? request : `${folder}/${request}`).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

function resolveNotFound (request: string, detail: string): ElectronShimError & { readonly code: 'MODULE_NOT_FOUND' } {
  const error = refuse(`require.resolve('${request}')`, 'unimplemented',
    `Cannot find module '${request}'\n${detail} In an Orivon tab, require.resolve answers a Node built-in module by its name, ` +
      "and a path to a file of the app's source tree that the page can name: a file the build names as one of the app's own, or a file the app packed.")
  return Object.assign(error, { code: 'MODULE_NOT_FOUND' as const, requireStack: [] as string[] })
}

/**
 * `require.resolve`, for the code of a module that stands in `folder`, as the build gives it. A built-in answers the name it was asked for. A relative request answers the absolute path of the file it
 * names from `folder`, and an absolute one the path itself, each only where `isFile` says the source tree holds a file
 * there (after the suffixes Node tries); the answer is never a path nothing is at. A package name, a request of a
 * relative path with no `folder`, and anything the tree lacks throw `MODULE_NOT_FOUND`: a tab has no `node_modules` to
 * search, the build having bundled the packages the code requires.
 */
export function createResolver (table: Pick<ModuleTable, 'has'>, isFile: SourceFiles): (folder: string | undefined) => (request: string) => string {
  return (folder) => (request) => {
    if (typeof request !== 'string') {
      throw Object.assign(new TypeError(`The "request" argument must be of type string. Received ${request === null ? 'null' : typeof request}`), { code: 'ERR_INVALID_ARG_TYPE' })
    }
    if (table.has(request)) return request
    if (!isPath(request)) throw resolveNotFound(request, 'A package is not searched for: the build bundles the packages the code requires.')
    if (folder === undefined && !request.startsWith('/')) throw resolveNotFound(request, "The page's own `require` does not know which folder a script stands in.")
    const target = placeIn(folder ?? '/', request)
    for (const suffix of SUFFIXES) {
      if (isFile(`${target}${suffix}`)) return `${target}${suffix}`
    }
    throw resolveNotFound(request, `No file of the source tree is at ${target}.`)
  }
}
