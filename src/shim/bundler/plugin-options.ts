// What the plugin's source pass and each of its options add to a build (esbuild-plugin.ts declares them, and README.md
// says what each is for); program-identity.ts's step runs with no option. Like the plugin, this file is erasable TypeScript that
// imports only `node:` modules: index.js is the two files bundled into one.

import { CONSOLE_SETTER, mainConsoleStep } from './main-console.ts'
import { readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader, OnResolveArgs, OnResolveResult, PluginBuild } from 'esbuild'
import type { BundleRole, ShimPluginOptions, StandIn } from './esbuild-plugin.ts'
import { placeName, rootOf } from './places.ts'
import { identityStep } from './program-identity.ts'
import type { Place, PlaceOf } from './program-identity.ts'
import { runtimeImportStep } from './runtime-imports.ts'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

/** The one global of the Electron runtime: `{ env, runtime }`, as `src/shim-electron/seams.ts` declares it. */
const RUNTIME_GLOBAL = 'globalThis.__orivonElectron'

const SHARED_NAMESPACE = 'orivon-shim-shared'
const NAMES_NAMESPACE = 'orivon-shim-shared-names'
const FREE_NAMESPACE = 'orivon-shim-free'
const FREE_PROCESS = 'orivon-shim-free-process'
const STAND_IN_NAMESPACE = 'orivon-shim-stand-in'

/**
 * Rows that stay in the bundle under `modules: 'shared'`, by the name the runtime would hold them under. The SQLite
 * engine starts asynchronously and fetches its WebAssembly file beside the module that holds its code; the runtime is
 * a classic script, which can neither wait for the one nor name the other, so the engine lives in the bundle that
 * opens a database.
 */
const NEVER_SHARED: ReadonlySet<string> = new Set(['node:sqlite'])

export interface OptionHooks {
  /** The changes the options make to an app's files, for the source pass. */
  readonly steps: readonly SourceStep[]
  /**
   * Under `modules: 'shared'`, what a module of the runtime resolves to for the import `args` describes: one of its
   * two stubs, or undefined for a module that stays in the bundle. `specifier` is the name the runtime holds the
   * module under.
   */
  readonly shared: ((specifier: string, args: OnResolveArgs) => OnResolveResult | undefined) | undefined
  /** With `standIns`, what an unmapped built-in resolves to when a package imports it; undefined for the app's own file. */
  readonly standIn: ((args: OnResolveArgs) => OnResolveResult | undefined) | undefined
  /** Where a module's file is, as the bundle names it. */
  readonly placeOf: PlaceOf
}

/**
 * Registers what `options` asks for on `build`, and answers the steps the source pass runs for it. `shimTree` says which
 * files are the shim's or a package it stands on; `packageSources` is the real path of this package's `src/`, with a
 * trailing separator.
 */
export function registerOptions (build: PluginBuild, options: ShimPluginOptions, shimTree: (file: string) => boolean, packageSources: string, virtualRoot: string): OptionHooks {
  const steps: SourceStep[] = []
  if (options.dirname !== undefined) steps.push(dirnameStep(build, options.dirname, options.appRoot))
  const placeOf = placeIn(build, options.dirname, options.appRoot, virtualRoot)
  // A preload runs beside the page's own program, which it does not name.
  if (options.role !== 'preload') steps.push(identityStep(build, placeOf, packageSources))
  steps.push(runtimeImportStep(build, shimTree))
  if (options.modules === 'shared' && options.role === 'main') steps.push(mainConsoleStep(build, shimTree))
  return {
    steps,
    placeOf,
    shared: options.modules === 'shared' ? registerShared(build, options.role ?? 'page') : undefined,
    standIn: options.standIns === undefined ? undefined : registerStandIns(build, options.standIns)
  }
}

// ---- modules: 'shared', and role

/** What `electron` has in a page and not in main (generated/electron-exports.json, which a test holds this equal to). */
export const PAGE_ONLY: readonly string[] = ['contextBridge', 'ipcRenderer', 'webFrame', 'webUtils']

/** The names main asks for that module by. They are one object, in every bundle of main. */
const MAIN_NAMES = ['electron', 'electron/main', 'electron/common', '@electron/remote']

/** A module that is `all`, read and written through, with none of `PAGE_ONLY`; the first that is made is kept for the rest. */
function mainOnly (all: string): string {
  return [
    `const page = new Set(${JSON.stringify(PAGE_ONLY)})`,
    `module.exports = globalThis[Symbol.for('orivon.shim.main-electron')] ??= new Proxy(${all}, {`,
    '  get: (all, name) => page.has(name) ? undefined : all[name],',
    '  has: (all, name) => !page.has(name) && name in all,',
    '  ownKeys: (all) => Reflect.ownKeys(all).filter((name) => !page.has(name)),',
    '  getOwnPropertyDescriptor: (all, name) => page.has(name) ? undefined : Reflect.getOwnPropertyDescriptor(all, name)',
    '})',
    ''
  ].join('\n')
}

/**
 * A module of the runtime, in place of the module itself: `require()` gets the very object the runtime holds, and an
 * `import` reads each name that object owns off it when the name is used. It is CommonJS, which esbuild evaluates at
 * the first `require()` or at the importing module's start, not when the bundle loads. The `process` module is the
 * bundle's own `process`, and main's `console` module main's own `console`: the free names below. Main's `electron` is
 * that one module without the names only a page has: a package tells by `ipcRenderer` that it runs in a page.
 */
function stubSource (specifier: string, role: BundleRole): string {
  if (role === 'main' && MAIN_NAMES.includes(specifier)) return mainOnly(`${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})`)
  return specifier === 'process' || (specifier === 'console' && role === 'main') ? `module.exports = ${specifier}\n` : `module.exports = ${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})\n`
}

/**
 * The names an `import` of a module of the runtime is given beside the ones the module object owns, by the name the
 * runtime holds the module under. Each is a name of Node's module that the module's namespace exports in a bundle
 * that carries the module, and that the module object does not own. In `read`, the object answers it: a member the
 * shim refuses by name when it is called. In `none`, the namespace exports it with no value (`stream.compose`).
 * esbuild's interop copies only the names an object owns, so an import of one would not find it through the stub
 * above. `tests/shared-names.test.ts` holds the file equal to what the modules export.
 */
interface SharedNames {
  readonly read: Readonly<Record<string, readonly string[]>>
  readonly none: Readonly<Record<string, readonly string[]>>
}
const SHARED_NAMES = fileURLToPath(new URL('./shared-names.generated.json', import.meta.url))

/**
 * What an `import` of a module with such names resolves to, in place of the stub above: an ES module over that stub.
 * It exports the names the module object owns as the stub gives them, the object itself as the default, each name
 * to read, read off the object once, as the first module that imports it starts, and each name with no value as
 * `undefined`. Inside it the specifier is the stub above, for the `export *` and for both `require()` calls, so the
 * runtime is asked once, and no sooner than through the stub alone. A runtime that answers no object leaves each
 * name to read `undefined`, as the stub does.
 */
function namesSource (specifier: string, read: readonly string[], none: readonly string[]): string {
  const from = JSON.stringify(specifier)
  return [
    `export * from ${from}`,
    `export default require(${from})`,
    ...(read.length > 0 ? [`export const { ${read.join(', ')} } = require(${from}) ?? {}`] : []),
    ...(none.length > 0 ? [`export const ${none.map((name) => `${name} = void 0`).join(', ')}`] : []),
    ''
  ].join('\n')
}

/** Main's `console`, and the property through which a file that assigns the name writes it (`main-console.ts`). */
const MAIN_CONSOLE = `export let console = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.console("main")\n` +
  `export const ${CONSOLE_SETTER} = /* @__PURE__ */ { get console () { return console }, set console (value) { console = value } }\n`

function registerShared (build: PluginBuild, role: BundleRole): NonNullable<OptionHooks['shared']> {
  // The free name `process`, in every file of the bundle: esbuild's `inject` binds it to this module's export. The
  // call is marked pure and the module free of side effects, so a bundle that never names `process` asks the runtime
  // for none. The build's options are the caller's own object, kept as it was but for this one entry. Main's module
  // exports a `console` beside it: in Electron main's is not the page's, and an app may wrap it.
  const inject = build.initialOptions.inject ?? []
  if (!inject.includes(FREE_PROCESS)) build.initialOptions.inject = [...inject, FREE_PROCESS]
  build.onResolve({ filter: new RegExp(`(?:^|[\\\\/])${FREE_PROCESS}$`) }, () => ({ path: 'process', namespace: FREE_NAMESPACE, sideEffects: false }))
  build.onLoad({ filter: /.*/, namespace: FREE_NAMESPACE }, () => ({
    contents: `export const process = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.process(${JSON.stringify(role)})\n` + (role === 'main' ? MAIN_CONSOLE : ''),
    loader: 'js'
  }))
  build.onLoad({ filter: /.*/, namespace: SHARED_NAMESPACE }, (args) => ({ contents: stubSource(args.path, role), loader: 'js' }))
  const listed: SharedNames = JSON.parse(readFileSync(SHARED_NAMES, 'utf8'))
  build.onLoad({ filter: /.*/, namespace: NAMES_NAMESPACE }, (args) => ({ contents: namesSource(args.path, listed.read[args.path] ?? [], listed.none[args.path] ?? []), loader: 'js' }))
  return (specifier, args) => {
    if (NEVER_SHARED.has(specifier)) return undefined
    // A `require()` is the module object itself, and whatever the ES module over the stub asks for is the stub.
    const imported = (args.kind === 'import-statement' || args.kind === 'dynamic-import') && args.namespace !== NAMES_NAMESPACE
    const named = Object.hasOwn(listed.read, specifier) || Object.hasOwn(listed.none, specifier)
    return { path: specifier, namespace: imported && named ? NAMES_NAMESPACE : SHARED_NAMESPACE }
  }
}

// ---- dirname

const SCOPED = ['__dirname', '__filename'] as const
type Scoped = typeof SCOPED[number]
const PROBES: Readonly<Record<Scoped, string>> = { __dirname: '__orivon_shim_free_dirname', __filename: '__orivon_shim_free_filename' }

/**
 * The names of `SCOPED` that `source` reads without declaring. esbuild's own parser says so: `define` replaces a
 * name only where nothing in the file binds it. A file esbuild cannot parse alone (it needs a setting of the build
 * that a lone transform lacks) falls back to the text: a name the file mentions and never declares.
 */
async function freeNames (build: PluginBuild, source: string, loader: Loader): Promise<Scoped[]> {
  const mentioned = SCOPED.filter((name) => source.includes(name))
  if (mentioned.length === 0) return mentioned
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: 'silent' })
    return mentioned.filter((name) => code.includes(PROBES[name]))
  } catch {
    return mentioned.filter((name) => !new RegExp(`\\b(?:const|let|var|class|function|import)\\b[^;\\n]*\\b${name}\\b`).test(source))
  }
}

/** What `pathToFileURL` escapes in a path before the URL parser does, so that the two compare equal. */
const URL_ESCAPED = /[\t\n\r #%?[\\\]^|~]/g

/**
 * Where each module's file is, for the step that names it: below the virtual root, or below the app path of the boot's
 * config under the `dirname` option, whose two values these then equal.
 */
function placeIn (build: PluginBuild, mode: ShimPluginOptions['dirname'], appRoot: string | undefined, virtualRoot: string): PlaceOf {
  const root = rootOf(build, appRoot)
  const config = `${RUNTIME_GLOBAL}.env.config`
  return (file): Place => {
    const path = placeName(root, file)
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (mode === undefined) {
      const filename = `${virtualRoot}/${path}`
      const url = new URL(`file://${filename.replace(URL_ESCAPED, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`)
      return { filename: JSON.stringify(filename), dirname: JSON.stringify(folder === '' ? virtualRoot : `${virtualRoot}/${folder}`), url: JSON.stringify(url.href), id: JSON.stringify(filename) }
    }
    const main = mode === 'main-folder'
    const base = main ? `${config}.mainDirname` : `${config}.appPath`
    const below = (part: string): string => part === '' ? base : `${base} + ${JSON.stringify(`/${part}`)}`
    const filename = below(main ? basename(file) : path)
    return { filename, dirname: below(main ? '' : folder), url: `new URL("file://" + encodeURI(${filename})).href`, id: main ? `${config}.appPath + ${JSON.stringify(`/${path}`)}` : filename }
  }
}

function dirnameStep (build: PluginBuild, mode: NonNullable<ShimPluginOptions['dirname']>, appRoot: string | undefined): SourceStep {
  const root = rootOf(build, appRoot)
  const config = `${RUNTIME_GLOBAL}.env.config`
  /** The two values as expressions the bundle evaluates when the module starts: the paths come from the boot's config, never from the build. */
  const values = (file: string): Record<Scoped, string> => {
    if (mode === 'main-folder') return { __dirname: `${config}.mainDirname`, __filename: `${config}.mainDirname + ${JSON.stringify(`/${basename(file)}`)}` }
    const path = placeName(root, file)
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    return { __dirname: folder === '' ? `${config}.appPath` : `${config}.appPath + ${JSON.stringify(`/${folder}`)}`, __filename: `${config}.appPath + ${JSON.stringify(`/${path}`)}` }
  }
  return {
    // Most files name neither and are left to the build.
    wants: (source) => SCOPED.some((name) => source.includes(name)),
    apply: async (source, file, loader) => {
      const free = await freeNames(build, source, loader)
      if (free.length === 0) return undefined
      const scope = values(file)
      return afterPrologue(source, `var ${free.map((name) => `${name} = ${scope[name]}`).join(', ')};`)
    }
  }
}

/**
 * With no `dirname` option, `__dirname` and `__filename` are the file's place below the app's folder under the virtual
 * root, as `import.meta.dirname` and `fork` have them. It runs after the step that reads `fork` and `spawn` targets,
 * which reads the two names as the source writes them. A CommonJS output, and any but an ES module built for the
 * `node` platform, keeps the free names, which the Node that runs it answers; an `.mjs` file has none in Node.
 */
export function virtualDirnameStep (build: PluginBuild, appRoot: string | undefined, virtualRoot: string): SourceStep {
  const place = placeIn(build, undefined, appRoot, virtualRoot)
  const { format, platform } = build.initialOptions
  const nodeRuns = format === 'cjs' || (platform === 'node' && format !== 'esm')
  return {
    wants: (source, file) => !nodeRuns && build.initialOptions.bundle === true && !/\.m[jt]s$/.test(file) && SCOPED.some((name) => source.includes(name)),
    apply: async (source, file, loader) => {
      const free = await freeNames(build, source, loader)
      if (free.length === 0) return undefined
      const at = place(file)
      return afterPrologue(source, `var ${free.map((name) => `${name} = ${name === '__dirname' ? at.dirname : at.filename}`).join(', ')};`)
    }
  }
}

// ---- standIns

/** True for a file of an installed package, false for one of the app's own. */
function insidePackage (file: string): boolean {
  return /[\\/]node_modules[\\/]/.test(file)
}

/** The line of `file` that first writes `specifier` as a string, from 1; 0 where it cannot be read or is not found. */
function lineOf (file: string, specifier: string): number {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return 0 }
  const at = text.search(new RegExp(`(['"\`])${specifier.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\1`))
  return at === -1 ? 0 : text.slice(0, at).split('\n').length
}

function registerStandIns (build: PluginBuild, list: StandIn[]): NonNullable<OptionHooks['standIn']> {
  const seen = new Set<string>()
  /** Lists the import once and answers the module that stands in for it: `what` is its name in the bundle, never a path of this machine. */
  const standIn = (kind: StandIn['kind'], what: string, args: OnResolveArgs): OnResolveResult => {
    const id = `${kind}\0${args.path}\0${args.importer}`
    if (!seen.has(id)) {
      seen.add(id)
      list.push({ kind, name: args.path, file: args.importer, line: lineOf(args.importer, args.path) })
    }
    return { path: what, namespace: STAND_IN_NAMESPACE, pluginData: kind }
  }
  build.onStart(() => {
    seen.clear()
    list.length = 0
  })
  build.onEnd(() => {
    list.sort((a, b) => a.file === b.file ? (a.line - b.line || a.name.localeCompare(b.name)) : (a.file < b.file ? -1 : 1))
  })
  build.onResolve({ filter: /\.node$/ }, (args) => {
    if (args.namespace !== 'file' || !insidePackage(args.importer)) return undefined
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve(dirname(args.importer), args.path) : args.path
    const parts = file.split(/[\\/]/)
    return standIn('addon', parts.slice(parts.lastIndexOf('node_modules') + 1).join('/'), args)
  })
  // The code Node gives a module that is not installed: a package that requires an optional one inside `try` takes its other path.
  build.onLoad({ filter: /.*/, namespace: STAND_IN_NAMESPACE }, (args) => {
    const message = args.pluginData === 'addon' ? `'${args.path}' is a native addon, which a bundle does not hold` : `'${args.path}' is a Node builtin the Orivon shim has no module for`
    return { contents: `throw Object.assign(new Error(${JSON.stringify(message)}), { code: 'MODULE_NOT_FOUND' })\n`, loader: 'js' }
  })
  return (args) => insidePackage(args.importer) ? standIn('builtin', args.path, args) : undefined
}
