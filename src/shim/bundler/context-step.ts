// What the plugin does so that `AsyncLocalStorage` and the ids of async_hooks follow an `await`: it looks whether the
// app asks for them, puts the carrier first in the bundle when it does, and rewrites the app's async functions as a
// step of the source pass (context-transform.ts says how). A bundle that needs none of it is left as it was.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules and files of this package.

import { readFileSync, realpathSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader, PartialMessage, Plugin, PluginBuild } from 'esbuild'
import { AWAIT_USING, mayCarry, ownMappings, shiftMappings, transform } from './context-transform.ts'
import type { Insertion, Left, Notes } from './context-transform.ts'
import type { ReplacedPackages } from './replace.ts'
import { loadAcorn } from './source-pass.ts'
import type { SourceStep, StepResult } from './source-pass.ts'

const INJECTED = 'orivon-shim-context'
const EMPTY_NAMESPACE = 'orivon-shim-no-context'
const CARRIER = fileURLToPath(new URL('../async-context/carrier.ts', import.meta.url))
const CARRIER_FOLDER = `${dirname(CARRIER)}${sep}`

/** The modules that hand an app the context, and the words that reach one of them by another way. */
const CONTEXT_MODULE = /^(?:node:)?(?:async_hooks|domain|test)$/
const CONTEXT_WORDS = /\b(?:promiseHooks|EventEmitterAsyncResource)\b/

/** Specifiers only the plugin itself can resolve: the scan leaves them outside. */
const PLUGIN_ONLY = /^(?:electron|better-sqlite3|@electron\/remote\/main|@sqlite\.org\/sqlite-wasm|orivon-node-shim\/.*)$/

const BUILTINS = new Set(builtinModules)

const loadAmaro = (): { transformSync: (code: string, options: { mode: 'strip-only' }) => { code: string } } => createRequire(import.meta.url)('amaro')

interface SourceMap { version: 3, sources: string[], names: string[], mappings: string, sourcesContent?: Array<string | null> }

const MAP_COMMENT = /\/\/[#@] sourceMappingURL=([^\s'"]+)[ \t]*(?=\r?\n?\s*$)/

/** The map `text` names at its end, or undefined. */
function mapOf (text: string, file: string): SourceMap | undefined {
  const url = MAP_COMMENT.exec(text)?.[1]
  if (url === undefined) return undefined
  try {
    const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/.exec(url)
    const json = inline === null ? readFileSync(resolve(dirname(file), decodeURIComponent(url)), 'utf8') : inline[1] === undefined ? decodeURIComponent(inline[2]!) : Buffer.from(inline[2]!, 'base64').toString('utf8')
    return JSON.parse(json) as SourceMap
  } catch {
    return undefined
  }
}

/** `made`, which is `read` with the insertions, with an inline map that leads back to where `read`'s own map led, or else to `source`, whose positions `read` keeps. */
function withMap (read: string, made: string, insertions: readonly Insertion[], file: string, source: string): string {
  const own = mapOf(read, file)
  const map: SourceMap = own === undefined
    ? { version: 3, sources: [file.split(sep).join('/')], sourcesContent: [source], names: [], mappings: ownMappings(read, insertions) }
    : { ...own, mappings: shiftMappings(own.mappings, read, insertions) }
  const comment = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
  return MAP_COMMENT.test(made) ? made.replace(MAP_COMMENT, () => comment) : `${made}\n${comment}\n`
}

/** `code` with the calls made into it, and a map where the build makes them; undefined where the file needs none. */
function carried (code: string, file: string, maps: boolean, notes?: Notes, source: string = code): string | undefined {
  const done = transform(code, loadAcorn().parse, notes)
  if (done === undefined) return undefined
  return maps ? withMap(code, done.code, done.insertions, file, source) : done.code
}

/**
 * TypeScript with its types turned into blanks, so that every position stays. It goes on as TypeScript, whose unused
 * imports a build leaves out; the types cannot stay, since a call may end where `as T` begins. Throws on what blanks
 * cannot take away: an enum, a parameter property, a namespace.
 */
const blanked = (source: string): string => loadAmaro().transformSync(source, { mode: 'strip-only' }).code

/** `left`, for a person: where each function is, in the text they wrote. */
const places = (source: string, left: readonly Left[]): string[] => left.map(({ position, why }) => `line ${source.slice(0, position).split('\n').length} ${why}`)

/** The files handed over outside the source pass (`carryContext`, `loadedAsIs`), which the warning at the end of a build leaves out, with the functions left as written in them. */
const handedOver = new Map<string, readonly string[]>()

const realPath = (file: string): string => {
  try { return realpathSync(file) } catch { return file }
}

/**
 * A file the plugin loads by itself and leaves as it is, so the warning at the end of a build does not name it: the
 * SQLite engine, whose own `await`s run while it starts and reach no callback of the app's.
 */
export function loadedAsIs (file: string): void {
  handedOver.set(realPath(file), [])
}

/**
 * The same step for a file another esbuild plugin loaded, which this plugin's pass never sees: hand it what that
 * plugin is about to return, as JavaScript or as TypeScript with no `enum`, JSX, decorator or parameter property. It
 * answers the text to return in its place, under the same loader. That is `source` itself where there is nothing to
 * carry, and where the text cannot be read, which the build then names in a warning.
 */
export function carryContext (source: string, file: string): string {
  const real = realPath(file)
  handedOver.set(real, [])
  if (!mayCarry(source)) return source
  const notes: Notes = { left: [] }
  try {
    const made = carried(/\.[cm]?ts$/.test(file) ? blanked(source) : source, file, false, notes)
    handedOver.set(real, places(source, notes.left))
    return made ?? source
  } catch {
    handedOver.delete(real)
    return source
  }
}

export interface Context {
  /** The step of the source pass, to run after every other one; undefined where the build asked for none. */
  readonly step: SourceStep | undefined
  /** The same for one of the shim's own files, over the JavaScript the plugin compiled it to. */
  readonly shimFile: (code: string, file: string) => Promise<string>
  /** Whether a file of the app's own graph names `Atomics.wait`. */
  readonly waits: () => Promise<boolean>
}

/** `Atomics.wait` as a file writes it: the spellings esbuild's `inject` replaces. */
const NAMES_ATOMICS_WAIT = /\bAtomics\s*(?:\??\.\s*wait\b|\[\s*["'`]wait["'`])/

export function registerContext (build: PluginBuild, asked: boolean | 'auto', packageSources: string, shimNames: ReadonlySet<string>, isShimPlugin: (plugin: Plugin) => boolean, replaced: ReplacedPackages, apart: (file: string) => boolean): Context {
  // One walk of the app's graph answers every question a build asks of it.
  let scanned: Promise<Scanned> | undefined
  const look = async (): Promise<Scanned> => await (scanned ??= scan(build, shimNames, isShimPlugin, replaced, apart))
  const waits = async (): Promise<boolean> => (await look()).waits
  build.onStart(() => { scanned = undefined })
  // Without a bundle there is nowhere to put the carrier, and a call of it would end the program.
  if (asked === false || build.initialOptions.bundle !== true) {
    if (asked !== false) {
      build.onStart(async () => {
        if (asked === true || (await look()).context) await tell(build, [{ text: 'AsyncLocalStorage does not follow an await in what this build writes: only a bundle (`bundle: true`) can hold what carries it.' }])
      })
    }
    return { step: undefined, shimFile: async (code) => code, waits }
  }
  const maps = (): boolean => build.initialOptions.sourcemap !== undefined && build.initialOptions.sourcemap !== false
  let needed: Promise<boolean> | undefined
  const isNeeded = async (): Promise<boolean> => await (needed ??= asked === true ? Promise.resolve(true) : look().then((found) => found.context))
  /** The files the step was given, and the ones it could not read. */
  const seen = new Set<string>()
  const unread = new Set<string>()
  /** The functions left as they were written, by file. */
  const left = new Map<string, readonly string[]>()

  build.onStart(() => {
    needed = undefined
    seen.clear()
    unread.clear()
    left.clear()
  })
  // The carrier is evaluated before any module of the bundle. Where nothing needs it, the injected module is empty.
  build.initialOptions.inject = [...build.initialOptions.inject ?? [], INJECTED]
  build.onResolve({ filter: new RegExp(`^${INJECTED}$`) }, async () => await isNeeded()
    ? { path: CARRIER }
    : { path: INJECTED, namespace: EMPTY_NAMESPACE, sideEffects: false })
  build.onLoad({ filter: /.*/, namespace: EMPTY_NAMESPACE }, () => ({ contents: '', loader: 'js' }))
  // To name the files that hold an `await` and reached the bundle by another plugin's `onLoad`.
  build.initialOptions.metafile = true
  build.onEnd(async (result) => {
    if (result.metafile === undefined || needed === undefined || !await needed) return undefined
    const root = build.initialOptions.absWorkingDir ?? process.cwd()
    const missed: string[] = []
    const functions: string[] = []
    for (const input of Object.keys(result.metafile.inputs)) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(input)) continue
      const file = join(root, input)
      let real: string
      let source: string
      try {
        real = realpathSync(file)
        source = readFileSync(real, 'utf8')
      } catch {
        continue // Not a file of the disk: a module of a plugin's own namespace.
      }
      if (real.startsWith(packageSources) || !/\bawait\b/.test(source) || source.includes('$os$')) continue
      if ((!seen.has(real) && !handedOver.has(real)) || unread.has(real)) missed.push(input)
      const places = left.get(real) ?? handedOver.get(real) ?? []
      if (places.length > 0) functions.push(`${input} (${places.join('; ')})`)
    }
    const warnings: PartialMessage[] = []
    if (missed.length > 0) warnings.push({ text: `AsyncLocalStorage does not follow an await in these files, which another plugin loaded or the shim could not parse (hand them to carryContext from orivon-shim/plugin): ${missed.sort().join(', ')}` })
    if (functions.length > 0) warnings.push({ text: `AsyncLocalStorage does not follow an await in these functions, which are left as they were written since carrying it would change what they do: ${functions.sort().join(', ')}` })
    if (warnings.length === 0) return undefined
    await tell(build, warnings)
    return { warnings }
  })

  const step: SourceStep = {
    wants: mayCarry,
    async apply (source, file, loader): Promise<string | StepResult | undefined> {
      const real = realPath(file)
      seen.add(real)
      if (!await isNeeded()) return undefined
      const notes: Notes = { left: [] }
      let made: string | undefined
      let read = false
      if (loader === 'js' || loader === 'ts') {
        try {
          made = carried(loader === 'ts' ? blanked(source) : source, file, maps(), notes, source)
          read = true
        } catch { /* Syntax only a compiler takes away. */ }
        if (read && !notes.left.some(({ why }) => why === AWAIT_USING)) {
          left.set(real, places(source, notes.left))
          return made
        }
      }
      // JSX, an enum, a parameter property, a decorator, an `await using`: compiled as the build would, under the
      // file's own tsconfig.json, with the last two rewritten into what every engine runs.
      const compiled: Notes = { left: [] }
      try {
        const code = await compile(build, source, file, loader, maps())
        const done = carried(code, file, maps(), compiled)
        left.set(real, compiled.left.map(({ why }) => `a function ${why}`))
        // Still TypeScript where it was: a build forgives a name it imports that was only a type there.
        return done === undefined ? undefined : { contents: done, loader: loader === 'ts' || loader === 'tsx' ? 'ts' : 'js' }
      } catch {
        if (read) left.set(real, places(source, notes.left))
        else unread.add(real) // The build reports what is wrong with it, or it is syntax only esbuild reads.
        return made
      }
    }
  }

  return {
    waits,
    step,
    async shimFile (code, file) {
      if (file.startsWith(CARRIER_FOLDER) || !mayCarry(code) || !await isNeeded()) return code
      return carried(code, file, maps()) ?? code
    }
  }
}

/** Shows `warnings` where esbuild shows its own: it prints none of those a plugin returns at the end of a build. */
async function tell (build: PluginBuild, warnings: PartialMessage[]): Promise<void> {
  if (['silent', 'error'].includes(build.initialOptions.logLevel ?? 'warning')) return
  for (const text of await build.esbuild.formatMessages(warnings, { kind: 'warning', color: process.stderr.isTTY })) console.warn(text.trimEnd())
}

/**
 * One file as the build would compile it: the build's JSX settings, its names, and the `tsconfig.json` of the file's
 * folder. A decorator and a `using` are always compiled: acorn reads no decorator, and the engine awaits the disposers
 * of an `await using` where no call can be put.
 */
async function compile (build: PluginBuild, source: string, file: string, loader: Loader, maps: boolean): Promise<string> {
  const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, keepNames, absWorkingDir } = build.initialOptions
  const given = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, keepNames, absWorkingDir }).filter(([, value]) => value !== undefined))
  const one = await build.esbuild.build({
    ...given,
    supported: { ...build.initialOptions.supported, decorators: false, using: false },
    charset: 'utf8',
    entryPoints: [file],
    bundle: false,
    write: false,
    sourcemap: maps ? 'inline' : false,
    logLevel: 'silent',
    plugins: [{ name: 'orivon-shim-compile', setup (b) { b.onLoad({ filter: /.*/ }, () => ({ contents: source, loader })) } }]
  })
  return one.outputFiles![0]!.text
}

interface Scanned {
  /** The graph asks for a context module. */
  readonly context: boolean
  readonly waits: boolean
}

/** What the app's own graph asks for: a build of it alone, nothing written, what the shim provides left outside. */
async function scan (build: PluginBuild, shimNames: ReadonlySet<string>, isShimPlugin: (plugin: Plugin) => boolean, replaced: ReplacedPackages, apart: (file: string) => boolean): Promise<Scanned> {
  const { inject: _inject, plugins = [], ...options } = build.initialOptions
  let needed = false
  let waits = false
  const quiet = (): void => {}
  const others: Plugin[] = plugins.filter((plugin) => !isShimPlugin(plugin)).map((plugin) => ({
    name: plugin.name,
    setup: (b: PluginBuild) => plugin.setup(new Proxy(b, { get: (target, key) => key === 'onEnd' || key === 'onStart' || key === 'onDispose' ? quiet : target[key as keyof PluginBuild] }))
  }))
  const look: Plugin = {
    name: 'orivon-shim-scan',
    setup (b) {
      b.onResolve({ filter: /^[^./]/ }, ({ path, resolveDir, importer }) => {
        // A replaced package's own code is not in the bundle: the module that answers for it is walked in its place.
        const file = replaced.answer(path, resolveDir, importer)
        if (file !== undefined) return { path: file }
        if (CONTEXT_MODULE.test(path) && (path.startsWith('node:') || path !== 'test')) needed = true
        return path.startsWith('node:') || BUILTINS.has(path) || shimNames.has(path) || PLUGIN_ONLY.test(path) ? { path, external: true } : undefined
      })
      b.onLoad({ filter: /\.node$/ }, () => ({ contents: '' }))
      b.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: 'file' }, ({ path }) => {
        // A file that runs apart is no part of the app's graph.
        if (apart(path)) return { contents: '' }
        const source = readFileSync(path, 'utf8')
        if (NAMES_ATOMICS_WAIT.test(source)) waits = true
        // p-queue asks for the module by name at run time, which no import shows.
        if (CONTEXT_WORDS.test(source) || (source.includes('getBuiltinModule') && source.includes('async_hooks'))) needed = true
        return undefined
      })
    }
  }
  try {
    await build.esbuild.build({ ...options, plugins: [look, ...others], bundle: true, write: false, sourcemap: false, minify: false, metafile: false, treeShaking: false, splitting: false, logLevel: 'silent', ...(options.outfile === undefined && options.outdir === undefined ? { outdir: 'orivon-shim-scan' } : {}) })
  } catch {
    return { context: true, waits: true } // A graph the scan cannot follow is taken to need both.
  }
  return { context: needed, waits }
}
