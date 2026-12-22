// `module.registerHooks`: the synchronous `resolve` and `load` hooks of Node 24.11.1's
// lib/internal/modules/customization_hooks.js, over the two seams `module-hooks.ts` gives the loader. The chain, its
// context objects, its validation and its error codes are Node's; Node's primordials are written as the methods they
// call. A `require` that the shim's loader serves meets a hook, and so does an `import()` it serves (module-import.ts);
// the engine's own `import()` reaches none.
//
// Derived from Node, copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { dirname, isAbsolute } from 'path/posix'
import { receivedText } from '../arg-errors.js'
import { readFileSync } from '../fs/fs.js'
import { validateFunction } from '../fs/validators.js'
import { SHIM_MODULE_MAP } from '../module-map.js'
import { codedError } from '../node-errors.js'
import { inspect } from './util.js'
import type { LoadResult } from './module-hooks.js'
import { fileURLToPath, pathToFileURL } from './url.js'
import { isAnyArrayBuffer, isArrayBufferView } from './util-types.js'

interface ResolveResult { url: string, format?: string | null | undefined, importAttributes?: object | undefined, shortCircuit?: boolean }
interface LoadAnswer { format?: string | null | undefined, source: unknown, shortCircuit?: boolean }
type NextResolve = (specifier: string, context?: Partial<ModuleResolveContext>) => ResolveResult
type NextLoad = (url: string, context?: Partial<ModuleLoadContext>) => LoadAnswer
type ResolveHook = (specifier: string, context: ModuleResolveContext, nextResolve: NextResolve) => ResolveResult
type LoadHook = (url: string, context: ModuleLoadContext, nextLoad: NextLoad) => LoadAnswer

/** The conditions a `require` carries, the one frozen array Node hands every hook of every request. */
const CJS_CONDITIONS: readonly string[] = Object.freeze(['require', 'node', 'node-addons', 'module-sync'])

/** Node's builtin ids as far as this package maps them: the `electron` family is the shim's own and has no `node:` URL. */
const BUILTIN_IDS: ReadonlySet<string> = new Set(
  SHIM_MODULE_MAP.map((entry) => entry.specifier).filter((id) => id !== 'electron' && !id.startsWith('electron/') && !id.startsWith('@electron/'))
)
const SCHEME_ONLY_IDS: ReadonlySet<string> = new Set(SHIM_MODULE_MAP.filter((entry) => entry.prefixOnly === true).map((entry) => entry.specifier))

function canBeRequiredByUsers (id: string): boolean {
  return BUILTIN_IDS.has(id)
}

function canBeRequiredWithoutScheme (id: string): boolean {
  return BUILTIN_IDS.has(id) && !SCHEME_ONLY_IDS.has(id)
}

/** A builtin's id as `require` takes it (`node:fs` and `fs` are `fs`, `node:sqlite` is `sqlite`), or undefined when it names none. */
function normalizeRequirableId (id: string): string | undefined {
  if (id.startsWith('node:')) {
    const normalized = id.slice(5)
    if (canBeRequiredByUsers(normalized)) return normalized
  } else if (canBeRequiredWithoutScheme(id)) {
    return id
  }
  return undefined
}

/** A hook sees a module by URL: a builtin as `node:<id>`, a path as its `file:` URL, any other name as it is. */
export function convertCJSFilenameToURL (filename: string): string {
  if (filename === '' || filename === undefined || filename === null) return filename
  const normalizedId = filename.startsWith('node:') ? filename.slice(5) : filename
  if (canBeRequiredByUsers(normalizedId)) return `node:${normalizedId}`
  if (isAbsolute(filename)) return pathToFileURL(filename).href
  return filename
}

/** The loader's name for what a hook answered: a builtin's id, the path of a `file:` URL, or the URL itself. */
export function convertURLToCJSFilename (url: string): string {
  if (url === '' || url === undefined || url === null) return url
  const builtinId = normalizeRequirableId(url)
  if (builtinId !== undefined) return builtinId
  if (url.startsWith('file://')) return fileURLToPath(url)
  return url
}

/** Node's `determineSpecificType`: how a rejected value is named in an error, the tail of what `receivedText` words. */
export function specificType (value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  // `receivedText` names a constructor-less object "an instance of Object"; Node shows what such an object is. The shim's
  // `util.inspect` does not mark a null prototype, so that case is worded here.
  if (typeof value === 'object' && !(value as { constructor?: { name?: string } }).constructor?.name) {
    if (Object.getPrototypeOf(value) === null) return Object.keys(value).length === 0 ? '[Object: null prototype] {}' : '[Object: null prototype]'
    return inspect(value, { depth: -1 })
  }
  return receivedText(value).slice('Received '.length)
}

export function invalidReturnProperty (input: string, name: string, prop: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_RETURN_PROPERTY_VALUE', `Expected ${input} to be returned for the "${prop}" from the "${name}" hook but got ${specificType(value)}.`)
}

class ModuleResolveContext {
  parentURL: string | undefined
  importAttributes: object | undefined
  conditions: readonly string[]

  constructor (parentURL: string | undefined, importAttributes: object | undefined, conditions: readonly string[]) {
    this.parentURL = parentURL
    this.importAttributes = importAttributes
    this.conditions = conditions
  }
}

class ModuleLoadContext {
  format: string | null | undefined
  importAttributes: object | undefined
  conditions: readonly string[]

  constructor (format: string | null | undefined, importAttributes: object | undefined, conditions: readonly string[]) {
    this.format = format
    this.importAttributes = importAttributes
    this.conditions = conditions
  }
}

// Arrays, for iteration: deleting is rare. A running chain holds the hooks it started with.
const resolveHooks: ModuleHooks[] = []
const loadHooks: ModuleHooks[] = []
const hookId: unique symbol = Symbol('kModuleHooksIdKey')
let nextHookId = 0

class ModuleHooks {
  declare readonly [hookId]: symbol
  declare readonly resolve: ResolveHook | undefined
  declare readonly load: LoadHook | undefined

  constructor (resolve: ResolveHook | undefined, load: LoadHook | undefined) {
    ;(this as { [hookId]: symbol })[hookId] = Symbol(`module-hook-${nextHookId++}`)
    // Always set both, so an unspecified one is an owned `undefined`.
    ;(this as { resolve: ResolveHook | undefined }).resolve = resolve
    ;(this as { load: LoadHook | undefined }).load = load

    if (resolve) resolveHooks.push(this)
    if (load) loadHooks.push(this)

    Object.freeze(this)
  }

  /** Takes this registration out of both chains; a request already running keeps the chain it began with. */
  deregister (): void {
    const id = this[hookId]
    let index = resolveHooks.findIndex((hook) => hook[hookId] === id)
    if (index !== -1) resolveHooks.splice(index, 1)
    index = loadHooks.findIndex((hook) => hook[hookId] === id)
    if (index !== -1) loadHooks.splice(index, 1)
    if (resolveHooks.length === 0) resolutions.clear()
  }
}

export type { ModuleHooks }

export function registerHooks (hooks: { resolve?: ResolveHook, load?: LoadHook }): ModuleHooks {
  const { resolve, load } = hooks
  if (resolve) validateFunction(resolve, 'hooks.resolve')
  if (load) validateFunction(load, 'hooks.load')
  return new ModuleHooks(resolve, load)
}

/** One step of a chain: a hook, or the default step the chain ends in. A hook calls the next one with the specifier and the context fields to change. */
type Next<Context extends object, Result> = (arg0: string, context?: Partial<Context>) => Result

/**
 * One chain out of a list of hooks: the default step first, then each hook with the one before it as its `next`. A hook
 * that answers without calling `next` must say `shortCircuit: true`, so a forgotten call is an error and not a silent skip.
 * Every step shares one context, into which the context a hook passes on is merged.
 */
function buildHooks<Context extends object, Result extends { shortCircuit?: unknown }> (
  hooks: readonly ModuleHooks[],
  name: 'load' | 'resolve',
  defaultStep: (arg0: string, context: Context) => Result,
  validate: (arg0: string, context: Context, result: Result) => Result,
  mergedContext: Context
): Next<Context, Result> {
  let lastRunIndex = hooks.length
  function wrapHook (index: number, userHookOrDefault: (arg0: string, context: Context, next: Next<Context, Result> | undefined) => Result, next: Next<Context, Result> | undefined): Next<Context, Result> {
    return function nextStep (arg0, context) {
      lastRunIndex = index
      if (context && context !== mergedContext) Object.assign(mergedContext, context)
      const hookResult = userHookOrDefault(arg0, mergedContext, next)
      if (lastRunIndex > 0 && lastRunIndex === index && !hookResult.shortCircuit) {
        throw invalidReturnProperty('true', name, 'shortCircuit', hookResult.shortCircuit)
      }
      return validate(arg0, mergedContext, hookResult)
    }
  }
  let chain = wrapHook(0, defaultStep, undefined)
  for (let i = 0; i < hooks.length; ++i) {
    chain = wrapHook(i + 1, (hooks[i] as ModuleHooks)[name] as unknown as Parameters<typeof wrapHook>[1], chain)
  }
  return chain
}

function validateResolve (_specifier: string, _context: ModuleResolveContext, result: ResolveResult): ResolveResult {
  const { url, format, importAttributes } = result
  if (typeof url !== 'string') throw invalidReturnProperty('a URL string', 'resolve', 'url', url)
  if (format && typeof format !== 'string') throw invalidReturnProperty('a string', 'resolve', 'format', format)
  if (importAttributes && typeof importAttributes !== 'object') throw invalidReturnProperty('an object', 'resolve', 'importAttributes', importAttributes)
  return { __proto__: null, url, format, importAttributes } as unknown as ResolveResult
}

function validateLoad (url: string, _context: ModuleLoadContext, result: LoadAnswer): LoadAnswer {
  const { source, format } = result
  if (!url.startsWith('node:') && typeof source !== 'string' && !isAnyArrayBuffer(source) && !isArrayBufferView(source) && format !== 'addon') {
    throw invalidReturnProperty('a string, an ArrayBuffer, or a TypedArray', 'load', 'source', source)
  }
  if (typeof format !== 'string' && format !== undefined) throw invalidReturnProperty('a string', 'load', 'format', format)
  return result
}

/** What a hook's resolve chain answered for a path, kept until that path loads: the URL a load hook is called with and the format the resolve hook named. */
const resolutions = new Map<string, { url: string, format: string | null | undefined }>()

/**
 * The path a request resolves to, through the resolve hooks: no hook, the loader's own answer. A hook sees the request as
 * written, the importer as a `file:` URL, and the conditions of a `require`; `defaultResolve` is its last `nextResolve`.
 */
export function resolveThroughHooks (specifier: string, parentFilename: string | undefined, defaultResolve: (specifier: string) => string): string {
  if (resolveHooks.length === 0) {
    if (resolutions.size > 0) resolutions.clear()
    return defaultResolve(specifier)
  }
  const parentURL = parentFilename ? convertCJSFilenameToURL(parentFilename) : undefined
  let defaultResolvedURL: string | undefined
  let defaultResolvedFilename: string | undefined

  // The last nextResolve: the loader's own answer, in the form it gives it (a builtin's id, or a file's path).
  const defaultResolveStep = (request: string, context: ModuleResolveContext): ResolveResult => {
    const conditions = context.conditions
    if (conditions !== undefined && conditions !== CJS_CONDITIONS && !Array.isArray(conditions)) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'context.conditions' expected an array. Received ${inspect(conditions)}`)
    }
    const filename = defaultResolve(request)
    defaultResolvedFilename = filename
    defaultResolvedURL = convertCJSFilenameToURL(filename)
    return { __proto__: null, url: defaultResolvedURL } as unknown as ResolveResult
  }

  const context = new ModuleResolveContext(parentURL, undefined, CJS_CONDITIONS)
  const runner = buildHooks(resolveHooks, 'resolve', defaultResolveStep, validateResolve, context)
  const { url, format } = runner(specifier, context)
  const filename = url === defaultResolvedURL ? defaultResolvedFilename as string : convertURLToCJSFilename(url)
  resolutions.set(filename, { url, format })
  return filename
}

/** The package scope's `type` of a file, as Node's `.js` handler reads it: `module`, `commonjs` or nothing. */
function packageScopeType (filename: string): string | undefined {
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    if (directory.endsWith('/node_modules')) return undefined
    let text: string | undefined
    try {
      text = readFileSync(`${directory === '/' ? '' : directory}/package.json`, 'utf8') as string
    } catch {
      text = undefined
    }
    if (text !== undefined) {
      try {
        const type = (JSON.parse(text) as { type?: unknown }).type
        return type === 'module' || type === 'commonjs' ? type : undefined
      } catch {
        return undefined
      }
    }
    if (directory === '/' || directory === '.') return undefined
  }
}

/** The format Node's extension handlers give a file before any hook: from its extension, and for `.js` from its package scope. */
function formatOfFile (filename: string): string | undefined {
  if (filename.endsWith('.cjs')) return 'commonjs'
  if (filename.endsWith('.mjs')) return 'module'
  if (filename.endsWith('.json')) return 'json'
  if (filename.endsWith('.js')) return packageScopeType(filename)
  return undefined
}

const TEXT_FORMATS: ReadonlySet<string | undefined> = new Set([undefined, 'module', 'commonjs', 'json', 'module-typescript', 'commonjs-typescript', 'typescript'])

let decoder: TextDecoder | undefined

/** The text of a module, or what a load hook gave for a builtin: no source. */
type LoadStep = (filename: string) => LoadResult

/**
 * A module's source and format, through the load hooks: no hook, the loader's own read. A hook sees the module by URL, the
 * format it was resolved or named with, and the conditions of a `require`; `defaultLoad` reads the file behind its last
 * `nextLoad`. A source given as bytes is decoded for a text format.
 */
export function loadThroughHooks (filename: string, defaultLoad: LoadStep): LoadResult {
  const resolved = resolutions.get(filename)
  resolutions.delete(filename)
  if (loadHooks.length === 0) return defaultLoad(filename)

  const url = resolved?.url ?? convertCJSFilenameToURL(filename)
  const originalFormat = resolved?.format ?? formatOfFile(filename)
  let defaultFormat: string | undefined

  // The last nextLoad. The format the context carries comes back unchanged: it is settled only after the whole chain.
  const defaultLoadStep = (urlFromHook: string, context: ModuleLoadContext): LoadAnswer => {
    const filenameFromHook = urlFromHook === url ? filename : convertURLToCJSFilename(urlFromHook)
    const format = context.format
    if (format === 'builtin') return { source: null, format }
    if (!TEXT_FORMATS.has(format ?? undefined)) {
      throw codedError(RangeError, 'ERR_UNKNOWN_MODULE_FORMAT', `Unknown module format: ${String(format)} for URL ${convertCJSFilenameToURL(filenameFromHook)}`)
    }
    const read = defaultLoad(filenameFromHook)
    defaultFormat = read.format
    return { source: read.source, format }
  }

  const context = new ModuleLoadContext(originalFormat, undefined, CJS_CONDITIONS)
  const runner = buildHooks(loadHooks, 'load', defaultLoadStep, validateLoad, context)
  const result = runner(url, context)
  let source = result.source
  const format = result.format
  if (isAnyArrayBuffer(source) || isArrayBufferView(source)) {
    const bytes = isArrayBufferView(source) ? new Uint8Array((source as ArrayBufferView).buffer, (source as ArrayBufferView).byteOffset, (source as ArrayBufferView).byteLength) : new Uint8Array(source as ArrayBuffer)
    if (TEXT_FORMATS.has(format as string)) {
      decoder ??= new TextDecoder()
      source = decoder.decode(bytes)
    } else {
      source = bytes
    }
  }
  return { format: format ?? originalFormat ?? defaultFormat ?? 'commonjs', source: source as string | Uint8Array }
}

/** The conditions an `import` carries. */
export const IMPORT_CONDITIONS: readonly string[] = Object.freeze(['node', 'import', 'module-sync', 'node-addons'])

/**
 * The `registerHooks` chain around one `import()` that this package's loader serves (module-import.ts): the hooks run
 * last registered first, as for a `require`, and `defaultStep` is the last `nextResolve`.
 */
export function hasImportHooks (kind: 'resolve' | 'load'): boolean {
  return (kind === 'resolve' ? resolveHooks : loadHooks).length > 0
}

export function resolveImportThroughHooks (specifier: string, parentURL: string | undefined, attributes: object, defaultStep: (specifier: string, context: ModuleResolveContext) => ResolveResult): ResolveResult {
  const context = new ModuleResolveContext(parentURL, attributes, IMPORT_CONDITIONS)
  if (resolveHooks.length === 0) return defaultStep(specifier, context)
  return buildHooks(resolveHooks, 'resolve', defaultStep, validateResolve, context)(specifier, context)
}

/** The `registerHooks` load chain around one module an `import()` loads; `defaultStep` reads it. */
export function loadImportThroughHooks (url: string, format: string | null | undefined, attributes: object, defaultStep: (url: string, context: ModuleLoadContext) => LoadAnswer): LoadAnswer {
  const context = new ModuleLoadContext(format, attributes, IMPORT_CONDITIONS)
  if (loadHooks.length === 0) return defaultStep(url, context)
  return buildHooks(loadHooks, 'load', defaultStep, validateLoad, context)(url, context)
}

/**
 * Node re-reads every builtin's default object into the named exports of its ES module, so a function patched onto
 * `fs` is what `import { readFile } from 'fs'` then names. The named exports of a shim module are fixed bindings of its
 * own source: there is nothing to re-read, so this does nothing, and a named import keeps the function it was given.
 */
export function syncBuiltinESMExports (): void {
  // Nothing: see above.
}
