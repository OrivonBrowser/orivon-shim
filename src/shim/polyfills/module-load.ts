// How a `require` is answered, in Node's order: `Module._load` looks the module up by the file its request resolves to,
// then a builtin, then makes a `Module`, caches it, runs its `load`, and takes the entry out again when the module
// throws. Everything that reaches a file goes through what `Module` holds at the time of the call (`_resolveFilename`,
// `_extensions`, `_load`), so a function an app or a library replaces there is what every later `require` runs. The two
// seams of module-hooks.ts sit where Node's resolve and load hooks do.

import { dirname, extname, isAbsolute, join, resolve } from 'path/posix'
import { dlopen } from '../addon/index.js'
import { refuseShim } from '../errors.js'
import { readFileSync } from '../fs/fs.js'
import { codedError } from '../node-errors.js'
import { hasBuiltin, loadBuiltin } from './cjs-builtins.js'
import { makeRequire, parseJson, processOf, type CjsRequire } from './cjs-loader.js'
import { debug, loaderState, Module, updateChildren, type ExtensionHandler } from './module-class.js'
import { compileImports, loadWithHooks, resolveWithHooks, type LoadResult } from './module-hooks.js'
import { readSource } from './module-resolve.js'
import { appPathname } from './page-file-url.js'
import { isBuiltinRequest } from './module-resolve-statics.js'
import { fileURLToPath } from './url.js'
import { inspect } from './util.js'

/** The file each request resolved to, by the directory of the requiring module: a repeated `require` skips the resolver. */
const relativeResolveCache: Record<string, string> = Object.create(null) as Record<string, string>

function emitCircularRequireWarning (property: string | symbol): void {
  processOf()?.emitWarning?.(`Accessing non-existent property '${String(property)}' of module exports inside circular dependency`)
}

/**
 * The prototype a module's `exports` has while the module is still loading and another module asks for it from a cycle:
 * a property read that finds nothing warns, since it is most likely a member that is not defined yet.
 */
const circularRequirePrototype: object = new Proxy({}, {
  __proto__: null,
  get (target: object, property: string | symbol): unknown {
    // `__esModule` is read by transpiled code to tell an ES module from a CommonJS one, never as a member of `exports`.
    if (property in target || property === '__esModule') return (target as Record<string | symbol, unknown>)[property]
    emitCircularRequireWarning(property)
    return undefined
  },
  getOwnPropertyDescriptor (target: object, property: string | symbol): PropertyDescriptor | undefined {
    if (Object.prototype.hasOwnProperty.call(target, property) || property === '__esModule') return Reflect.getOwnPropertyDescriptor(target, property)
    emitCircularRequireWarning(property)
    return undefined
  }
} as ProxyHandler<object>)

/** The `exports` of a module that has not finished loading, as a cycle sees it. */
function exportsForCircularRequire (module: Module): unknown {
  const exports = module.exports as { __esModule?: unknown } | null | undefined
  if (exports !== null && exports !== undefined && typeof exports === 'object' && Object.getPrototypeOf(exports) === Object.prototype && !exports.__esModule) {
    // This is unset once the module is done loading.
    Object.setPrototypeOf(exports, circularRequirePrototype)
  }
  return exports
}

/**
 * A `node:` request answered by a builtin, or a refusal naming what is missing; any other request by `Module._resolveFilename`,
 * whose answer for a bare name that is a builtin this package maps but the bundle does not hold (a module that registers itself
 * when it is imported) is the same refusal, never a file looked for under that name.
 */
function resolveDefault (specifier: string, parent: Module | null | undefined, isMain: boolean | undefined): string {
  if (specifier.startsWith('node:')) {
    const id = specifier.slice('node:'.length)
    if (hasBuiltin(id)) return id
    throw refuseShim(`require('${specifier}')`, 'unimplemented', `${specifier} is not a builtin the shim's require returns`)
  }
  const resolved = Module._resolveFilename(specifier, parent, isMain)
  if (typeof resolved === 'string' && !isAbsolute(resolved) && isBuiltinRequest(resolved) && !hasBuiltin(resolved)) {
    throw refuseShim(`require('${specifier}')`, 'unimplemented', `${specifier} is not a builtin the shim's require returns`)
  }
  return resolved
}

/** A resolved name that is a builtin's, not a file's. */
function isBuiltinId (resolved: string): boolean {
  return !isAbsolute(resolved) && hasBuiltin(resolved)
}

export function _load (request: string, parent?: Module | null, isMain?: boolean): unknown {
  let relativeKey: string | undefined
  if (parent) {
    debug('Module._load REQUEST %s parent: %s', request, parent.id)
    // A module in the same directory that asks again is answered without resolving. The indirect cache lets a cache entry be deleted without
    // changing its name.
    relativeKey = `${parent.path}\x00${request}`
    const known = relativeResolveCache[relativeKey]
    if (known !== undefined) {
      const cached = Module._cache[known]
      if (cached !== undefined) {
        updateChildren(parent, cached, true)
        return cached.loaded ? cached.exports : exportsForCircularRequire(cached)
      }
      delete relativeResolveCache[relativeKey]
    }
  }

  const filename = resolveWithHooks(request, parent?.filename ?? undefined, (specifier) => resolveDefault(specifier, parent, isMain))

  // A request spelled `node:` is loaded before the cache is read, as Node does.
  if (request.startsWith('node:') && isBuiltinId(filename)) return loadBuiltin(filename)

  const cachedModule = Module._cache[filename]
  if (cachedModule !== undefined) {
    updateChildren(parent, cachedModule, true)
    return cachedModule.loaded ? cachedModule.exports : exportsForCircularRequire(cachedModule)
  }

  if (isBuiltinId(filename)) return loadBuiltin(filename)

  // The constructor adds the module to its parent's `children`.
  const module = new Module(filename, parent)
  if (isMain === true) {
    const proc = processOf()
    if (proc !== undefined) proc.mainModule = module
    module.id = '.'
  }
  Module._cache[filename] = module
  if (relativeKey !== undefined) relativeResolveCache[relativeKey] = filename

  let threw = true
  try {
    module.load(filename)
    threw = false
  } finally {
    if (threw) {
      delete Module._cache[filename]
      if (relativeKey !== undefined) {
        delete relativeResolveCache[relativeKey]
        const children = parent?.children
        if (Array.isArray(children)) {
          const index = children.indexOf(module)
          if (index !== -1) children.splice(index, 1)
        }
      }
    } else if (module.exports !== null && module.exports !== undefined && Object.getPrototypeOf(module.exports) === circularRequirePrototype) {
      Object.setPrototypeOf(module.exports, Object.prototype)
    }
  }
  return module.exports
}

/** A file's text for the loader, and its format: `format` is what the name says it is, which a load hook may change. */
function loadSource (filename: string, format: string): { format: string, text: string } {
  const result = loadWithHooks(filename, (name): LoadResult => ({ format, source: readSource(name) }))
  return { format: result.format, text: typeof result.source === 'string' ? result.source : new TextDecoder().decode(result.source) }
}

/** `.js` and any extension with no handler of its own: the file is evaluated as CommonJS. */
function loadJs (module: Module, filename: string): void {
  const type = filename.endsWith('.js') ? packageType(filename) : undefined
  const { format, text } = loadSource(filename, filename.endsWith('.mjs') || type === 'module' ? 'module' : 'commonjs')
  // As in Node, only a name or a package that says CommonJS keeps ES syntax a SyntaxError: elsewhere the text decides.
  module._compile(text, filename, format === 'commonjs' && type !== 'commonjs' && !filename.endsWith('.cjs') ? undefined : format)
}

function loadJson (module: Module, filename: string): void {
  module.exports = parseJson(filename, loadSource(filename, 'json').text)
}

/** `.node`: the addon's WebAssembly build (addon/), which sets `module.exports` as Node's `process.dlopen` does. */
function loadNode (module: Module, filename: string): void {
  dlopen(module, filename)
}

/** The handlers of the extensions Node has, in the order it lists them. */
export const extensionHandlers: Record<string, ExtensionHandler> = { '.js': loadJs, '.json': loadJson, '.node': loadNode }

/** What `createRequire` refuses with: Node's ERR_INVALID_ARG_VALUE, the value shown as `util.inspect` shows it, cut at 128 characters. */
function invalidFilename (value: unknown): Error {
  let shown = inspect(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received ${shown}`)
}

function isURL (value: unknown): value is URL {
  const candidate = value as { href?: unknown, protocol?: unknown, auth?: unknown, path?: unknown } | null | undefined
  return Boolean(candidate?.href && candidate.protocol && candidate.auth === undefined && candidate.path === undefined)
}

/** The path a URL names: a `file:` URL as Node reads it, and an `https:` or `http:` one, which is where a bundle's `import.meta.url` points, by its path below the app's folder. */
function pathOfUrl (value: string | URL): string {
  const url = typeof value === 'string' ? new URL(value) : value
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    if (/%2f/i.test(url.pathname)) throw new TypeError('The URL path must not include encoded / characters')
    return decodeURIComponent(appPathname(url))
  }
  return fileURLToPath(url)
}

export function createRequire (filename: string | URL): CjsRequire {
  let filepath: string
  if (isURL(filename) || (typeof filename === 'string' && !isAbsolute(filename))) {
    try {
      filepath = pathOfUrl(filename)
    } catch {
      throw invalidFilename(filename)
    }
  } else if (typeof filename !== 'string') {
    throw invalidFilename(filename)
  } else {
    filepath = filename
  }
  // A folder (a trailing slash) is allowed: requests resolve from it.
  const proxyPath = filepath.endsWith('/') ? join(filepath, 'noop.js') : filepath
  const module = new Module(proxyPath)
  module.filename = proxyPath
  module.paths = Module._nodeModulePaths(module.path)
  return makeRequire(module, Module)
}

export function _preloadModules (requests: unknown): void {
  if (!Array.isArray(requests)) return
  loaderState.preloading = true
  // Preloaded modules have a dummy parent module which is deemed to exist in the current working directory. This seeds
  // the search path for preloaded modules.
  const parent = new Module('internal/preload', null)
  try {
    parent.paths = Module._nodeModulePaths(processOf()?.cwd?.() ?? '/')
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') {
      loaderState.preloading = false
      throw error
    }
  }
  for (const request of requests) parent.require(request as string)
  loaderState.preloading = false
}

/** `Module._debug`: the logger of the `module` section of `NODE_DEBUG` (the shim's `util.debuglog`), which prints nothing unless that section is on. */
export function deprecated (...args: unknown[]): void {
  (debug as (...parts: unknown[]) => void)(...args)
}

// A bundler renames the function above when another module has a `deprecated` of its own; Node's is named deprecated.
Object.defineProperty(deprecated, 'name', { value: 'deprecated' })

const MISSING = new Set(['ENOENT', 'EISDIR', 'ENOTDIR'])

/** The file's text, or undefined when nothing readable is there. A denial or any other failure is not "missing". */
function tryRead (path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8') as string
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code !== undefined && MISSING.has(code)) return undefined
    throw error
  }
}

/** What the package that holds `file` says its `.js` files are: the nearest `package.json` above it, its `type`. */
function packageType (file: string): unknown {
  try {
    for (let directory = dirname(file); ; directory = dirname(directory)) {
      const text = tryRead(join(directory, 'package.json'))
      if (text !== undefined) return (JSON.parse(text) as { type?: unknown }).type
      if (directory === '/' || directory === '.') return undefined
    }
  } catch {
    // The app's files end where the denial starts, and a package.json that is not JSON says nothing.
    return undefined
  }
}

/**
 * `runMain(main = process.argv[1])`: `main` loaded as the main module (`require.main`, `process.mainModule`). An ES
 * module entry is linked and run after this returns, as in Node, with `import.meta.main` true; what it throws is the
 * program's uncaught exception.
 */
export function runMain (main: string = processOf()?.argv?.[1] as string): void {
  const resolved = Module._findPath(resolve(main), null, true)
  if (resolved !== false && !resolved.endsWith('.cjs') && (resolved.endsWith('.mjs') || ((resolved.endsWith('.js') || extname(resolved) === '') && packageType(resolved) === 'module'))) {
    // module-import.ts sets it, and is loaded whenever `module` is.
    compileImports.runEsm!(resolved)
    return
  }
  Module._load(main, null, true)
}
