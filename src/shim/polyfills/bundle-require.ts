// What a bundled CommonJS file's `require` does beside calling a literal request, which the build answers itself
// (bundler/require-members.ts): a request made at run time, `resolve`, `resolve.paths`, `cache` and `extensions`.
// A file the bundle holds is found by the path the build gave it, and anything else is loaded from the app's files by
// `module`'s own loader. In a build whose program reads `require.cache`, each CommonJS file the bundle holds is a
// `Module` of that cache, made by the factory the build wrapped it in, so that deleting the entry runs it again.

import Module from 'module'
import { dirname, isAbsolute, resolve } from 'path/posix'

type Factory = (this: unknown, exports: unknown, module: BundledModule) => void

interface BundledModule {
  id: string
  exports: unknown
  filename: string | null
  loaded: boolean
  paths?: string[]
  parent?: unknown
  children: unknown[]
}

interface Loader {
  new (id: string, parent?: unknown): BundledModule
  _cache: Record<string, BundledModule | undefined>
  _extensions: Record<string, unknown>
  _nodeModulePaths: (from: string) => string[]
  createRequire: (filename: string) => RuntimeRequire
  builtinModules: readonly string[]
}

interface RuntimeRequire {
  (id: unknown): unknown
  resolve: ((request: string, options?: unknown) => string) & { paths: (request: string) => string[] | null }
}

const loader = Module as unknown as Loader

/** The modules the bundle holds that a path names: loaded through esbuild, which runs each once. */
const known = new Map<string, () => unknown>()
/** The factories of the files a cache-reading build wrapped. */
const factories = new Map<string, Factory>()

const MAIN = Symbol.for('orivon.shim.main')
const EXTENSIONS = ['', '.js', '.json', '.cjs', '.mjs', '.ts', '/index.js', '/index.json', '/index.cjs', '/index.ts']

/** A new record of the file at `path`, under the name and the folders Node gives it. */
function moduleAt (path: string, parent?: BundledModule): BundledModule {
  const module = new loader(path, parent)
  module.filename = path
  module.paths = loader._nodeModulePaths(dirname(path))
  return module
}

/** Runs a wrapped file. `wrapper` is esbuild's own module of it, whose `exports` a cycle of requires reads meanwhile. */
function load (path: string, parent?: BundledModule, wrapper?: { exports: unknown }): BundledModule {
  const factory = factories.get(path) as Factory
  const module = moduleAt(path, parent)
  if (wrapper !== undefined) {
    Object.defineProperty(module, 'exports', { configurable: true, enumerable: true, get: () => wrapper.exports, set: (value: unknown) => { wrapper.exports = value } })
  }
  const scope = globalThis as unknown as { [MAIN]?: { filename?: string } }
  if (parent === undefined && scope[MAIN]?.filename === path) {
    module.id = '.'
    scope[MAIN] = module as unknown as { filename: string }
  }
  loader._cache[path] = module
  let threw = true
  try {
    factory.call(module.exports, module.exports, module)
    module.loaded = true
    threw = false
  } finally {
    if (threw) delete loader._cache[path]
  }
  return module
}

/** The cached record of a wrapped file, made again where the program took it out; `parent` lists it as its child. */
function record (path: string, parent?: BundledModule, wrapper?: { exports: unknown }): BundledModule {
  const module = loader._cache[path] ?? load(path, parent, wrapper)
  if (parent !== undefined && !parent.children.includes(module)) {
    parent.children.push(module)
    module.parent ??= parent
  }
  return module
}

/** Lists a file that was not wrapped, which esbuild has already run, as a child of `parent`. */
function adopt (path: string, value: unknown, parent: BundledModule): void {
  let module = loader._cache[path]
  if (module === undefined) {
    module = loader._cache[path] = moduleAt(path, parent)
    module.exports = value
    module.loaded = true
  }
  if (!parent.children.includes(module)) parent.children.push(module)
}

/** The path under which the bundle holds what `request` names from `directory`, if it holds it. */
function heldAt (request: string, directory: string): string | undefined {
  if (!isAbsolute(request) && !/^\.\.?(?:\/|$)/.test(request)) return undefined
  const base = resolve(directory, request)
  return EXTENSIONS.map((extension) => base + extension).find((path) => known.has(path) || factories.has(path))
}

/** `request`, where it is the path of a script the build bundled for a thread or a child (bundler/child-modules.ts). */
function servedAt (request: string): string | undefined {
  const served = (globalThis as unknown as Record<symbol, Map<string, string> | undefined>)[Symbol.for('orivon.shim.served')]
  if (served === undefined) return undefined
  // A package that joins the served path onto its caller's folder, which on a page is an address, and that onto its
  // own folder (`threads`), asks for `/orivon/app/node_modules/x/https:/host/orivon/app/y.js`.
  const path = /(?:^|\/)https?:\/\/?[^/]+(\/.*)$/.exec(request)?.[1] ?? request
  return served.has(path) ? path : undefined
}

/**
 * The path of `request` as the runtime of an Electron app's page knows it (../../shim-electron/require.ts): a file the boot config
 * names in `sources`, which neither the bundle nor the app's files hold.
 */
function entryAt (request: string, directory: string): string | undefined {
  if (!isAbsolute(request) && !/^\.\.?(?:\/|$)/.test(request)) return undefined
  const { runtime } = (globalThis as { __orivonElectron?: { runtime?: { resolveFrom?: (folder: string) => (request: string) => string } | null } }).__orivonElectron ?? {}
  if (runtime?.resolveFrom === undefined) return undefined
  try { return runtime.resolveFrom(directory)(request) } catch { return undefined }
}

/** The module at a path the bundle holds, run at first use. */
function held (path: string, parent?: BundledModule): unknown {
  return factories.has(path) ? record(path, parent).exports : (loader._cache[path]?.exports ?? (known.get(path) as () => unknown)())
}

let hooked = false

/** `module`'s own loader, which a `createRequire` runs, answers an absolute path the bundle holds from the bundle. */
function hookLoader (): void {
  if (hooked) return
  hooked = true
  const statics = loader as unknown as { _load: (request: string, ...rest: unknown[]) => unknown, _resolveFilename: (request: string, ...rest: unknown[]) => string }
  const { _load: load, _resolveFilename: filenameOf } = statics
  statics._load = function _load (this: unknown, request, ...rest) {
    const path = typeof request === 'string' && isAbsolute(request) ? heldAt(request, '/') : undefined
    return path === undefined ? Reflect.apply(load, this, [request, ...rest]) : held(path, rest[0] as BundledModule | undefined)
  }
  statics._resolveFilename = function _resolveFilename (this: unknown, request, ...rest) {
    const path = typeof request === 'string' && isAbsolute(request) ? heldAt(request, '/') : undefined
    return path ?? Reflect.apply(filenameOf, this, [request, ...rest])
  }
}

/**
 * The members of one bundled file's `require`: `filename` is the file's path, which requests are resolved from and a
 * missing module's `requireStack` names.
 */
export function bundleRequire (filename: string): {
  require: RuntimeRequire & { cache: Loader['_cache'], extensions: Loader['_extensions'] }
  naming: (requests: Readonly<Record<string, string>>) => RuntimeRequire
  known: (path: string, take: () => unknown) => string
  within: (path: string, request: string, options: unknown) => string
  define: (path: string, wrapper: { exports: unknown }, factory: Factory) => unknown
  seen: (evaluate: (require: RuntimeRequire) => unknown) => unknown
  use: (value: unknown, path: string, parent?: BundledModule) => unknown
} {
  let runtime: RuntimeRequire | undefined
  const own = (): RuntimeRequire => (runtime ??= loader.createRequire(filename))
  const directory = dirname(filename)
  const named = new Map<string, string>()

  const require = function require (request: unknown): unknown {
    const path = typeof request === 'string' ? heldAt(request, directory) : undefined
    return path === undefined ? own()(request) : held(path)
  } as unknown as RuntimeRequire & { cache: Loader['_cache'], extensions: Loader['_extensions'] }

  const resolver = function resolve (request: string, options?: unknown): string {
    const path = options === undefined && typeof request === 'string' ? heldAt(request, directory) ?? servedAt(request) ?? entryAt(request, directory) ?? named.get(request) : undefined
    return path ?? own().resolve(request, options)
  } as RuntimeRequire['resolve']
  resolver.paths = (request) => own().resolve.paths(request)
  require.resolve = resolver
  require.cache = loader._cache
  require.extensions = loader._extensions
  Object.defineProperty(require, 'main', { enumerable: true, get: () => (globalThis as unknown as { [MAIN]?: unknown })[MAIN] })

  return {
    require,
    // For a file that hands `require.resolve` on: what it may ask for, which no folder of the site holds.
    naming (found) {
      for (const [request, path] of Object.entries(found)) named.set(request, path)
      return require
    },
    known (path, take) {
      hookLoader()
      known.set(path, take)
      return path
    },
    // `options.paths` names folders of the site; where its files are not there, the answer is the file the build found.
    within (path, request, options) {
      try {
        return own().resolve(request, options)
      } catch (error) {
        if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND') throw error
        return path
      }
    },
    define (path, wrapper, factory) {
      hookLoader()
      factories.set(path, factory)
      return record(path, undefined, wrapper).exports
    },
    seen (evaluate) {
      return evaluate(require)
    },
    use (value, path, parent) {
      if (factories.has(path)) return record(path, parent).exports
      if (parent !== undefined) adopt(path, value, parent)
      return value
    }
  }
}
