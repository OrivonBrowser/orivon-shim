// `import()` at run time, of what the engine's own cannot reach: a file the app holds (a `file:` URL or a path), a
// package installed there, a builtin by name and a `data:` URL, resolved, read and evaluated as Node's ES module
// loader does, through the `registerHooks` chain and the hooks of `module.register` (module-register.ts). An ES module
// is rewritten into a generator function (module-esm-transform.ts) and linked before it is evaluated, so bindings are
// live, a cycle sees hoisted functions and a module with a top-level `await` is waited for by those that import it.
// A CommonJS file goes through `Module._load`, so `import` and `require` share one instance of it. An `https:` URL, and
// a relative specifier written in the app's bundle, stay the engine's own `import()`.

import { dirname, extname, isAbsolute } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { readFileSync } from '../fs/fs.js'
import fsPromises from '../fs/promises.js'
import { codedError } from '../node-errors.js'
import { FORK_LIVENESS_SYMBOL } from '../worker/symbols.js'
import { hasBuiltin, loadBuiltin } from './cjs-builtins.js'
import { parseJson, stripBOM } from './cjs-loader.js'
import { Module } from './module-class.js'
import { hasImportHooks, loadImportThroughHooks, resolveImportThroughHooks } from './module-customization.js'
import { defaultResolve, type EsmContext } from './module-esm-resolve.js'
import { carried } from './module-carry.js'
import { looksLikeModule, rewriteDynamicImports, transformModule, type TransformedModule } from './module-esm-transform.js'
import { compileImports } from './module-hooks.js'
import { getPackageScopeConfig } from './module-package-json.js'
import { loadChain, resolveChain, type LoaderHooks } from './module-register.js'
import { canBeRequiredWithoutScheme, shimResolveFs } from './module-resolve-statics.js'
import { stripTypeScriptTypes } from './module-typescript.js'
import { throwUncaught } from '../uncaught.js'
import { fileURLToPath, pathToFileURL } from './url.js'
import { runInThisContext } from './vm.js'

/** The key `Module` holds `importFromBundle` under, which the bundler's rewrite reads (bundler/runtime-imports.ts). */
export const IMPORT_FROM_BUNDLE = Symbol.for('orivon.module.import')
/** Where the bundler's rewrite of `register('<literal>')` leaves the loader of the hook module it bundled. */
const HOOK_MODULES = Symbol.for('orivon.module.hookModules')

type Attributes = Record<string, string>
type Native = (specifier: string, options?: unknown) => Promise<unknown>

interface ModuleRecord {
  readonly url: string
  readonly format: string
  readonly namespace: Record<string, unknown>
  /** An ES module's rewritten text; absent for a module of another format. */
  readonly module?: TransformedModule
  /** The imports to link before evaluation: an ES module's, or the modules a WebAssembly module imports. */
  readonly requests: ReadonlyArray<{ specifier: string, attributes: Attributes }>
  /** Runs a module that is not an ES module, and fills its namespace. */
  readonly execute?: () => void | Promise<void>
  /** The default load step gave this format, so a later import's attributes are held to it, as Node's are. */
  checked?: boolean
  deps: ModuleRecord[]
  linking?: Promise<ModuleRecord[]>
  generator?: Generator<unknown, unknown> | AsyncGenerator<unknown, unknown>
  /** An async generator is not yet suspended when `next()` returns, and only a suspended one resumes at once. */
  instantiated?: Promise<unknown>
  getters: Record<string, () => unknown>
  /** Whether the namespace holds its names. */
  filled: boolean
  state: 'new' | 'evaluating' | 'done'
  pending?: Promise<void>
  failure?: { readonly error: unknown }
}

/** One module map with the hooks its imports meet: the app's, or the one a hook module of `register` is loaded in. */
interface Loader {
  readonly records: Map<string, Promise<ModuleRecord>>
  /** The records already made, which a `require()` of an ES module reads at once. */
  readonly made: Map<string, ModuleRecord>
  readonly hooks: () => readonly LoaderHooks[]
  readonly ready: () => Promise<void>
}

const registered: LoaderHooks[] = []
let registering: Promise<void> = Promise.resolve()
let registrationFailure: { error: unknown } | undefined
/** The modules of the hooks, apart from the app's. */
const hookModules: Pick<Loader, 'records' | 'made'> = { records: new Map(), made: new Map() }

/** Loaded at the first import and not with this file: some of those builtins read `Module` as they load. */
async function registerMoreBuiltins (): Promise<void> {
  await import('./module-import-builtins.js')
}

const mainLoader: Loader = {
  records: new Map(),
  made: new Map(),
  hooks: () => registered,
  async ready () {
    await registerMoreBuiltins()
    await registering
    const failure = registrationFailure
    registrationFailure = undefined
    if (failure !== undefined) throw failure.error
  }
}

const IMPORT_CONDITIONS = ['node', 'import', 'module-sync', 'node-addons']

const resolution: EsmContext = { fs: shimResolveFs, canBeRequiredWithoutScheme }

function namespaceObject (): Record<string, unknown> {
  const namespace = Object.create(null) as Record<string, unknown>
  // orivon:locked-global -- a module namespace this loader builds, never a page global
  Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' })
  return namespace
}

/** Puts `getters` on a namespace, in the order Node lists a module's names, and closes it. */
function fillNamespace (record: ModuleRecord, getters: ReadonlyMap<string, () => unknown>): void {
  for (const name of [...getters.keys()].sort()) {
    // orivon:locked-global -- a module namespace this loader builds, never a page global
    Object.defineProperty(record.namespace, name, { enumerable: true, get: getters.get(name) as () => unknown })
  }
  Object.preventExtensions(record.namespace)
  record.filled = true
}

// ---- resolve

/** The format Node's default resolve answers with the URL: what the name and the package say, null where only the load can tell. */
function resolvedFormat (url: string): string | null {
  if (!url.startsWith('file:')) return null
  const path = fileURLToPath(url)
  try {
    const format = formatByName(url, path)
    return format === undefined || format === 'typescript' ? null : format
  } catch {
    // The load says what is wrong with the file.
    return null
  }
}

function defaultResolution (specifier: string, parentURL: string): { url: string, format: string | null } {
  const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier
  if (specifier.startsWith('node:') || canBeRequiredWithoutScheme(specifier)) {
    if (!hasBuiltin(bare)) throw codedError(Error, 'ERR_UNKNOWN_BUILTIN_MODULE', `No such built-in module: ${specifier}`)
    return { url: `node:${bare}`, format: specifier.startsWith('node:') ? null : 'builtin' }
  }
  const url = defaultResolve(resolution, specifier, parentURL)
  return { url, format: resolvedFormat(url) }
}

type Resolution = ReturnType<typeof resolveImportThroughHooks>

/**
 * What a `registerHooks` chain sees as its default step while `register` has hooks too. Node runs the synchronous
 * chain around the asynchronous one, and a synchronous `nextResolve` cannot wait here: so the asynchronous chain
 * answers for the request first, and the synchronous one is handed that answer. A request the synchronous hooks
 * change meets the default step alone.
 */
async function answered<T> (run: () => Promise<T>): Promise<() => T> {
  try {
    const value = await run()
    return () => value
  } catch (error) {
    return () => { throw error }
  }
}

async function resolveModule (loader: Loader, specifier: string, parentURL: string, attributes: Attributes): Promise<{ url: string, format?: string | null | undefined }> {
  const hooks = loader.hooks()
  const plain = (request: string, parent: string | undefined): { url: string, format: string | null } => defaultResolution(request, parent ?? parentURL)
  let step = (request: string, parent: string | undefined): Resolution => plain(request, parent)
  if (hooks.some((hook) => hook.resolve !== undefined)) {
    const chain = async (): Promise<Resolution> => await resolveChain(hooks, specifier, { conditions: IMPORT_CONDITIONS, importAttributes: attributes, parentURL },
      async (next, context) => plain(next, context.parentURL)) as Resolution
    if (!hasImportHooks('resolve')) return await chain()
    const given = await answered(chain)
    step = (request, parent) => request === specifier ? given() : plain(request, parent)
  }
  return resolveImportThroughHooks(specifier, parentURL, attributes, (next, context) => step(next, context.parentURL))
}

// ---- load

interface Source { format: string, source: unknown, responseURL?: string }

function dataUrl (url: string): { mime: string, bytes: Uint8Array } {
  const match = /^data:([^,]*?)(;base64)?,([\s\S]*)$/.exec(url)
  if (match === null) throw codedError(TypeError, 'ERR_INVALID_URL', 'Invalid URL')
  const body = decodeURIComponent(match[3] as string)
  const bytes = match[2] === undefined ? new TextEncoder().encode(body) : Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
  return { mime: (match[1] as string).split(';')[0] as string, bytes }
}

const DATA_FORMATS: Readonly<Record<string, string>> = { 'text/javascript': 'module', 'application/json': 'json', 'application/wasm': 'wasm' }

function isWasm (path: string): boolean {
  const bytes = readFileSync(path) as unknown as Uint8Array
  return bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d
}

/** A file's format by its name and its package's `type`; undefined for a file that only its text can tell. */
function formatByName (url: string, path: string): string | undefined {
  const extension = extname(path)
  if (extension === '.mjs') return 'module'
  if (extension === '.cjs') return 'commonjs'
  if (extension === '.json') return 'json'
  if (extension === '.wasm') return 'wasm'
  const type = (): unknown => getPackageScopeConfig(shimResolveFs, url).type
  if (extension === '.ts' || extension === '.mts' || extension === '.cts') {
    if (path.includes('/node_modules/')) throw codedError(Error, 'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING', `Stripping types is currently unsupported for files under node_modules, for "${url}"`)
    if (extension === '.mts') return 'module-typescript'
    if (extension === '.cts') return 'commonjs-typescript'
    const declared = type()
    return declared === 'module' ? 'module-typescript' : declared === 'commonjs' ? 'commonjs-typescript' : 'typescript'
  }
  if (extension === '.js' || extension === '') {
    const declared = type()
    if (declared === 'module') return extension === '' && isWasm(path) ? 'wasm' : 'module'
    return declared === 'commonjs' ? 'commonjs' : undefined
  }
  throw codedError(TypeError, 'ERR_UNKNOWN_FILE_EXTENSION', `Unknown file extension "${extension}" for ${path}`)
}

function textOf (source: unknown): string {
  if (typeof source === 'string') return source
  return new TextDecoder().decode(source as ArrayBuffer)
}

/** A module's format and source, from its URL: what the last `nextLoad` answers. */
function withFormat (url: string, hint: string | null | undefined, read: () => Uint8Array): Source {
  if (url.startsWith('node:')) return { format: 'builtin', source: null }
  if (url.startsWith('data:')) {
    const { mime, bytes } = dataUrl(url)
    const format = hint ?? DATA_FORMATS[mime]
    if (format === undefined || format === null) throw codedError(RangeError, 'ERR_UNKNOWN_MODULE_FORMAT', `Unknown module format: ${mime} for URL ${url}`)
    return { format, source: bytes }
  }
  if (!url.startsWith('file:')) {
    throw codedError(Error, 'ERR_UNSUPPORTED_ESM_URL_SCHEME', `Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. Received protocol '${new URL(url).protocol}'`)
  }
  let format = hint ?? formatByName(url, fileURLToPath(url))
  const source = read()
  format ??= looksLikeModule(textOf(source)) ? 'module' : 'commonjs'
  return { format, source }
}

/** A module's format and source, and whether the default step gave that format: only it checks the import attributes. */
async function loadSource (loader: Loader, url: string, hint: string | null | undefined, attributes: Attributes): Promise<Source & { checked: boolean }> {
  // Read ahead of the chain, whose synchronous hooks take it as it is. `fs/promises` has no size limit on a page.
  let bytes: Uint8Array | undefined
  if (url.startsWith('file:')) bytes = await (fsPromises.readFile(fileURLToPath(url)) as unknown as Promise<Uint8Array>).catch(() => undefined)
  const read = (at: string): Uint8Array => at === url && bytes !== undefined ? bytes : readFileSync(fileURLToPath(at)) as unknown as Uint8Array
  let byDefault: string | undefined
  const plain = (at: string, format: string | null | undefined): Source => {
    const { format: found, source } = withFormat(at, format, () => read(at))
    checkAttributes(at, found, attributes)
    byDefault = found
    return { format: found, responseURL: at, source }
  }
  const answer = (given: Source): Source & { checked: boolean } => ({ ...given, checked: given.format === byDefault })
  const hooks = loader.hooks()
  let step = plain
  if (hooks.some((hook) => hook.load !== undefined)) {
    const chain = async (): Promise<Source> => await loadChain(hooks, url, { conditions: IMPORT_CONDITIONS, format: hint, importAttributes: attributes },
      async (next, context) => plain(next, context.format)) as Source
    if (!hasImportHooks('load')) return answer(await chain())
    const given = await answered(chain)
    step = (at, format) => at === url ? given() : plain(at, format)
  }
  return answer(loadImportThroughHooks(url, hint, attributes, (next, context) => step(next, context.format)) as Source)
}

// ---- records

function newRecord (url: string, format: string, more: Partial<ModuleRecord>): ModuleRecord {
  return { url, format, namespace: namespaceObject(), requests: [], deps: [], getters: Object.create(null) as ModuleRecord['getters'], filled: false, state: 'new', ...more }
}

/** The namespace of a CommonJS module or a builtin: its `module.exports` as `default`, and each of that object's own names. */
function fillFromExports (target: ModuleRecord, exported: unknown, commonjs: boolean): void {
  const getters = new Map<string, () => unknown>([['default', () => exported]])
  if (commonjs) getters.set('module.exports', () => exported)
  if (exported !== null && (typeof exported === 'object' || typeof exported === 'function')) {
    for (const key of Object.keys(exported as object)) {
      if (key !== 'default') getters.set(key, () => (exported as Record<string, unknown>)[key])
    }
  }
  fillNamespace(target, getters)
}

/** Node's words for a syntax error of a module: the file and line above the stack. */
function syntaxError (url: string, error: unknown): unknown {
  const at = (error as { loc?: { line: number } }).loc
  if (!(error instanceof SyntaxError) || at === undefined) return error
  const named = new SyntaxError(error.message.replace(/ \(\d+:\d+\)$/, ''))
  named.stack = `${url}:${at.line}\n${String(named.stack)}`
  return named
}

function executeCommonJs (target: ModuleRecord, given: unknown, typescript: boolean, replaced: boolean): void {
  const text = (): string => typescript ? stripTypeScriptTypes(textOf(given)) : textOf(given)
  if (!target.url.startsWith('file:')) {
    const made = new Module(target.url)
    made._compile(text(), target.url, 'commonjs')
    fillFromExports(target, made.exports, true)
    return
  }
  const path = fileURLToPath(target.url)
  // The file as `require` loads it, unless a hook or a type strip gives another text, or the URL names a second instance.
  if (!typescript && !replaced && !/[?#]/.test(target.url)) {
    fillFromExports(target, Module._load(path, null, false), true)
    return
  }
  const made = new Module(path)
  made.filename = path
  made.paths = Module._nodeModulePaths(dirname(path))
  const cached = Module._cache[path]
  Module._cache[path] = made
  try {
    made._compile(text(), path, 'commonjs')
    made.loaded = true
  } catch (error) {
    if (cached === undefined) delete Module._cache[path]
    else Module._cache[path] = cached
    throw error
  }
  fillFromExports(target, made.exports, true)
}

/** The record of a module from its format and source. */
function makeRecord (loader: Loader, url: string, loaded: Source): ModuleRecord {
  const { source } = loaded
  let { format } = loaded
  if (format === 'builtin') {
    const made = newRecord(url, format, {})
    fillFromExports(made, loadBuiltin(url.slice(5)), false)
    made.state = 'done'
    return made
  }
  if (format === 'json') {
    const made = newRecord(url, format, {})
    const value = parseJson(url.startsWith('file:') ? fileURLToPath(url) : url, textOf(source))
    fillNamespace(made, new Map([['default', () => value]]))
    made.state = 'done'
    return made
  }
  if (format === 'commonjs' || format === 'commonjs-typescript') {
    const replaced = source !== null && source !== undefined && (hasImportHooks('load') || loader.hooks().some((hook) => hook.load !== undefined))
    const given = source ?? readFileSync(fileURLToPath(url))
    const typescript = format === 'commonjs-typescript'
    const made: ModuleRecord = newRecord(url, format, { execute: () => { executeCommonJs(made, given, typescript, replaced) } })
    return made
  }
  if (format !== 'module' && format !== 'module-typescript' && format !== 'typescript') {
    throw codedError(RangeError, 'ERR_UNKNOWN_MODULE_FORMAT', `Unknown module format: ${format} for URL ${url}`)
  }
  let text = stripBOM(textOf(source))
  if (format !== 'module') {
    text = stripTypeScriptTypes(text)
    format = 'module'
  }
  let module: TransformedModule
  try {
    module = transformModule(carried(text))
  } catch (error) {
    throw syntaxError(url, error)
  }
  return newRecord(url, format, { module, requests: module.requests })
}

async function createRecord (loader: Loader, url: string, hint: string | null | undefined, attributes: Attributes): Promise<ModuleRecord> {
  const loaded = await loadSource(loader, url, hint, attributes)
  const made = loaded.format === 'wasm' ? await webAssemblyRecord(url, loaded.source as BufferSource) : makeRecord(loader, url, loaded)
  made.checked = loaded.checked
  // A require() may have made the module while this one waited for the file: a module has one instance.
  const required = loader.made.get(url)
  if (required !== undefined) return required
  loader.made.set(url, made)
  return made
}

async function webAssemblyRecord (url: string, bytes: BufferSource): Promise<ModuleRecord> {
  const compiled = await WebAssembly.compile(bytes)
  const specifiers = [...new Set(WebAssembly.Module.imports(compiled).map((one) => one.module))]
  const made: ModuleRecord = newRecord(url, 'wasm', {
    requests: specifiers.map((specifier) => ({ specifier, attributes: {} })),
    async execute () {
      const imports = Object.fromEntries(specifiers.map((specifier, index) => [specifier, (made.deps[index] as ModuleRecord).namespace]))
      const instance = await WebAssembly.instantiate(compiled, imports as WebAssembly.Imports)
      fillNamespace(made, new Map(Object.entries(instance.exports).map(([name, value]) => [name, () => value])))
    }
  })
  return made
}

function checkAttributes (url: string, format: string, attributes: Attributes): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (key !== 'type' || value !== 'json') throw codedError(TypeError, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED', `Import attribute "${key}" with value "${value}" is not supported in ${url}`)
  }
  if (format === 'json' && attributes.type === undefined) throw codedError(TypeError, 'ERR_IMPORT_ATTRIBUTE_MISSING', `Module "${url}" needs an import attribute of "type: json"`)
  if (format !== 'json' && attributes.type === 'json') throw codedError(TypeError, 'ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE', `Module "${url}" is not of type "json"`)
}

async function moduleFor (loader: Loader, specifier: string, parentURL: string, attributes: Attributes): Promise<ModuleRecord> {
  const { url, format } = await resolveModule(loader, specifier, parentURL, attributes)
  let found = loader.records.get(url)
  if (found === undefined) {
    found = createRecord(loader, url, format, attributes)
    loader.records.set(url, found)
    // A module that did not load is asked for again by the next import.
    found.catch(() => { loader.records.delete(url) })
  }
  const made = await found
  if (made.checked === true) checkAttributes(url, made.format, attributes)
  return made
}

// ---- link

async function linkGraph (loader: Loader, root: ModuleRecord): Promise<ModuleRecord[]> {
  const graph = [root]
  const seen = new Set(graph)
  for (let index = 0; index < graph.length; index += 1) {
    const current = graph[index] as ModuleRecord
    current.linking ??= (async () => {
      const deps: ModuleRecord[] = []
      for (const one of current.requests) deps.push(await moduleFor(loader, one.specifier, current.url, one.attributes))
      current.deps = deps
      return deps
    })()
    let deps: ModuleRecord[]
    try {
      deps = await current.linking
    } catch (error) {
      delete current.linking
      throw error
    }
    for (const dep of deps) {
      if (!seen.has(dep)) {
        seen.add(dep)
        graph.push(dep)
      }
    }
  }
  return graph
}

/** The entry `runMain` is running, the one module whose `import.meta.main` is true. */
let mainUrl: string | undefined

function runEsm (filename: string): void {
  const url = pathToFileURL(filename).href
  mainUrl = url
  void (async () => {
    await mainLoader.ready()
    await load(mainLoader, await moduleFor(mainLoader, url, url, {}))
  })().catch((error: unknown) => { throwUncaught(error) })
}

function metaOf (url: string): object {
  const meta = Object.create(null) as Record<string, unknown>
  if (url.startsWith('file:')) {
    const path = fileURLToPath(url)
    meta.dirname = dirname(path)
    meta.filename = path
  }
  meta.main = url === mainUrl
  meta.resolve = function resolve (specifier: unknown): string { return defaultResolution(String(specifier), url).url }
  meta.url = url
  return meta
}

// ---- require() of an ES module

/** The record a `require()` needs at once: the synchronous hooks are the only ones that can answer it. */
function recordNow (url: string, format: string | null | undefined, attributes: Attributes): ModuleRecord {
  let made = mainLoader.made.get(url)
  if (made === undefined) {
    const read = (): Uint8Array => readFileSync(fileURLToPath(url)) as unknown as Uint8Array
    let byDefault: string | undefined
    const loaded = loadImportThroughHooks(url, format, attributes, (next, context) => {
      const found = withFormat(next, context.format, next === url ? read : () => readFileSync(fileURLToPath(next)) as unknown as Uint8Array)
      checkAttributes(next, found.format, attributes)
      byDefault = found.format
      return found
    }) as Source
    if (loaded.format === 'wasm') throw requireAsync(url)
    made = makeRecord(mainLoader, url, loaded)
    made.checked = loaded.format === byDefault
    mainLoader.made.set(url, made)
    mainLoader.records.set(url, Promise.resolve(made))
  }
  if (made.checked === true) checkAttributes(url, made.format, attributes)
  return made
}

function requireAsync (url: string): Error {
  return codedError(Error, 'ERR_REQUIRE_ASYNC_MODULE', `require() cannot be used on an ESM graph with top-level await. Use import() instead. To see where the top-level await comes from, use --experimental-print-required-tla.\n  Requiring ${url.startsWith('file:') ? fileURLToPath(url) : url} `)
}

/** `require()` of the ES module `content` at `filename`: the module and what it imports, linked and run before this returns. */
function requireEsm (content: string, filename: string): unknown {
  const url = pathToFileURL(filename).href
  const known = mainLoader.made.get(url)
  // A record with no module text is the CommonJS load that is asking: it holds nothing to run.
  let root = known?.module === undefined && known?.format !== 'wasm' ? undefined : known
  if (root === undefined) {
    root = makeRecord(mainLoader, url, { format: 'module', source: content })
    if (known === undefined) {
      mainLoader.made.set(url, root)
      mainLoader.records.set(url, Promise.resolve(root))
    }
  }
  const graph = [root]
  const seen = new Set(graph)
  for (let index = 0; index < graph.length; index += 1) {
    const current = graph[index] as ModuleRecord
    if (current.deps.length < current.requests.length) {
      current.deps = current.requests.map((one) => {
        const resolved = resolveImportThroughHooks(one.specifier, current.url, one.attributes, (next, context) => defaultResolution(next, context.parentURL ?? current.url))
        return recordNow(resolved.url, resolved.format, one.attributes)
      })
    }
    for (const dep of current.deps) {
      if (!seen.has(dep)) {
        seen.add(dep)
        graph.push(dep)
      }
    }
  }
  if (graph.some((one) => one.module?.async === true)) throw requireAsync(url)
  for (const one of graph) instantiate(mainLoader, one)
  for (const one of graph) if (one.state === 'new') checkImports(one)
  for (const one of graph) fillModule(one)
  void evaluate(root, new Set())
  if (root.failure !== undefined) throw root.failure.error
  const namespace = root.namespace
  if (Object.prototype.hasOwnProperty.call(namespace, 'module.exports')) return namespace['module.exports']
  if (!Object.prototype.hasOwnProperty.call(namespace, 'default') || Object.prototype.hasOwnProperty.call(namespace, '__esModule')) return namespace
  // Node tells a transpiled `require` of a default export by this mark, on a namespace of its own.
  const marked = namespaceObject()
  const names = [...Object.keys(namespace), '__esModule'].sort()
  for (const name of names) {
    // orivon:locked-global -- a module namespace this loader builds, never a page global
    Object.defineProperty(marked, name, { enumerable: true, get: name === '__esModule' ? () => true : () => namespace[name] })
  }
  return Object.preventExtensions(marked)
}

/** Hoists a module's functions and takes its export getters, by running it up to its first `yield`. */
function instantiate (loader: Loader, target: ModuleRecord): void {
  if (target.module === undefined || target.generator !== undefined) return
  let factory: (scope: object) => Generator | AsyncGenerator
  try {
    factory = runInThisContext(`${target.module.code}\n//# sourceURL=${target.url}`) as typeof factory
  } catch (error) {
    if (!(error instanceof EvalError)) throw syntaxError(target.url, error)
    throw refuseShim('import', 'not-applicable', `import('${target.url}') evaluates the file, which the served Content-Security-Policy refuses without 'unsafe-eval' (${error.message})`)
  }
  const generator = factory({
    deps: target.deps.map((dep) => dep.namespace),
    exports: (getters: ModuleRecord['getters']) => { target.getters = getters },
    meta: metaOf(target.url),
    import: async (specifier: unknown, options?: unknown) => await importModule(loader, specifier, target.url, options)
  })
  const first = generator.next()
  if (target.module.async) target.instantiated = first as Promise<unknown>
  target.generator = generator
}

/** One getter for each binding: two paths to it give the same one, which is how `export *` tells one export from two. */
const bindings = new WeakMap<ModuleRecord, Map<string, () => unknown>>()
const namespaces = new WeakMap<ModuleRecord, () => unknown>()

function binding (target: ModuleRecord, name: string): () => unknown {
  let named = bindings.get(target)
  if (named === undefined) bindings.set(target, named = new Map())
  let getter = named.get(name)
  if (getter === undefined) named.set(name, getter = () => target.namespace[name])
  return getter
}

function wholeNamespace (target: ModuleRecord): () => unknown {
  let getter = namespaces.get(target)
  if (getter === undefined) namespaces.set(target, getter = () => target.namespace)
  return getter
}

/**
 * The getter of one export of a module: undefined when it has none of that name, `null` when two `export *` give it,
 * `'later'` when only running a CommonJS module can tell.
 */
function exportOf (target: ModuleRecord, name: string, seen: Set<string>): (() => unknown) | 'later' | null | undefined {
  if (target.module === undefined) {
    if (!target.filled) return 'later'
    return Object.prototype.hasOwnProperty.call(target.namespace, name) ? binding(target, name) : undefined
  }
  const key = `${target.url}\0${name}`
  if (seen.has(key)) return undefined
  seen.add(key)
  if (Object.prototype.hasOwnProperty.call(target.getters, name)) return target.getters[name]
  const indirect = target.module.indirectExports.find((one) => one.as === name)
  if (indirect !== undefined) {
    const dep = target.deps[indirect.request] as ModuleRecord
    if (indirect.name === '*') return wholeNamespace(dep)
    const found = exportOf(dep, indirect.name, seen)
    return found === 'later' ? binding(dep, indirect.name) : found
  }
  if (name === 'default') return undefined
  let found: (() => unknown) | 'later' | undefined
  for (const request of target.module.starExports) {
    const one = exportOf(target.deps[request] as ModuleRecord, name, new Set(seen))
    if (one === null) return null
    if (one === undefined) continue
    if (one === 'later' || found === 'later') found = 'later'
    // The same binding reached by two paths is one export.
    else if (found !== undefined && found !== one) return null
    else found = one
  }
  return found
}

/** The names a module exports, or `'later'` when an `export *` reaches a CommonJS module that has not run. */
function exportNames (target: ModuleRecord, seen: Set<ModuleRecord>): Set<string> | 'later' {
  if (target.module === undefined) {
    if (!target.filled) return 'later'
    return new Set(Object.keys(target.namespace).filter((name) => name !== 'module.exports'))
  }
  const names = new Set<string>()
  if (seen.has(target)) return names
  seen.add(target)
  for (const name of target.module.localExports) names.add(name)
  for (const one of target.module.indirectExports) names.add(one.as)
  for (const request of target.module.starExports) {
    const starred = exportNames(target.deps[request] as ModuleRecord, seen)
    if (starred === 'later') return 'later'
    for (const name of starred) if (name !== 'default') names.add(name)
  }
  return names
}

function fillModule (target: ModuleRecord): void {
  if (target.module === undefined || target.filled) return
  const names = exportNames(target, new Set())
  if (names === 'later') return
  const getters = new Map<string, () => unknown>()
  for (const name of names) {
    const found = exportOf(target, name, new Set())
    if (typeof found === 'function') getters.set(name, found)
  }
  fillNamespace(target, getters)
}

/** Every name an ES module takes from another exists: the error Node's link step throws, once the other can tell. */
function checkImports (target: ModuleRecord): void {
  if (target.module === undefined) return
  for (const { request, name, braces } of [...target.module.imports, ...target.module.indirectExports]) {
    if (name === '*') continue
    const dep = target.deps[request] as ModuleRecord
    const found = exportOf(dep, name, new Set())
    if (found !== undefined && found !== null) continue
    const { specifier } = target.requests[request] as { specifier: string }
    if (found === null) throw new SyntaxError(`The requested module '${specifier}' contains conflicting star exports for name '${name}'`)
    if (dep.format === 'commonjs' || dep.format === 'commonjs-typescript') {
      // Node's message, joined from lines: written as one string, a minified script would start a line with `import`.
      const lines = [
        `Named export '${name}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.`,
        'CommonJS modules can always be imported via the default export, for example using:',
        '',
        `import pkg from '${specifier}';`,
        `const ${braces ?? `{${name}}`} = pkg;`,
        ''
      ]
      throw new SyntaxError(lines.join('\n'))
    }
    throw new SyntaxError(`The requested module '${specifier}' does not provide an export named '${name}'`)
  }
}

// ---- evaluate

function fail (target: ModuleRecord, error: unknown): never {
  target.failure = { error }
  delete target.pending
  throw error
}

function run (target: ModuleRecord): void | Promise<void> {
  const done = (): void => {
    target.state = 'done'
    delete target.pending
  }
  try {
    checkImports(target)
    fillModule(target)
    let running: unknown
    if (target.generator !== undefined) {
      const step = target.generator.next()
      if ((target.module as TransformedModule).async) running = step
    } else {
      running = target.execute?.()
    }
    if (running === undefined) done()
    else return (running as Promise<unknown>).then(done, (error: unknown) => fail(target, error))
  } catch (error) {
    fail(target, error)
  }
}

/**
 * Evaluates what `target` imports, then `target`, in Node's order: a module with no top-level `await` under it runs
 * before this returns. `active` holds the modules of this walk, so a cycle is entered once.
 */
function evaluate (target: ModuleRecord, active: Set<ModuleRecord>): void | Promise<void> {
  if (target.failure !== undefined) throw target.failure.error
  if (target.state === 'done' || active.has(target)) return
  if (target.state === 'evaluating') return target.pending
  active.add(target)
  target.state = 'evaluating'
  const waits: Array<Promise<void>> = []
  try {
    for (const dep of target.deps) {
      const pending = evaluate(dep, active)
      if (pending !== undefined) waits.push(pending)
    }
  } catch (error) {
    fail(target, error)
  }
  const result = waits.length === 0
    ? run(target)
    : Promise.all(waits).then(async () => { await run(target) }, (error: unknown) => fail(target, error))
  if (result === undefined) return
  target.pending = result
  return result
}

// ---- import()

function attributesOf (options: unknown): Attributes {
  if (options === undefined) return {}
  if (options === null || (typeof options !== 'object' && typeof options !== 'function')) throw new TypeError('The second argument to import() must be an object')
  const given = (options as { with?: unknown }).with
  if (given === undefined) return {}
  if (given === null || (typeof given !== 'object' && typeof given !== 'function')) throw new TypeError("The 'with' option must be an object")
  const attributes: Attributes = {}
  for (const [key, value] of Object.entries(given)) {
    if (typeof value !== 'string') throw new TypeError('Import attribute value must be a string')
    attributes[key] = value
  }
  return attributes
}

const ENGINE_SPECIFIER = /^(?:https?|blob):/i

async function load (loader: Loader, root: ModuleRecord): Promise<Record<string, unknown>> {
  const graph = await linkGraph(loader, root)
  for (const one of graph) instantiate(loader, one)
  await Promise.all(graph.map((one) => one.instantiated))
  // A name nothing gives is refused before any module of the graph runs, as at Node's link step.
  for (const one of graph) if (one.state === 'new') checkImports(one)
  for (const one of graph) fillModule(one)
  const pending = evaluate(root, new Set())
  if (pending !== undefined) await pending
  return root.namespace
}

/**
 * A forked child or a thread ends once nothing holds it, and a load on its way is what Node's own event loop waits for:
 * without a hold, a child exits 0 before a refused `import()` is heard. The hold is let go a task later, after the
 * platform has reported a rejection nothing handled.
 */
async function held<T> (load: () => Promise<T>): Promise<T> {
  const liveness = (globalThis as unknown as Record<symbol, { ref: () => void, unref: () => void } | undefined>)[FORK_LIVENESS_SYMBOL]
  liveness?.ref()
  try {
    return await load()
  } finally {
    if (liveness !== undefined) setTimeout(() => { liveness.unref() }, 0)
  }
}

/** `import(specifier, options)` as the module at `parentURL` writes it. */
/** What the build holds, unrun, for the script at `specifier` (bundler/child-modules.ts), in the shape `import()` of a CommonJS file gives. */
function bundledModule (specifier: unknown): { readonly value: unknown } | undefined {
  const held = (globalThis as unknown as Record<symbol, Map<string, () => unknown> | undefined>)[Symbol.for('orivon.module.bundled')]
  if (held === undefined) return undefined
  const text = String(specifier)
  const load = held.get(text.startsWith('file://') ? decodeURIComponent(text.slice(7)) : text)
  if (load === undefined) return undefined
  const found = load()
  return { value: { ...(typeof found === 'object' && found !== null ? found : {}), default: (found as { __esModule?: unknown, default?: unknown } | null)?.__esModule === true ? (found as { default?: unknown }).default : found } }
}

async function importModule (loader: Loader, specifier: unknown, parentURL: string, options: unknown): Promise<unknown> {
  const bundled = bundledModule(specifier)
  if (bundled !== undefined) return bundled.value
  return await held(async () => await importAs(loader, specifier, parentURL, options))
}

async function importAs (loader: Loader, specifier: unknown, parentURL: string, options: unknown): Promise<unknown> {
  const request = `${specifier as string}`
  if (ENGINE_SPECIFIER.test(request)) return await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ request)
  const attributes = attributesOf(options)
  await loader.ready()
  return await load(loader, await moduleFor(loader, request, parentURL, attributes))
}

function directoryUrl (): string {
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? '/'
  return pathToFileURL(cwd.endsWith('/') ? cwd : `${cwd}/`).href
}

/**
 * A non-literal `import()` of the app's bundle. A relative specifier and an `https:` URL are the engine's; so is a
 * path or a bare name that names none of the app's files, since the site or an import map may serve it.
 */
export async function importFromBundle (native: Native, specifier: unknown, options?: unknown): Promise<unknown> {
  return await held(async () => await fromBundle(native, specifier, options))
}

async function fromBundle (native: Native, specifier: unknown, options: unknown): Promise<unknown> {
  const request = `${specifier as string}`
  const engine = async (): Promise<unknown> => await (options === undefined ? native(request) : native(request, options))
  if (ENGINE_SPECIFIER.test(request) || /^\.\.?(?:\/|$)/.test(request)) return await engine()
  const bundled = bundledModule(request)
  if (bundled !== undefined) return bundled.value
  const attributes = attributesOf(options)
  await mainLoader.ready()
  let root: ModuleRecord
  try {
    root = await moduleFor(mainLoader, request, directoryUrl(), attributes)
  } catch (error) {
    const servable = isAbsolute(request) || !/^[a-z][a-z0-9+.-]*:/i.test(request)
    // A scheme the loader does not serve, `ipfs:` or `web3:` among them, is the engine's to answer.
    if ((error as { code?: string }).code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME') return await engine()
    if (!servable || (error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw error
    return await engine().catch(() => { throw error })
  }
  return await load(mainLoader, root)
}

/** What `specifier` in a module at `parentURL` names: its URL, as the app's imports resolve it before any hook. */
export function resolveImport (specifier: string, parentURL: string): { url: string, format?: string | null } {
  return defaultResolution(specifier, parentURL)
}

/** `import(specifier)` of a module at `parentURL`, through the app's module map and hooks. */
export async function importModuleFrom (specifier: string, parentURL: string): Promise<unknown> {
  return await importModule(mainLoader, specifier, parentURL, undefined)
}

// ---- register

interface RegisterOptions { parentURL?: string | URL, data?: unknown, transferList?: Transferable[] }
interface HookModule { resolve?: LoaderHooks['resolve'], load?: LoaderHooks['load'], initialize?: (data: unknown) => unknown }

/**
 * The clone of `data` a hook's `initialize` is given. A port of `worker_threads` is not one the engine can transfer, and
 * the hooks run on this thread, so data with a transfer list the engine refuses is given as it is.
 */
function cloneFor (data: unknown, transfer: Transferable[] | undefined): unknown {
  if (transfer === undefined) return structuredClone(data)
  try {
    return structuredClone(data, { transfer })
  } catch (error) {
    if ((error as Error).name !== 'DataCloneError') throw error
    return data
  }
}

/**
 * `module.register(specifier, parentURL, options)`: the module's `resolve` and `load` join the chain every later
 * `import()` of the app goes through. The specifier is resolved before this returns, as in Node; the module is
 * evaluated, and its `initialize` given a clone of `data`, before the next `import()` does anything else.
 */
export function register (specifier: unknown, parentURL: unknown = undefined, options?: RegisterOptions): void {
  if (parentURL !== null && typeof parentURL === 'object' && !(parentURL instanceof URL)) {
    options = parentURL as RegisterOptions
    parentURL = options.parentURL
  }
  if (typeof specifier !== 'string' && !(specifier instanceof URL)) throw invalidArgType('specifier', 'of type string', specifier)
  const name = `${specifier as string}`
  const parent = parentURL === undefined || parentURL === null ? 'data:' : `${parentURL as string}`
  const data = options?.data === undefined ? undefined : cloneFor(options.data, options.transferList)
  // The hook module among the app's files is the one Node would load; the one the bundle holds answers when there is none.
  let bundled = (globalThis as { [HOOK_MODULES]?: Map<string, () => Promise<unknown>> })[HOOK_MODULES]?.get(name)
  let url: string | undefined
  try {
    url = defaultResolution(name, parent).url
    bundled = undefined
  } catch (error) {
    if (bundled === undefined) throw error
  }
  registering = registering.then(async () => {
    // A hook module meets the hooks registered before it, in the one module map of the hooks, as on Node's loader thread:
    // a module registered twice is one instance, whose `initialize` runs again.
    const earlier = registered.slice()
    const own: Loader = { ...hookModules, hooks: () => earlier, ready: registerMoreBuiltins }
    const loaded = await (bundled === undefined ? load(own, await moduleFor(own, url as string, parent, {})) : bundled()) as HookModule
    if (typeof loaded.initialize === 'function') await loaded.initialize(data)
    registered.push({ name, resolve: loaded.resolve, load: loaded.load })
  }).catch((error: unknown) => { registrationFailure ??= { error } })
}

compileImports.rewrite = rewriteDynamicImports
compileImports.isModule = looksLikeModule
compileImports.requireEsm = requireEsm
compileImports.runEsm = runEsm
compileImports.from = (filename) => async (specifier, options) => await importModule(mainLoader, specifier, pathToFileURL(filename).href, options)
