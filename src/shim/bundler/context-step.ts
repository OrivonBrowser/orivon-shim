// What the plugin does so that `AsyncLocalStorage` and the ids of async_hooks follow an `await`: it looks whether the
// app asks for them, puts the carrier first in the bundle when it does, and rewrites the app's async functions as a
// step of the source pass (context-transform.ts says how). A bundle that needs none of it is left as it was.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules and files of this package.

import { readFileSync, realpathSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader, Plugin, PluginBuild } from 'esbuild'
import { insert, mayCarry, ownMappings, shiftMappings, transform } from './context-transform.ts'
import type { Insertion } from './context-transform.ts'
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

/** `made`, which is `read` with the insertions, with an inline map that leads back to where `read`'s own map led, or else to `read`. */
function withMap (read: string, made: string, insertions: readonly Insertion[], file: string): string {
  const own = mapOf(read, file)
  const map: SourceMap = own === undefined
    ? { version: 3, sources: [file.split(sep).join('/')], sourcesContent: [read], names: [], mappings: ownMappings(read, insertions) }
    : { ...own, mappings: shiftMappings(own.mappings, read, insertions) }
  const comment = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
  return MAP_COMMENT.test(made) ? made.replace(MAP_COMMENT, () => comment) : `${made}\n${comment}\n`
}

/** The calls made into JavaScript; undefined where the file needs none. */
function carried (code: string, file: string, maps: boolean): string | undefined {
  const done = transform(code, loadAcorn().parse)
  if (done === undefined) return undefined
  return maps ? withMap(code, done.code, done.insertions, file) : done.code
}

/** The files another plugin handed to `carryContext`: the warning at the end of a build leaves them out. */
const handedOver = new Set<string>()

const realPath = (file: string): string => {
  try { return realpathSync(file) } catch { return file }
}

/**
 * The same step for a file another esbuild plugin loaded, which this plugin's pass never sees: hand it what that
 * plugin is about to return, as JavaScript or as TypeScript with no `enum`, JSX or parameter property. It answers the
 * text to return in its place, under the same loader, or `source` itself where there is nothing to carry.
 */
export function carryContext (source: string, file: string): string {
  handedOver.add(realPath(file))
  if (!mayCarry(source)) return source
  let read = source
  if (/\.[cm]?ts$/.test(file)) read = loadAmaro().transformSync(source, { mode: 'strip-only' }).code
  const done = transform(read, loadAcorn().parse)
  return done === undefined ? source : insert(source, done.insertions)
}

export interface Context {
  /** The step of the source pass, to run after every other one; undefined where the build asked for none. */
  readonly step: SourceStep | undefined
  /** The same for one of the shim's own files, over the JavaScript the plugin compiled it to. */
  readonly shimFile: (code: string, file: string) => Promise<string>
}

export function registerContext (build: PluginBuild, asked: boolean | 'auto', packageSources: string, shimNames: ReadonlySet<string>, isShimPlugin: (plugin: Plugin) => boolean): Context {
  if (asked === false) return { step: undefined, shimFile: async (code) => code }
  const maps = (): boolean => build.initialOptions.sourcemap !== undefined && build.initialOptions.sourcemap !== false
  let needed: Promise<boolean> | undefined
  const isNeeded = async (): Promise<boolean> => await (needed ??= asked === true ? Promise.resolve(true) : scan(build, shimNames, isShimPlugin))
  /** The files the step was given, and the ones it could not read. */
  const seen = new Set<string>()
  const unread = new Set<string>()

  build.onStart(() => {
    needed = undefined
    seen.clear()
    unread.clear()
  })
  // The carrier is evaluated before any module of the bundle. Where nothing needs it, the injected module is empty.
  if (build.initialOptions.bundle === true) {
    build.initialOptions.inject = [...build.initialOptions.inject ?? [], INJECTED]
    build.onResolve({ filter: new RegExp(`^${INJECTED}$`) }, async () => await isNeeded()
      ? { path: CARRIER }
      : { path: INJECTED, namespace: EMPTY_NAMESPACE, sideEffects: false })
    build.onLoad({ filter: /.*/, namespace: EMPTY_NAMESPACE }, () => ({ contents: '', loader: 'js' }))
    // To name the files that hold an `await` and reached the bundle by another plugin's `onLoad`.
    build.initialOptions.metafile = true
  }
  build.onEnd(async (result) => {
    if (result.metafile === undefined || needed === undefined || !await needed) return undefined
    const root = build.initialOptions.absWorkingDir ?? process.cwd()
    const missed: string[] = []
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
    }
    if (missed.length === 0) return undefined
    return { warnings: [{ text: `AsyncLocalStorage does not follow an await in these files, which another plugin loaded or the shim could not parse (hand them to carryContext from @orivon/shim/plugin): ${missed.sort().join(', ')}` }] }
  })

  const step: SourceStep = {
    wants: mayCarry,
    async apply (source, file, loader): Promise<string | StepResult | undefined> {
      seen.add(file)
      if (!await isNeeded()) return undefined
      try {
        if (loader === 'js') return carried(source, file, maps())
        if (loader === 'ts') {
          // Blanking the types keeps every position, so the calls go into the original and its loader stays.
          let blanked: string | undefined
          try { blanked = loadAmaro().transformSync(source, { mode: 'strip-only' }).code } catch { blanked = undefined }
          if (blanked !== undefined) {
            const done = transform(blanked, loadAcorn().parse)
            if (done === undefined) return undefined
            const made = insert(source, done.insertions)
            return maps() ? withMap(source, made, done.insertions, file) : made
          }
        }
        // JSX, an enum, a parameter property: compiled as the build would, under the file's own tsconfig.json.
        const code = await compile(build, source, file, loader, maps())
        const made = carried(code, file, maps())
        return made === undefined ? undefined : { contents: made, loader: 'js' }
      } catch {
        unread.add(file) // The build reports what is wrong with it, or it is syntax only esbuild reads.
        return undefined
      }
    }
  }

  return {
    step,
    async shimFile (code, file) {
      if (file.startsWith(CARRIER_FOLDER) || !mayCarry(code) || !await isNeeded()) return code
      return carried(code, file, maps()) ?? code
    }
  }
}

/** One file as the build would compile it: the build's JSX settings, and the `tsconfig.json` of the file's folder. */
async function compile (build: PluginBuild, source: string, file: string, loader: Loader, maps: boolean): Promise<string> {
  const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, absWorkingDir } = build.initialOptions
  const given = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, absWorkingDir }).filter(([, value]) => value !== undefined))
  const one = await build.esbuild.build({
    ...given,
    entryPoints: [file],
    bundle: false,
    write: false,
    sourcemap: maps ? 'inline' : false,
    logLevel: 'silent',
    plugins: [{ name: 'orivon-shim-compile', setup (b) { b.onLoad({ filter: /.*/ }, () => ({ contents: source, loader })) } }]
  })
  return one.outputFiles![0]!.text
}

/** Whether the app's own graph asks for a context module: a build of it alone, nothing written, what the shim provides left outside. */
async function scan (build: PluginBuild, shimNames: ReadonlySet<string>, isShimPlugin: (plugin: Plugin) => boolean): Promise<boolean> {
  const { inject: _inject, plugins = [], ...options } = build.initialOptions
  let needed = false
  const quiet = (): void => {}
  const others: Plugin[] = plugins.filter((plugin) => !isShimPlugin(plugin)).map((plugin) => ({
    name: plugin.name,
    setup: (b: PluginBuild) => plugin.setup(new Proxy(b, { get: (target, key) => key === 'onEnd' || key === 'onStart' || key === 'onDispose' ? quiet : target[key as keyof PluginBuild] }))
  }))
  const look: Plugin = {
    name: 'orivon-shim-scan',
    setup (b) {
      b.onResolve({ filter: /^[^./]/ }, ({ path }) => {
        if (CONTEXT_MODULE.test(path) && (path.startsWith('node:') || path !== 'test')) needed = true
        return path.startsWith('node:') || BUILTINS.has(path) || shimNames.has(path) || PLUGIN_ONLY.test(path) ? { path, external: true } : undefined
      })
      b.onLoad({ filter: /\.node$/ }, () => ({ contents: '' }))
      b.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: 'file' }, ({ path }) => {
        const source = readFileSync(path, 'utf8')
        // p-queue asks for the module by name at run time, which no import shows.
        if (CONTEXT_WORDS.test(source) || (source.includes('getBuiltinModule') && source.includes('async_hooks'))) needed = true
        return undefined
      })
    }
  }
  try {
    await build.esbuild.build({ ...options, plugins: [look, ...others], bundle: true, write: false, sourcemap: false, minify: false, metafile: false, treeShaking: false, splitting: false, logLevel: 'silent', ...(options.outfile === undefined && options.outdir === undefined ? { outdir: 'orivon-shim-scan' } : {}) })
  } catch {
    return true // A graph the scan cannot follow is taken to need it.
  }
  return needed
}
