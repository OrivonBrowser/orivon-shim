// `require` as the code around the runtime sees it: the table of modules behind `RuntimeApi.require`, which the
// stubs of every bundle call, and the page's global `require` over that same table, for a page script whose
// `require` argument its build could not read.
//
// The table holds what the runtime puts in it: `electron` under each of its specifiers, and every built-in the
// shared-runtime script carries, each given to `RuntimeApi.define` by the script, never imported here. A built-in is
// defined by its bare name (`fs`), which answers `node:fs` too; one Node offers only with the prefix (`node:sqlite`)
// is defined with it, so the bare name stays free for the npm package of that name.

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
