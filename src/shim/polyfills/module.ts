// `module` module target: the default export is `Module` itself, as in Node, so `require('module') === require('module').Module`
// and a function an app assigns to one of its members is the one every later `require` goes through. The class is
// module-class.ts, the order a request is answered in module-load.ts, where it is looked for module-resolve.ts, and the
// seams module customisation hooks and source maps plug into module-hooks.ts. This file puts them together.
//
// Four groups, one name per line in each of the imports, the named exports and the statics of `Module`, so the changes
// of one group never touch the lines of another: a member of a group that is not built yet is imported from
// generated/module.ts, whose stand-in refuses by name when called.

import { SHIM_MODULE_MAP } from '../module-map.js'
import { registerBuiltin } from './cjs-builtins.js'
import { Module } from './module-class.js'

// lane a
import {
  _load,
  _preloadModules,
  createRequire,
  deprecated as _debug,
  extensionHandlers,
  runMain
} from './module-load.js'

// lane b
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

// lane c
import {
  constants,
  enableCompileCache,
  flushCompileCache,
  getCompileCacheDir
} from './module-compile-cache.js'
import {
  findSourceMap
} from './module-find-source-map.js'
import {
  SourceMap
} from './module-source-map.js'
import {
  getSourceMapsSupport,
  setSourceMapsSupport
} from './module-source-maps.js'

// lane d
import {
  register,
  registerHooks,
  syncBuiltinESMExports
} from './module-customization.js'
import { stripTypeScriptTypes } from './module-typescript.js'

export const builtinModules: readonly string[] = [...new Set(SHIM_MODULE_MAP.map((entry) => entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier))]

export function isBuiltin (name: string): boolean {
  return builtinModules.includes(name) || builtinModules.includes(name.replace(/^node:/, ''))
}

// lane a
export const _cache = Module._cache
export const _extensions = Module._extensions
export {
  Module,
  _debug,
  _load,
  _preloadModules,
  createRequire,
  runMain
}

// lane b
export {
  _findPath,
  _initPaths,
  _nodeModulePaths,
  _pathCache,
  _resolveFilename,
  _resolveLookupPaths,
  findPackageJSON,
  globalPaths
}

// lane c
export {
  SourceMap,
  constants,
  enableCompileCache,
  findSourceMap,
  flushCompileCache,
  getCompileCacheDir,
  getSourceMapsSupport,
  setSourceMapsSupport
}

// lane d
export {
  register,
  registerHooks,
  stripTypeScriptTypes,
  syncBuiltinESMExports
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/module.js'

Object.assign(Module._extensions, extensionHandlers)

Object.assign(Module, {
  // lane a
  _debug,
  _load,
  _preloadModules,
  builtinModules,
  createRequire,
  isBuiltin,
  runMain,

  // lane b
  _findPath,
  _initPaths,
  _nodeModulePaths,
  _pathCache,
  _resolveFilename,
  _resolveLookupPaths,
  findPackageJSON,
  globalPaths,

  // lane c
  SourceMap,
  constants,
  enableCompileCache,
  findSourceMap,
  flushCompileCache,
  getCompileCacheDir,
  getSourceMapsSupport,
  setSourceMapsSupport,

  // lane d
  register,
  registerHooks,
  stripTypeScriptTypes,
  syncBuiltinESMExports
})

registerBuiltin('module', Module)

export default Module
