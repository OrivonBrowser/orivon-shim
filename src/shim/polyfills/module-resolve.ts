// Where a `require` request is looked for: Node 24's resolution, put on `Module` as Node's own function names
// (`_resolveFilename`, `_findPath`, `_resolveLookupPaths`, `_nodeModulePaths`, `_initPaths`, `_pathCache`, `globalPaths`,
// `_stat`, `_readPackage`, `findPackageJSON`). The algorithm is module-resolution.ts and module-esm-resolve.ts, the reader of
// `package.json` module-package-json.ts and the seam to the app's own fs module-resolve-statics.ts; this file installs them
// on the class and keeps the two rules that are this package's.
//
// What is looked for is the app's own folder: a `node_modules` folder is found there when something wrote a package into it
// at run time, and nothing outside it is searched. A request for a `.node` file is answered as written (an addon is a
// WebAssembly build fetched by its address, addon/), and a file a module was loaded from is not looked for again by a page
// that can only find files by reading them.

import { readFileSync } from '../fs/fs.js'
import { Module } from './module-class.js'
import { installResolution, isAddonRequest, takeProbed } from './module-resolve-statics.js'

installResolution(Module, {
  answeredAsWritten: isAddonRequest,
  isLoaded: (filename) => Module._cache[filename] !== undefined
})

export const { _findPath, _initPaths, _nodeModulePaths, _resolveFilename, _resolveLookupPaths } = Module
export const _pathCache = Module._pathCache as Record<string, string>
export const globalPaths = Module.globalPaths as string[]
export const findPackageJSON = Module.findPackageJSON as (specifier?: unknown, base?: unknown) => string | undefined

/** The text of `filename` for the load that follows its resolution: what the probe that found it read, once, else a read of the file. */
export function readSource (filename: string): string {
  return takeProbed(filename) ?? readFileSync(filename, 'utf8') as string
}
