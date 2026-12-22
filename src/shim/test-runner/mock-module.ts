// `mock.module()` (Node's `internal/test_runner/mock/mock` and `mock/loader`, MIT, Node.js contributors): the module a
// specifier names is replaced by the exports the test gives, for every `require` and `import()` the shim's loader
// serves. A `require` is answered by a `Module._load` put in front of the loader's; an `import()` by `registerHooks`
// hooks that resolve to the module's URL with a counter (so the next import is not the cached one) and load source that
// reads the given exports. A module the build put in the bundle was loaded at build time and meets neither.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { Module } from '../polyfills/module.js'
import { registerHooks } from '../polyfills/module-customization.js'
import { resolveImport } from '../polyfills/module-import.js'
import { fileURLToPath, pathToFileURL } from '../polyfills/url.js'
import { isAbsolute } from 'path/posix'
import { getCallerLocation } from './caller-location.js'
import { validateBoolean, validateObject } from './validators.js'

const kSearchParam = 'node-test-mock'
const kBadExportsMessage = 'Cannot create mock because named exports cannot be applied to the provided default export.'
/** Where the source a mock loads finds its exports. */
const EXPORTS = 'orivon.test.mockExports'

interface Config { cache: boolean, defaultExport: unknown, hasDefaultExport: boolean, namedExports: object, caller: string }
interface State { url: string, cache: boolean, exportNames: string[], hasDefaultExport: boolean, localVersion: number, active: boolean }

const mocks = new Map<string, State>()
let shared: { configs: Map<string, Config>, exports: Map<string, { defaultExport: unknown, namedExports: object }> } | undefined

const moduleCache = (): Record<string, any> => (Module as unknown as { _cache: Record<string, any> })._cache

/** The source of a mock: CommonJS or an ES module, reading the exports the test gave. */
function sourceOf (state: State, esm: boolean): string {
  const url = JSON.stringify(state.url)
  let source = `const $__exports = globalThis[Symbol.for(${JSON.stringify(EXPORTS)})].get(${url});
if ($__exports === undefined) throw new Error(${JSON.stringify(`mock exports not found for "${state.url}"`)});
`
  if (state.hasDefaultExport) source += esm ? 'export default $__exports.defaultExport;\n' : 'module.exports = $__exports.defaultExport;\n'
  if (!esm && state.exportNames.length > 0) {
    source += `if (module.exports === null || typeof module.exports !== 'object') { throw new Error(${JSON.stringify(kBadExportsMessage)}); }\n`
  }
  for (const name of state.exportNames) {
    const value = `$__exports.namedExports[${JSON.stringify(name)}]`
    source += esm ? `export let ${name} = ${value};\n` : `module.exports[${JSON.stringify(name)}] = ${value};\n`
  }
  return source
}

function resolveHook (specifier: string, context: any, nextResolve: any): any {
  const result = nextResolve(specifier, context)
  const mock = mocks.get(result.url)
  if (mock?.active !== true) return result
  const url = new URL(result.url)
  url.searchParams.set(kSearchParam, String(mock.localVersion))
  // An ES module cannot leave the module map, so the next import asks for another URL.
  if (!mock.cache) mock.localVersion++
  return { url: url.href, format: result.format }
}

function loadHook (url: string, context: any, nextLoad: any): any {
  let base = url
  try {
    const parsed = new URL(url)
    parsed.searchParams.delete(kSearchParam)
    base = parsed.href
  } catch { /* Not a URL: it is looked up as it is. */ }
  const mock = mocks.get(base)
  const original = nextLoad(url, context)
  if (mock?.active !== true) return original
  // A builtin cannot be replaced by a hook, so its mock is a CommonJS module; JSON's is an ES module.
  let format = original.format
  if (format === 'builtin' || format === 'commonjs-sync' || format === 'require-commonjs') format = 'commonjs'
  else if (format === 'json') format = 'module'
  return { format, shortCircuit: true, source: sourceOf(mock, format === 'module' || format === 'module-typescript') }
}

/** The `require` of a mocked module: `module.exports` is the default export with the named ones defined on it. */
function mockedLoad (original: (...args: any[]) => unknown, request: string, parent: any, isMain?: boolean): unknown {
  const loader = Module as unknown as { _resolveFilename: (...args: unknown[]) => string, _nodeModulePaths: (path: string) => string[] }
  const isBuiltin = request.startsWith('node:') || (Module as unknown as { isBuiltin: (id: string) => boolean }).isBuiltin(request)
  const resolved = isBuiltin ? (request.startsWith('node:') ? request : `node:${request}`) : loader._resolveFilename(request, parent, isMain)
  const config = shared?.configs.get(resolved)
  if (config === undefined) return original(request, parent, isMain)
  const cache = moduleCache()
  if (config.cache && cache[resolved] !== undefined) return cache[resolved].exports

  const exported = (config.hasDefaultExport ? config.defaultExport : {}) as Record<string, unknown>
  const names = Object.keys(config.namedExports)
  if ((typeof exported !== 'object' || exported === null) && names.length > 0) throw new Error(kBadExportsMessage)
  // orivon:locked-global -- the exports object of a mocked module, given the caller's own descriptors
  for (const name of names) Object.defineProperty(exported, name, Object.getOwnPropertyDescriptor(config.namedExports, name) as PropertyDescriptor)

  if (config.cache) {
    const entry = new (Module as unknown as new (id: string, parent: unknown) => any)(resolved, config.caller)
    entry.exports = exported
    entry.filename = resolved
    entry.loaded = true
    entry.paths = loader._nodeModulePaths(entry.path)
    cache[resolved] = entry
  }
  return exported
}

function setup (): NonNullable<typeof shared> {
  if (shared === undefined) {
    const exports = new Map<string, { defaultExport: unknown, namedExports: object }>()
    ;(globalThis as Record<symbol, unknown>)[Symbol.for(EXPORTS)] = exports
    registerHooks({ resolve: resolveHook, load: loadHook })
    const loader = Module as unknown as { _load: (...args: any[]) => unknown }
    const original = loader._load
    loader._load = function (request: string, parent: unknown, isMain?: boolean): unknown {
      return mockedLoad(original.bind(loader), request, parent, isMain)
    }
    shared = { configs: new Map(), exports }
  }
  return shared
}

export class MockModuleContext {
  #restore: { baseURL: string, fullPath: string | undefined, cached: boolean, value: unknown } | undefined

  constructor (specifier: string, baseURL: string, config: Config) {
    const state = setup()
    const fullPath = baseURL.startsWith('file://') ? fileURLToPath(baseURL) : undefined
    const current = mocks.get(baseURL)
    if (current?.active === true) throw codedError(Error, 'ERR_INVALID_STATE', `Invalid state: Cannot mock '${specifier}'. The module is already mocked.`)
    state.configs.set(baseURL, config)
    if (fullPath !== undefined) state.configs.set(fullPath, config)
    const cache = moduleCache()
    const key = fullPath ?? baseURL
    this.#restore = { baseURL, fullPath, cached: key in cache, value: cache[key] }
    mocks.set(baseURL, { url: baseURL, cache: config.cache, exportNames: Object.keys(config.namedExports), hasDefaultExport: config.hasDefaultExport, localVersion: current?.localVersion ?? 0, active: true })
    delete cache[key]
    state.exports.set(baseURL, { defaultExport: config.defaultExport, namedExports: config.namedExports })
  }

  restore (): void {
    const restore = this.#restore
    if (restore === undefined) return
    const cache = moduleCache()
    const key = restore.fullPath ?? restore.baseURL
    delete cache[key]
    if (restore.cached) cache[key] = restore.value
    const mock = mocks.get(restore.baseURL)
    if (mock !== undefined) {
      mock.active = false
      mock.localVersion++
    }
    shared?.configs.delete(restore.baseURL)
    if (restore.fullPath !== undefined) shared?.configs.delete(restore.fullPath)
    this.#restore = undefined
  }
}

/** The URL `mock.module` resolves against: the file that called it, or else the working directory. */
function callerURL (file: string | undefined): string {
  if (file?.startsWith('file://') === true) return file
  if (file !== undefined && isAbsolute(file)) return pathToFileURL(file).href
  const cwd = globalThis.process.cwd()
  return pathToFileURL(cwd.endsWith('/') ? cwd : `${cwd}/`).href
}

/** `mock.module(specifier, options)` for the caller, `depth` frames below the public method. */
export function mockModule (specifier: unknown, options: unknown): MockModuleContext {
  if (typeof specifier !== 'string') {
    if (!(specifier instanceof URL)) throw invalidArgType('specifier', 'of type string', specifier)
    specifier = `${specifier.href}`
  }
  const text = specifier as string
  validateObject(options, 'options')
  const given = options as { cache?: unknown, namedExports?: unknown, defaultExport?: unknown }
  const cache = given.cache ?? false
  const namedExports = given.namedExports ?? {}
  validateBoolean(cache, 'options.cache')
  validateObject(namedExports, 'options.namedExports')
  const request = text.startsWith('node:') ? text.slice(5) : text
  const caller = callerURL(getCallerLocation(3)?.[2])
  const { url } = resolveImport(request, caller)
  return new MockModuleContext(request, url, { cache: cache as boolean, defaultExport: given.defaultExport, hasDefaultExport: 'defaultExport' in given, namedExports: namedExports as object, caller })
}
