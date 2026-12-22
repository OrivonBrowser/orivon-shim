// `Module`, Node's CommonJS module class: one instance per file a `require` loads, holding its `exports`, its place
// in the tree of requirers and the `load`, `require` and `_compile` that run it. It is a constructor function, as
// Node's is (`Module.call(this, id, parent)` works, which libraries that inherit from it rely on), and its static
// members (`_load`, `_resolveFilename`, `_extensions`, ...) are assigned by module.ts, so a function an app replaces
// there is what every later call goes through. What a file's text becomes is cjs-loader.ts; the order a request is
// answered in is module-load.ts; where a request is looked for is module-resolve.ts.

import { basename, dirname } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { invalidValue } from '../fs/arguments.js'
import { codedError } from '../node-errors.js'
import { carried } from './module-carry.js'
import { compileWrapper, makeRequire, stripBOM, type CjsRequire } from './cjs-loader.js'
import { compileImports, observeLoad } from './module-hooks.js'
import { debuglog } from './util.js'

export interface ResolveOptions {
  paths?: string[]
  conditions?: Set<string>
}

/** What `Module._extensions` holds per extension: called with the module and the file's name, its `this` the table. */
export type ExtensionHandler = (module: Module, filename: string) => unknown

/** A module as a `require` makes it. `paths` is set by `load`, or by whoever builds a module to require from. */
export interface Module {
  id: string
  path: string
  exports: unknown
  filename: string | null
  loaded: boolean
  children: Module[]
  paths?: string[]
  /** The module that first required this one, which is why it is not always the one that required it last. */
  parent: Module | null | undefined
  readonly isPreloading: boolean
  load (filename: string): void
  require (id: string): unknown
  _compile (content: string, filename: string, format?: string): unknown
}

export interface ModuleConstructor {
  new (id?: string, parent?: Module | null): Module
  readonly prototype: Module
  /** Every loaded module by its file name; deleting an entry makes the next `require` of the file read it again. */
  _cache: Record<string, Module | undefined>
  _extensions: Record<string, ExtensionHandler | undefined>
  _load (request: string, parent?: Module | null, isMain?: boolean): unknown
  _resolveFilename (request: string, parent?: Module | null, isMain?: boolean, options?: ResolveOptions): string
  _resolveLookupPaths (request: string, parent?: Module | null): string[] | null
  _nodeModulePaths (from: string): string[]
  _findPath (request: string, paths: readonly string[] | null | undefined, isMain?: boolean): string | false
  _initPaths (): void
  wrap: (script: string) => string
  wrapper: string[]
  Module: ModuleConstructor
  /** Every other member of Node's `module`, typed where it is built. */
  [name: string]: unknown
}

/** What the loader as a whole knows that an instance reads: whether a `_preloadModules` run is in progress. */
export const loaderState = { preloading: false }

export const debug = debuglog('module')

/** The module that first required each one: `parent` is an accessor, as in Node, so it can be told apart from a field an app sets. */
const firstParents = new WeakMap<object, Module | null | undefined>()

/** `child` is added to `parent`'s `children`, once when `scan` is true. */
export function updateChildren (parent: Module | null | undefined, child: Module, scan: boolean): void {
  const children = parent?.children
  if (children !== undefined && !(scan && children.includes(child))) children.push(child)
}

export const Module = function Module (this: Module, id = '', parent?: Module | null): void {
  this.id = id
  this.path = dirname(id)
  this.exports = {}
  firstParents.set(this, parent)
  updateChildren(parent, this, false)
  this.filename = null
  this.loaded = false
  this.children = []
} as unknown as ModuleConstructor

// A bundler may rename the function above; Node's is named Module.
Object.defineProperty(Module, 'name', { value: 'Module' })
Module.Module = Module
Module._cache = Object.create(null) as ModuleConstructor['_cache']
Module._extensions = Object.create(null) as ModuleConstructor['_extensions']

const prototype = Module.prototype

Object.defineProperty(prototype, 'isPreloading', { get (): boolean { return loaderState.preloading } })

Object.defineProperty(prototype, 'parent', {
  get (this: Module): Module | null | undefined { return firstParents.get(this) },
  set (this: Module, value: Module | null | undefined) { firstParents.set(this, value) }
})

/** The longest extension of `filename` that `Module._extensions` has a handler for (`.test.js` before `.js`), `.js` if none. */
export function findLongestRegisteredExtension (filename: string): string {
  const name = basename(filename)
  let index = name.indexOf('.')
  while (index !== -1) {
    if (index !== 0) {
      const extension = name.slice(index)
      if (Module._extensions[extension]) return extension
    }
    index = name.indexOf('.', index + 1)
  }
  return '.js'
}

/** What Node's loader throws when it is used in a way it never expects: loading a module twice. */
function internalAssertion (): Error {
  return codedError(Error, 'ERR_INTERNAL_ASSERTION',
    'This is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n')
}

prototype.load = function (this: Module, filename: string): void {
  debug('load %j for module %j', filename, this.id)
  if (this.loaded) throw internalAssertion()
  this.filename ??= filename
  this.paths ??= Module._nodeModulePaths(dirname(filename))
  const handler = Module._extensions[findLongestRegisteredExtension(filename)]
  if (typeof handler !== 'function') throw new TypeError('Module._extensions[extension] is not a function')
  Reflect.apply(handler, Module._extensions, [this, filename])
  this.loaded = true
}

prototype.require = function (this: Module, id: string): unknown {
  if (typeof id !== 'string') throw invalidArgType('id', 'of type string', id)
  if (id === '') throw invalidValue('id', id, 'must be a non-empty string')
  return Module._load(id, this, false)
}

/** Whether an app has replaced `Module.wrap` or written into `Module.wrapper`, which makes a file's text go through them. */
const wrapState = {
  patched: false,
  wrap: (script: string): string => Module.wrapper[0] + script + Module.wrapper[1],
  wrapper: new Proxy([
    '(function (exports, require, module, __filename, __dirname) { ',
    '\n});'
  ], {
    set (array, property, value, receiver): boolean {
      wrapState.patched = true
      return Reflect.set(array, property, value, receiver)
    },
    defineProperty (array, property, descriptor): boolean {
      wrapState.patched = true
      // orivon:locked-global -- the object is the module.wrapper array that the proxy stands in front of, not a page global
      return Reflect.defineProperty(array, property, descriptor)
    }
  })
}

Object.defineProperty(Module, 'wrap', {
  get (): (script: string) => string { return wrapState.wrap },
  set (value: (script: string) => string) {
    wrapState.patched = true
    wrapState.wrap = value
  }
})

Object.defineProperty(Module, 'wrapper', {
  get (): string[] { return wrapState.wrapper },
  set (value: string[]) {
    wrapState.patched = true
    wrapState.wrapper = value
  }
})

/** `require()` of an ES module: its namespace is the module's `exports`. */
function requireModule (module: Module, content: string, filename: string): unknown {
  if (compileImports.requireEsm === undefined) {
    throw refuseShim('module.require', 'not-applicable', `require('${filename}') is an ES module, which the loader of \`module\` evaluates: nothing here has loaded it`)
  }
  observeLoad(filename, content)
  module.exports = compileImports.requireEsm(content, filename)
  return undefined
}

prototype._compile = function (this: Module, content: string, filename: string, format?: string): unknown {
  if (format === 'module') return requireModule(this, content, filename)
  observeLoad(filename, content)
  // A text that a replaced `Module.wrap` builds goes to the engine as it is, its `import()` with it.
  const rewritten = wrapState.patched ? undefined : compileImports.rewrite?.(stripBOM(content))
  let compiled: (...args: unknown[]) => unknown
  try {
    compiled = compileWrapper(filename, carried(rewritten ?? content), wrapState.patched ? Module.wrap(content) : undefined, rewritten === undefined ? [] : ['__ovImport'])
  } catch (error) {
    // As in Node, a `.js` file whose package names no type is an ES module when only its syntax says so.
    if (error instanceof SyntaxError && !filename.endsWith('.cjs') && compileImports.isModule?.(content) === true) return requireModule(this, content, filename)
    throw error
  }
  const require: CjsRequire = makeRequire(this, Module)
  const exports = this.exports
  const args = [exports, require, this, filename, dirname(filename)]
  if (rewritten !== undefined) args.push(compileImports.from?.(filename))
  return Reflect.apply(compiled, exports, args)
}
