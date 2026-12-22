// `module` module target: the default export is `Module` itself, as in Node, so `require('module') === require('module').Module`
// and a function an app assigns to one of its members is the one every later `require` goes through. The class is
// module-class.ts, the order a request is answered in module-load.ts, where it is looked for module-resolve.ts, and the
// seams module customisation hooks and source maps plug into module-hooks.ts. This file puts them together, one name per
// line in the imports, the named exports and the statics of `Module`; a member this package has not built is imported
// from generated/module.ts, whose stand-in refuses by name when called.

import { SHIM_MODULE_MAP } from '../module-map.js'
import { registerBuiltin } from './cjs-builtins.js'
import { Module } from './module-class.js'
import {
  constants,
  enableCompileCache,
  flushCompileCache,
  getCompileCacheDir
} from './module-compile-cache.js'
import {
  registerHooks,
  syncBuiltinESMExports
} from './module-customization.js'
import { findSourceMap } from './module-find-source-map.js'
import { IMPORT_FROM_BUNDLE, importFromBundle, register } from './module-import.js'
import { rewriteDynamicImports, transformModule } from './module-esm-transform.js'
import {
  _load,
  _preloadModules,
  createRequire,
  deprecated as _debug,
  extensionHandlers,
  runMain
} from './module-load.js'
import {
  _findPath,
  _initPaths,
  _nodeModulePaths,
  _pathCache,
  _resolveFilename,
  _resolveLookupPaths,
  findPackageJSON,
  globalPaths
} from './module-resolve.js'
import { SourceMap } from './module-source-map.js'
import {
  getSourceMapsSupport,
  setSourceMapsSupport
} from './module-source-maps.js'
import { stripTypeScriptTypes } from './module-typescript.js'
import { pinNames } from '../pin-names.js'

export const builtinModules: readonly string[] = [...new Set(SHIM_MODULE_MAP.map((entry) => entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier))]

export function isBuiltin (name: string): boolean {
  return builtinModules.includes(name) || builtinModules.includes(name.replace(/^node:/, ''))
}

export const _cache = Module._cache
export const _extensions = Module._extensions
export {
  Module,
  SourceMap,
  _debug,
  _findPath,
  _initPaths,
  _load,
  _nodeModulePaths,
  _pathCache,
  _preloadModules,
  _resolveFilename,
  _resolveLookupPaths,
  constants,
  createRequire,
  enableCompileCache,
  findPackageJSON,
  findSourceMap,
  flushCompileCache,
  getCompileCacheDir,
  getSourceMapsSupport,
  globalPaths,
  register,
  registerHooks,
  runMain,
  setSourceMapsSupport,
  stripTypeScriptTypes,
  syncBuiltinESMExports
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/module.js'

Object.assign(Module._extensions, extensionHandlers)

Object.assign(Module, {
  _debug,
  _findPath,
  _initPaths,
  _load,
  _nodeModulePaths,
  _pathCache,
  _preloadModules,
  _resolveFilename,
  _resolveLookupPaths,
  SourceMap,
  builtinModules,
  constants,
  createRequire,
  enableCompileCache,
  findPackageJSON,
  findSourceMap,
  flushCompileCache,
  getCompileCacheDir,
  getSourceMapsSupport,
  globalPaths,
  isBuiltin,
  register,
  registerHooks,
  runMain,
  setSourceMapsSupport,
  stripTypeScriptTypes,
  syncBuiltinESMExports
})

// What the bundler's rewrite of a non-literal `import()` calls (bundler/runtime-imports.ts), by a symbol so that
// `module` shows Node's names alone.
// orivon:locked-global -- the `module` builtin this file defines, never a page global
Object.defineProperty(Module, IMPORT_FROM_BUNDLE, { value: importFromBundle })
// The rewrite of a module's text, which `shim-electron` links the modules of its own pages with (esm-link.ts).
Object.defineProperty(Module, Symbol.for('orivon.module.transform'), { value: { transform: transformModule, rewriteDynamicImports } })

registerBuiltin('module', Module)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(Module, {
  SourceMap: 'SourceMap',
  '_extensions..js': 'js',
  '_extensions..json': 'json',
  '_extensions..node': 'node',
  _load: '_load',
  _preloadModules: '_preloadModules',
  _readPackage: '_readPackage',
  _stat: 'stat',
  createRequire: 'createRequire',
  enableCompileCache: 'enableCompileCache',
  findSourceMap: 'findSourceMap',
  flushCompileCache: 'flushCompileCache',
  getCompileCacheDir: 'getCompileCacheDir',
  getSourceMapsSupport: 'getSourceMapsSupport',
  isBuiltin: 'isBuiltin',
  register: 'register',
  registerHooks: 'registerHooks',
  runMain: 'executeUserEntryPoint',
  setSourceMapsSupport: 'setSourceMapsSupport',
  stripTypeScriptTypes: 'stripTypeScriptTypes',
  syncBuiltinESMExports: 'syncBuiltinESMExports'
})
