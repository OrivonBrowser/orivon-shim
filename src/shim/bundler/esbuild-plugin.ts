// The esbuild plugin a port bundles its app with, so `import 'fs'` or
// `require('net')` resolves to this shim. Loaded from another repository
// under Node's type stripping, or as index.js, its generated plain-JavaScript
// form: erasable TypeScript only, node: imports only but for the files of this
// folder (named with their `.ts`, as type stripping needs), and the alias
// table read as JSON beside this file (README.md).

import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildOptions, OnResolveArgs, OnResolveResult, Plugin, PluginBuild, TransformFailure } from 'esbuild'
import { globalBindingsStep } from './global-bindings.ts'
import { bareGlobalsStep, INSTALLERS, withBareGlobals } from './bare-globals-step.ts'
import { FEATURE_MODULES, namedFeaturesStep } from './named-features.ts'
import { carryMapped as mapped } from './carry-mapped.ts'
import { carryContext as carry, loadedAsIs, registerContext } from './context-step.ts'
import { registerOptions, virtualDirnameStep } from './plugin-options.ts'
import { renameModules } from './places.ts'
import { registerBrowserBuildsWarning } from './browser-builds.ts'
import { CURRENT_SCRIPT } from './program-identity.ts'
import { CHILD_FOLDER, registerChildModules } from './child-modules.ts'
import { NODE_EXPORT_EVERYWHERE, nodeExportOf, registerAbsentOptional, registerThreadPools, THREAD_POOLS, takesNodeBuilds, useNodeBuilds } from './program-platform.ts'
import { requireMembersStep } from './require-members.ts'
import { askLess } from './resolve-cache.ts'
import { registerRequireEsm } from './require-esm.ts'
import { registerNodeDefaultExport } from './node-default-export.ts'
import { registerSourcePass } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'
import { compiledAhead } from './precompiled.ts'
import { escapeFilter, exactly, registerBareHooks } from './resolve-filters.ts'
import { needsOf, registerSyncHold } from './sync-agent.ts'
import { adapted, helperFiles, withEnvironment } from './other-builds.ts'
import { napiRuntimeSource as napiSource, napiRuntimeFile as napiFile, NAPI_SHARED, napiResolveFrom as resolveNapiFrom, napiHalfFor as halfFor, napiParents } from './napi-runtime.ts'
import { registerWorkerRuntimeFile } from './worker-runtime-file.ts'
import { pageScripts as scriptsOfPage } from './page-scripts.ts'
import { listPackaged, holdsChildProcess } from './packaged-programs.ts'
import { replacedPackages } from './replace.ts'
import { apartFiles } from './apart.ts'

interface AliasTable {
  readonly virtualRoot: string
  readonly entries: readonly { readonly specifier: string, readonly kind: 'local' | 'package', readonly implementation: string, readonly prefixOnly?: boolean }[]
}

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SHIM_DIR = fileURLToPath(new URL('../', import.meta.url))
const SHIM_ELECTRON_DIR = fileURLToPath(new URL('../../shim-electron/', import.meta.url))
/** The package's own directory: this repository, a checkout of Orivon, or `node_modules/orivon-shim/`. Its package.json names the shim's packages. */
const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const TABLE: AliasTable = JSON.parse(readFileSync(`${HERE}alias-table.generated.json`, 'utf8'))

/** Whether `file` is one that `napiRuntimeSource` may change, for a bundler's filter (napi-runtime.ts). */
export function napiRuntimeFile (file: string): boolean {
  return napiFile(file)
}

/** `source` of `file` as a page's bundle takes it, or undefined where it is left as it is (napi-runtime.ts). */
export function napiRuntimeSource (source: string, file: string): string | undefined {
  return napiSource(source, file)
}

/** Where a package's WebAssembly half takes `@emnapi/*` from, in place of its own folder (napi-runtime.ts). */
export function napiResolveFrom (request: string, importer: string): string | undefined {
  return resolveNapiFrom(request, importer)
}

/** What a page takes for a napi-rs package that names no build for it (napi-runtime.ts). */
export function napiHalfFor (request: string, folder: string): { readonly name: string, readonly from: string } | undefined {
  return halfFor(request, folder)
}

/** The directory every Node-shaped path in an app agrees on (virtual-root.ts). */
export const virtualRoot: string = TABLE.virtualRoot

/**
 * The options of this package's tsconfig.json that change the code esbuild writes: `strict` (so `alwaysStrict`,
 * the `"use strict"` directive), `target` (which sets the default of `useDefineForClassFields`) and
 * `verbatimModuleSyntax` (an import is kept unless it is `import type`). Typechecking-only options are left out.
 * esbuild reads a tsconfig.json only for files outside `node_modules`, and attaches it only to a file its own resolver
 * found, so the plugin hands these to `esbuild.transform` for every `.ts` file of this package, in a checkout and installed
 * alike; another build tool applies them to the `.ts` files below the package's `src/` itself. tests/tsconfig-options.test.ts
 * holds them equal to tsconfig.json, which the typechecker reads.
 */
export const shimTsconfigRaw = {
  compilerOptions: { strict: true, target: 'ES2023', verbatimModuleSyntax: true }
} as const

/**
 * The notice every bundle holding a file of this package carries: the MIT License asks for the copyright and permission
 * notice in every copy or substantial portion. It is a legal comment, which esbuild keeps wherever `legalComments` says
 * (the end of each bundle by default, a `.LEGAL.txt` beside it with `external`) and writes once however many files carry
 * it. tests/license-notice.test.ts holds its copyright line equal to LICENSE's.
 */
const NOTICE = '/*! orivon-shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */'

/** A comment esbuild keeps as a legal one: `/*!` or `//!` at a line's start, or one naming a licence. */
const OWN_LEGAL_COMMENT = /^\s*(?:\/\*!|\/\/!)|@license\b|@preserve\b/m

/**
 * A file's contents followed by the notice, on a line of its own so no line of the file moves. esbuild prints a file's
 * legal comments as one set, so the notice beside a module's own licence text would repeat once per distinct text; such
 * a module (a compiled third-party engine) is reached only through modules of this package that carry the notice.
 */
function withNotice (contents: string): string {
  return OWN_LEGAL_COMMENT.test(contents) ? contents : `${contents}\n${NOTICE}\n`
}

const NODE_BUILTINS = new Set(builtinModules)
const EMPTY_MODULE = `${HERE}empty.cjs`
/**
 * `@electron/remote/main`: in Electron it sets up the bridge a renderer reaches main's objects over. Main and the page
 * share one realm here, so its `initialize` and `enable` do nothing. It is no row of the table, whose `electron` rows
 * all name the Electron module, which this is not.
 */
const REMOTE_MAIN = '@electron/remote/main'
const REMOTE_MAIN_MODULE = `${HERE}remote-main.cjs`
/** The table's row for `electron`, and the module the plugin answers it with (`page-electron.ts`). */
const ELECTRON_ROW = '../shim-electron/index.js'
const PAGE_ELECTRON_MODULE = `${HERE}page-electron.ts`
const PACKAGE_RESOLVE_MARK = 'orivon-shim-package-resolve'
const REQUIRE_NAMESPACE = 'orivon-shim-require'
const PACKAGE_SOURCES = `${join(realpathSync(PACKAGE_ROOT), 'src')}${sep}`
const compiled = compiledAhead(PACKAGE_SOURCES, join(PACKAGE_ROOT, 'dist'))
/** This package's own TypeScript, by its real folder or the one the plugin was loaded from (`preserveSymlinks`). */
const OWN_TYPESCRIPT = new RegExp(`^(?:${[...new Set([PACKAGE_SOURCES, `${join(PACKAGE_ROOT, 'src')}${sep}`])].map(escapeFilter).join('|')}).*\\.[cm]?ts$`)

// Where the shim's packages are. Installed as a dependency, the shim sits at `node_modules/orivon-shim/` and
// npm hoists its dependencies up beside it, so none of them is below the package root; and esbuild reports real
// paths, which differ from the names under node_modules when a package is a link (pnpm's `.pnpm/` store, a
// worktree's node_modules). So every package is found the way Node finds it, from the directory that asks, and
// kept by its real directory.
const PROBE = 'orivon-shim-lookup'
const lookups = new Map<string, readonly string[]>()

/** The node_modules directories Node searches for a package imported from `fromDir`, nearest first. */
function lookupPaths (fromDir: string): readonly string[] {
  let found = lookups.get(fromDir)
  if (found === undefined) {
    // `resolve.paths` answers null for the name of a builtin, and the shim's packages (`events`, `util`) are named like builtins.
    found = createRequire(join(fromDir, 'orivon-shim-lookup.js')).resolve.paths(PROBE) ?? []
    lookups.set(fromDir, found)
  }
  return found
}

/** The real directory of `name` as a package installed for `fromDir`. Real, so the next walk starts where pnpm keeps the package's own dependencies. */
function installedAt (name: string, fromDir: string): string | undefined {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join(base, name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
  }
  return undefined
}

/** A package of the shim, as the plugin's own directory sees it. */
function shimPackageDir (name: string): string {
  const dir = installedAt(name, HERE)
  if (dir === undefined) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`)
  return dir
}

/** The SQLite engine's browser build: the package's `node` export condition names a build that reads the disk with Node's own `fs`. */
function sqliteEngine (): string {
  return join(shimPackageDir('@sqlite.org/sqlite-wasm'), 'dist', 'index.mjs')
}

/** Where the SQLite package keeps `sqlite3.wasm`. */
function sqliteWasm (): string {
  return join(shimPackageDir('@sqlite.org/sqlite-wasm'), 'dist', 'sqlite3.wasm')
}

/**
 * The engine with the address of its wasm: beside the page's bundle, also for a child's, which the build writes into a
 * folder of its own (`orivon-child/`, child-modules.ts) without a second copy of the file.
 */
function engineAtRoot (source: string): string {
  const own = 'new URL("sqlite3.wasm", import.meta.url)'
  if (!source.includes(own)) throw new Error('@sqlite.org/sqlite-wasm no longer reads sqlite3.wasm beside its module: see engineAtRoot')
  return source.replace(own, `new URL("sqlite3.wasm", import.meta.url.replace(/\\/${CHILD_FOLDER}\\/.*$/, "/"))`)
}

/**
 * The engine's code for a bundle that is a classic script: each `import.meta.url` of it is the URL the script was
 * loaded from, read as the code is evaluated (a page's `currentScript`), or the one a Worker's runtime published
 * (worker/held-program.ts), whose own `location` is its blob URL.
 */
function classicEngine (source: string): string {
  const url = "const __orivonEngineUrl = globalThis[Symbol.for('orivon.shim.script-url')] || " + CURRENT_SCRIPT + " || globalThis.location?.href\n"
  return url + source.replaceAll('import.meta.url', '__orivonEngineUrl')
}

/**
 * What the bundle calls the wrapper of `file`: the file's place in the package (`src/shim/polyfills/assert.ts`), never
 * the machine's path to it. esbuild writes the path of a module in a namespace of its own as given, in the module's key
 * and in the comment above it, so an absolute path would put the builder's home directory in an unminified bundle and
 * give one source two different bundles. The wrapper's loader finds the file again through `pluginData`.
 */
function wrapperName (file: string): string {
  return relative(PACKAGE_ROOT, file).split(sep).join('/')
}

/** A resolved path, answered as `require()` gets it: through a wrapper that exports the module's default. */
function requireWrapper (file: string, name = wrapperName(file)): OnResolveResult {
  return { path: name, namespace: REQUIRE_NAMESPACE, pluginData: file }
}

/** The namespace of the empty module `inject` gets where nothing names `Atomics.wait`. */
const NO_WAIT = 'orivon-shim-no-atomics-wait'
const ATOMICS_WAIT = join(SHIM_DIR, 'polyfills', 'atomics-wait.ts')

/** Specifiers a port imports by a name of the shim's own choosing. */
const SHIM_SUBPATHS: Readonly<Record<string, string>> = {
  'orivon-node-shim/sqlite-ready': join(SHIM_DIR, 'sqlite', 'ready.ts'),
  'orivon-node-shim/sync-ready': join(SHIM_DIR, 'fs', 'sync-ready.ts'),
  'orivon-node-shim/programs': join(SHIM_DIR, 'programs.ts')
}

/** The one npm package the shim provides in a module of its own (sqlite/), so code written for it runs unchanged. */
const BETTER_SQLITE3 = join(SHIM_DIR, 'sqlite', 'better-sqlite3.ts')
const ADDON_NAMESPACE = 'orivon-shim-addon'

/** The declaration a port's manifest carries so Orivon serves `sqlite3.wasm` from the one copy it keeps (a `library` of the manifest's `integrations`). */
export interface SqliteLibraryDeclaration {
  readonly type: 'library'
  readonly id: string
  readonly name: string
  /** `lib.sqlite3@<version of the engine package>`. */
  readonly library: string
  /** The path of the file in the port's bundle. */
  readonly module: string
  /** SHA-256 of the engine's `sqlite3.wasm`, lower-case hexadecimal. */
  readonly hash: string
}

let sqliteIdentity: { readonly version: string, readonly hash: string } | undefined

function sqliteEngineIdentity (): { readonly version: string, readonly hash: string } {
  sqliteIdentity ??= {
    version: (JSON.parse(readFileSync(join(shimPackageDir('@sqlite.org/sqlite-wasm'), 'package.json'), 'utf8')) as { version: string }).version,
    hash: createHash('sha256').update(readFileSync(sqliteWasm())).digest('hex')
  }
  return sqliteIdentity
}

/**
 * The `library` declaration for the engine's `sqlite3.wasm`, as the port's manifest states it. `module` is where the port
 * serves the file in its bundle: beside the bundle, as `shimAssets()` places it, unless the port says otherwise.
 */
export function sqliteLibraryDeclaration (module = 'sqlite3.wasm'): SqliteLibraryDeclaration {
  const { version, hash } = sqliteEngineIdentity()
  return { type: 'library', id: 'sqlite3', name: 'SQLite (sqlite3.wasm)', library: `lib.sqlite3@${version}`, module, hash }
}

/**
 * Files a port copies next to its bundle and lists in its manifest's `assets`: the SQLite engine fetches `sqlite3.wasm`
 * relative to the module that holds its code, and `orivon-shim-sync-agent.js` is the page's helper for synchronous calls
 * past its cap (fs/sync-agent.ts). A file that Orivon keeps once for every site that carries it also names the `library`
 * declaration the port's manifest adds for it.
 */
export function shimAssets (): readonly { readonly name: string, readonly path: string, readonly library?: SqliteLibraryDeclaration }[] {
  return [
    { name: 'sqlite3.wasm', path: sqliteWasm(), library: sqliteLibraryDeclaration('sqlite3.wasm') },
    // What `node -e` and a script of the site's folder run in (child-process/node-program.ts).
    { name: 'orivon-node.js', path: join(SHIM_DIR, 'child-process', 'node-runner.js') },
    { name: 'orivon-shim-sync-agent.js', path: join(SHIM_DIR, 'fs', 'sync-agent-worker.js') }
  ]
}

/**
 * What the shim's own packages import in place of a row of the table, each name with the row that answers it, so a bundle
 * carries one implementation of each:
 * - `process/`: a package written for bundlers asks for the npm package of a builtin by Node's trailing-slash escape
 *   (readable-stream's), and bundling it gives a bundle a second `process`, whose `stdout` is not the page's and whose
 *   `nextTick` waits for a timer;
 * - `string_decoder/`: the same escape, for the package's `setEncoding` and `encoding` option, which then decode every
 *   name Node does and refuse an unknown one as Node does;
 * - `readable-stream`: browserify-sign's `Sign` and `Verify` and hash-base's hashes extend this package (npm nests a
 *   readable-stream 2 below each), so their streams were not the page's classes and emitted no `'close'`.
 * Only an importer in the shim's own tree is answered: an app that writes one of these names asked for that package.
 */
const OWN_TREE_ROWS: Readonly<Record<string, string>> = {
  'process/': 'process',
  'string_decoder/': 'string_decoder',
  'readable-stream': 'stream'
}

/** Node's own escape for an npm package named like a builtin: `events/` is the package. */
function packageRequest (name: string): string {
  return NODE_BUILTINS.has(name) ? `${name}/` : name
}

type BrowserEntries = readonly (readonly [string, string | false])[]
export interface PackageInfo { readonly dir: string, readonly name: string, readonly main: string, readonly browser: BrowserEntries }
const packages = new Map<string, PackageInfo | undefined>()

/**
 * The package a file belongs to: its nearest package.json that names a package. A nested
 * package.json that only sets `type` (uuid's `dist/cjs/`) is part of the package above it.
 * Exported for the plugin's own tests.
 */
export function packageOf (file: string): PackageInfo | undefined {
  let dir = dirname(file)
  const visited: string[] = []
  for (;;) {
    const known = packages.get(dir)
    if (known !== undefined || packages.has(dir)) return known
    visited.push(dir)
    if (existsSync(join(dir, 'package.json'))) {
      const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      if (typeof json.name === 'string') {
        const main: string = typeof json.main === 'string' ? json.main : 'index.js'
        const field = json.browser
        const browser: BrowserEntries = typeof field === 'string' ? [[main, field]] : (typeof field === 'object' && field !== null ? Object.entries(field) : [])
        const info: PackageInfo = { dir, name: json.name, main, browser }
        for (const seen of visited) packages.set(seen, info)
        return info
      }
    }
    const parent = dirname(dir)
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, undefined)
      return undefined
    }
    dir = parent
  }
}

/** The file forms a package.json path names: as written, with an extension, or as a directory index. */
function forms (path: string): string[] {
  return [path, `${path}.js`, `${path}.json`, join(path, 'index.js')]
}

const fileKeys = new Map<string, boolean>()

/**
 * Whether a `browser` key names a file of the package and not a module: `./x`, the package's own
 * `main` however it is spelled, or a `lib/x` path that exists (with an extension or as a directory
 * index). A bare name such as `crypto` is a module, even where a file of that name sits beside it.
 */
function isFileKey (info: PackageInfo, key: string): boolean {
  if (key.startsWith('.') || isAbsolutePath(key)) return true
  if (key.replace(/^\.\//, '') === info.main.replace(/^\.\//, '')) return true
  if (!key.includes('/')) return false
  const id = `${info.dir}\0${key}`
  let known = fileKeys.get(id)
  if (known === undefined) {
    known = resolveFile(resolve(info.dir, key)) !== undefined
    fileKeys.set(id, known)
  }
  return known
}

/** What a package's `browser` field says about `wanted`: another file, `false` for empty, or undefined. Exported for the plugin's own tests. */
export function browserRule (info: PackageInfo, wanted: string): string | false | undefined {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve(info.dir, key)).includes(wanted)) return value === false ? false : resolve(info.dir, value)
    } else if (key === wanted) {
      return value === false ? false : (value.startsWith('.') ? resolve(info.dir, value) : value)
    }
  }
  return undefined
}

let shimPackageDirs: Set<string> | undefined

/**
 * Every package `orivon.shimPackages` in the package's own package.json names, and the packages
 * each depends on, transitively: what the shim stands on. Every other package of the same
 * node_modules (its build tools, the port's own packages) is outside it.
 */
function shimPackages (): Set<string> {
  if (shimPackageDirs !== undefined) return shimPackageDirs
  const seen = new Set<string>()
  const visit = (names: readonly string[], dir: string): void => {
    for (const name of names) {
      const found = installedAt(name, dir)
      if (found === undefined || seen.has(found)) continue
      seen.add(found)
      visit(Object.keys(JSON.parse(readFileSync(join(found, 'package.json'), 'utf8')).dependencies ?? {}), found)
    }
  }
  const root: { orivon?: { shimPackages?: readonly string[] } } = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  visit(root.orivon?.shimPackages ?? [], HERE)
  shimPackageDirs = seen
  return seen
}

/** True where every entry of a build is a file of the package itself: a Worker script, or a script an Electron page boots from. */
function isShimScript (entries: BuildOptions['entryPoints']): boolean {
  const files = Array.isArray(entries) ? entries.map((entry) => typeof entry === 'string' ? entry : entry.in) : Object.values(entries ?? {})
  return files.length > 0 && files.every((file) => [SHIM_DIR, SHIM_ELECTRON_DIR].some((dir) => resolve(file).startsWith(dir)))
}

/**
 * True for a file of the shim or of a package the shim depends on: those run in a page, so a
 * package's `browser` field applies to them. Another package of this checkout does not.
 */
function isShimTree (file: string): boolean {
  if (file.startsWith(SHIM_DIR)) return true
  const dirs = shimPackages()
  // Cheap first: most files a build asks about are the port's own, and none of those is below a shim package.
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep}`))) return false
  const owner = packageOf(file)
  return owner !== undefined && dirs.has(owner.dir)
}

/**
 * The requests a `browser` field of the shim's tree can change: any package name, and a path only when it ends in the
 * name of a file some field lists (or names a folder as `.` or `..`). Every other relative import is esbuild's alone.
 */
function browserFieldRequests (): RegExp {
  const names = new Set<string>()
  for (const dir of [PACKAGE_ROOT, ...shimPackages()]) {
    const info = packageOf(join(dir, 'package.json'))
    for (const [key] of info?.browser ?? []) {
      if (info === undefined || !isFileKey(info, key)) continue
      const file = resolve(info.dir, key)
      const name = basename(file).replace(/\.(?:js|json)$/, '')
      names.add(name)
      if (name === 'index') names.add(basename(dirname(file)))
    }
  }
  const listed = names.size === 0 ? '' : `|(?:^|[\\\\/])(?:${[...names].map(escapeFilter).join('|')})(?:\\.js|\\.json)?[\\\\/]?$`
  return new RegExp(`^[^./]|(?:^|[\\\\/])\\.\\.?[\\\\/]?$${listed}`)
}

/** The package name in a bare specifier: `name`, `name/sub`, `@scope/name` or `@scope/name/sub`. */
function packageName (specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0] ?? specifier
}

/**
 * The shim's own dependencies (crypto-browserify and what it stands on) keep a Node entry point
 * that requires the very builtin they implement, so their `browser` field must be honoured
 * even when the port builds for `platform: 'node'`. esbuild applies that field only for
 * `platform: 'browser'`, so it is applied here, for those files only.
 */
function resolveFile (absolute: string): string | undefined {
  return forms(absolute).find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}

/** A package's directory, and its `main` file, when it can be found without asking esbuild: no `exports` map to follow. */
function locateInstalled (specifier: string, importerDir: string): { info: PackageInfo, file: string | undefined } | undefined {
  const dir = installedAt(packageName(specifier), importerDir)
  if (dir === undefined) return undefined
  const info = packageOf(join(dir, 'package.json'))
  if (info === undefined) return undefined
  const subpath = specifier.slice(packageName(specifier).length + 1)
  if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).exports !== undefined) return { info, file: undefined }
  return { info, file: resolveFile(resolve(dir, subpath === '' ? info.main : subpath)) }
}

async function resolveBrowserField (build: PluginBuild, args: OnResolveArgs): Promise<OnResolveResult | undefined> {
  const from = packageOf(args.importer)
  const isRelative = args.path.startsWith('.') || args.path.startsWith('/')
  let request = args.path
  if (from !== undefined && from.browser.length > 0) {
    const rule = browserRule(from, isRelative ? resolve(dirname(args.importer), request) : request)
    const wanted = isRelative ? resolveFile(resolve(dirname(args.importer), request)) : undefined
    const byFile = wanted === undefined ? undefined : browserRule(from, wanted)
    const found = rule ?? byFile
    if (found === false) return { path: EMPTY_MODULE }
    if (found !== undefined) request = found
  }
  if (request !== args.path) {
    const mapped = isAbsolutePath(request) ? resolveFile(request) : undefined
    if (mapped !== undefined) return { path: mapped }
    return await nestedResolve(build, request, args)
  }
  if (request.startsWith('node:') || NODE_BUILTINS.has(request)) return undefined
  // What the imported file is, and what its own package's `browser` field says about it.
  let target: { info: PackageInfo, file: string | undefined } | undefined
  if (isRelative) {
    const file = resolveFile(resolve(dirname(args.importer), request))
    target = from === undefined || file === undefined ? undefined : { info: from, file }
  } else {
    target = locateInstalled(request, dirname(args.importer))
    if (target !== undefined && target.file === undefined && target.info.browser.length > 0) return await viaEsbuild(build, args)
  }
  if (target?.file === undefined) return undefined
  const rule = browserRule(target.info, target.file)
  if (rule === undefined) return undefined
  if (rule === false) return { path: EMPTY_MODULE }
  const mapped = resolveFile(rule)
  return mapped === undefined ? undefined : { path: mapped }
}

function isAbsolutePath (path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

/** The slow route: asks esbuild where `request` goes, then applies the imported package's `browser` field to the answer. */
async function nestedResolve (build: PluginBuild, request: string, args: OnResolveArgs): Promise<OnResolveResult | undefined> {
  const options = { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: PACKAGE_RESOLVE_MARK }
  const found = await build.resolve(request, options)
  if (found.errors.length > 0) return { errors: found.errors }
  if (found.external || !isShimTree(found.path)) return { path: found.path }
  const owner = packageOf(found.path)
  const rule = owner === undefined ? undefined : browserRule(owner, found.path)
  if (rule === false) return { path: EMPTY_MODULE }
  if (typeof rule === 'string') {
    const mapped = resolveFile(rule)
    if (mapped !== undefined) return { path: mapped }
  }
  return { path: found.path }
}

async function viaEsbuild (build: PluginBuild, args: OnResolveArgs): Promise<OnResolveResult | undefined> {
  return await nestedResolve(build, args.path, args)
}

/**
 * For another esbuild plugin whose `onLoad` answers for a file, which this plugin's pass then never sees: the text it is
 * about to return, with the calls that carry `AsyncLocalStorage`'s store across each `await`. `source` is JavaScript,
 * or TypeScript with no `enum`, JSX or parameter property; the answer goes under the same loader.
 */
export function carryContext (source: string, file: string): string {
  return carry(source, file)
}

// What vite.js and webpack.js lay beside a site's pages, and how they tell that it needs them.
export function packagedPrograms (): readonly { readonly name: string, readonly path: string }[] {
  return listPackaged()
}
export function startsPrograms (file: string): boolean {
  return holdsChildProcess(file)
}

/** The files a site that starts programs, or reads large files at once, serves at its root: the page's helper, what it runs a child with, and `node`. */
export function siteHelpers (project: string): readonly { readonly name: string, readonly path: string }[] {
  return helperFiles(PACKAGE_ROOT, project)
}

/** For `orivon-shim/vite`: the text of each script written in a page (page-scripts.ts). */
export function pageScripts (html: string, built: boolean): ReadonlyMap<number, string> {
  return scriptsOfPage(html, built)
}

/** What a site's program needs before its first line (sync-agent.ts, `needsOf`); undefined where it needs nothing. */
export async function siteNeeds (entry: string, follow: (specifier: string, file: string) => Promise<string | undefined>, given: (file: string) => string | undefined = () => undefined): Promise<{ readonly need: 'always' | 'large' | 'none', readonly spare: boolean, readonly database: boolean, readonly looks: boolean, readonly runsChild: boolean } | undefined> {
  return await needsOf(entry, async (specifier, file) => {
    const path = await follow(specifier, file)
    return path === undefined || !existsSync(path) || isOwnFile(realpathSync(path)) ? undefined : path
  }, given)
}

/** True for a file of this package, in a checkout or installed, or of a package it stands on. */
function isOwnFile (file: string): boolean {
  return /[\\/]node_modules[\\/]orivon-shim[\\/]/.test(file) || isShimTree(file)
}

/**
 * A file of a site with its own name in the place of `__dirname`, `import.meta.filename` and the like, and the scripts it
 * starts as a child or a thread registered at the address the expression `address` answers has (other-builds.ts).
 * Undefined where the file asks for neither.
 */
export function adaptSource (source: string, file: string, root: string, address: (script: { readonly file: string, readonly output: string, readonly served: readonly string[] }) => string | undefined): string | undefined {
  return isOwnFile(file) ? undefined : adapted(source, file, root, TABLE.virtualRoot, address)
}

/** For `orivon-shim/vite`: a file whose `process.env` is read as it runs (other-builds.ts). */
export function liveEnvironment (source: string): string {
  return withEnvironment(source)
}

// What `orivon-shim/vite` and `orivon-shim/webpack` (vite.js, webpack.js) rewrite a module with.
export function carryMapped (source: string, options: { readonly carrier: string, readonly scripts?: 'require', readonly mappings?: string | undefined }): { readonly code: string, readonly mappings: string } | undefined {
  return mapped(source, options)
}

/** Which code of a built Electron app a bundle holds: the page's own scripts, the main process, the preload, or a utility process. */
export type BundleRole = 'page' | 'main' | 'preload' | 'process'

/** One import of a package that `standIns` answered with a module that throws when required. */
export interface StandIn {
  /** `builtin`: a Node built-in the shim has no module for. `addon`: a native addon, a `.node` file. */
  readonly kind: 'builtin' | 'addon'
  /** The specifier as the package wrote it: `cluster`, `node:sea`, `./build/Release/addon.node`. */
  readonly name: string
  /** The file that imports it, as esbuild names it: an absolute path. */
  readonly file: string
  /** The line of `file` that first names it, from 1; 0 where it was not found. */
  readonly line: number
}

/** `since`: only where the version of the package installed for the importing file has this major version or a later one. */
export interface Replacement { readonly file: string, readonly since?: number }

/** Each option but `asyncContext` is off where it is left out; README.md says what each is for, and what the plugin does with none. */
export interface ShimPluginOptions {
  /**
   * `'node'`: a package with a Node build and a browser build gives the Node one, whatever `platform` says, as a page
   * with Node integration takes it. `'browser'`: the browser one where `platform` is `'browser'`. Left out, it is
   * `'node'` under `role: 'main'` and `'process'` and `'browser'` otherwise; `platform: 'node'` always takes Node's.
   */
  readonly builds?: 'node' | 'browser'
  /**
   * `'bundled'`, the default: the shim's modules are in the bundle. `'shared'`: the bundle holds none of them. Each
   * built-in and `electron` is a stub that reads the module from the one runtime a built Electron app loads first
   * (`globalThis.__orivonElectron.runtime.require`), so main, the preload and the page share one instance of each,
   * and the free name `process` is the runtime's `process(role)`. `node:sqlite` alone stays in the bundle.
   */
  readonly modules?: 'bundled' | 'shared'
  /** Under `modules: 'shared'`, whose `process` the bundle sees; `'page'` where left out. Not read otherwise. */
  readonly role?: BundleRole
  /**
   * What `__dirname` and `__filename` answer in each module that reads one, from the config of the page's boot as
   * the bundle runs. `'main-folder'`: the built main's folder, for every module. `'source-folder'`: each module's own
   * folder, as it lies below `appRoot`, under the app path. Left out, the two names are the free names esbuild leaves.
   */
  readonly dirname?: 'main-folder' | 'source-folder'
  /** For `'source-folder'`: the folder the app path stands for. The build's working folder where left out. */
  readonly appRoot?: string
  /**
   * Given a list, an unmapped built-in or a `.node` file that a package in `node_modules` imports no longer fails the
   * build: it becomes a module that throws by name when required, and is added to the list. The list holds the
   * stand-ins of the build that ran last, in order of file and line. In the app's own files both stay build errors.
   */
  readonly standIns?: StandIn[]
  /**
   * Whether the app's async functions are rewritten so that `AsyncLocalStorage`'s store and the ids of async_hooks
   * follow an `await`. `'auto'`, the default under `modules: 'bundled'`: when the app's own code asks for
   * `async_hooks`, `domain` or `node:test`. `true`, the default under `modules: 'shared'`, where each bundle is built
   * alone and cannot know whether another asks, rewrites whatever the app imports. `false` rewrites nothing.
   */
  readonly asyncContext?: boolean | 'auto'
  /**
   * A `fork` of a file the build can read is bundled beside the output, under `orivon-child/`, for the site to list in
   * its manifest (child-modules.ts). `false` leaves every child to the build that uses the plugin, where it bundles them
   * itself; a list names, against the app's folder, the files a program forks by a path it makes only as it runs.
   */
  readonly forks?: false | readonly string[]
  /**
   * Where the Worker runtime a child, a fork or a thread starts from is. `'bundle'`, the default: packed in the bundle,
   * unpacked at the first start. `'file'`: written beside the bundle as `orivon-shim-worker.js` (and
   * `orivon-shim-worker-wasix.js` and `-wasix-window.js`, a WASIX program's), for the site to serve and list in its manifest's `assets`; a page
   * that starts no child never loads it (worker-runtime-file.ts). Not read under `modules: 'shared'`.
   */
  readonly workerRuntime?: 'bundle' | 'file'
  /** Set by the plugin, so that a child's build tells the build that writes the files. */
  readonly workerRuntimeUse?: { found: boolean } | undefined
  /** Set by the plugin on the build of a child, never by its caller. */
  readonly shared?: { readonly found: Map<string, { readonly path: string, readonly file: string, guessed: boolean, held?: boolean }>, readonly from: string }
  /**
   * npm packages answered by a module of the build's own, beside the ones this package stands in for: by the name code
   * imports, the module's file. A `require()` of one answers the module's default export where that is a function or an
   * object. A name the shim answers itself is an error.
   */
  readonly replace?: Readonly<Record<string, string | Replacement>>
  /** Native add-on packages whose binding throws when it is called and not when it is required (`addon/deferred.ts`). */
  readonly deferAddons?: readonly string[]
  /**
   * Files of the app that run apart from the page: a `require.resolve` that names one answers its path, and no bundle
   * holds it. A relative one is taken from the build's working folder.
   */
  readonly apart?: readonly string[]
  /** Given a list, the plugin fills it with each child bundle it wrote: its name below the output, and its path. */
  readonly children?: Array<{ readonly name: string, readonly path: string }> | undefined
}

/** A package name one of the plugin's hooks answers by itself, whoever imports it: the alias table's, and the few beside it. */
function answeredByName (name: string): boolean {
  return name === 'better-sqlite3' || name === REMOTE_MAIN || name === '@sqlite.org/sqlite-wasm' || name.startsWith('orivon-node-shim/') || TABLE.entries.some((entry) => entry.specifier === name)
}

export function orivonShimPlugin (options: ShimPluginOptions = {}): Plugin {
  return {
    name: 'orivon-shim',
    setup (given) {
      if (takesNodeBuilds(options.builds, options.role)) useNodeBuilds(given.initialOptions)
      // Every question this plugin asks esbuild goes through here (resolve-cache.ts).
      const { build, mayReach } = askLess(given, answeredByName, (request) => Object.hasOwn(options.replace ?? {}, request), isShimTree)
      build.onResolve({ filter: NODE_EXPORT_EVERYWHERE }, (args) => {
        const dir = installedAt(args.path, args.resolveDir)
        const file = dir === undefined ? undefined : nodeExportOf(dir)
        return file === undefined ? undefined : { path: file }
      })
      const replaced = replacedPackages(options.replace, {
        workingDir: build.initialOptions.absWorkingDir ?? process.cwd(),
        reserved: (name) => name.startsWith('node:') || NODE_BUILTINS.has(name) || TABLE.entries.some((entry) => entry.specifier === name) || name === 'better-sqlite3' || name === REMOTE_MAIN || name === '@sqlite.org/sqlite-wasm' || name.startsWith('orivon-node-shim/'),
        packageOf,
        shimTree: isShimTree
      })
      const apart = apartFiles(options.apart, build.initialOptions.absWorkingDir ?? process.cwd())
      // Before every other hook that answers a package's name, so the caller's module is the answer whatever the package ships.
      if (replaced.names.length > 0) {
        build.onResolve({ filter: exactly(replaced.names) }, (args) => {
          if (args.kind === 'entry-point') return undefined
          const file = replaced.answer(args.path, args.resolveDir, args.importer)
          if (file === undefined) return undefined
          return args.kind === 'require-call' ? requireWrapper(file, replaced.nameOf(file)) : { path: file }
        })
      }
      // Where this plugin builds the threads' scripts, for Node, beside a page that would take its browser builds.
      const pooled = options.builds === undefined && options.dirname === undefined && options.forks !== false && !takesNodeBuilds(options.builds, options.role) && build.initialOptions.platform !== 'node'
      const pools = pooled ? [registerThreadPools(build)] : []
      // A package's WebAssembly half takes emnapi from where the runtime that instantiates it does (napi-runtime.ts).
      build.onResolve({ filter: NAPI_SHARED }, async (args) => {
        const from = resolveNapiFrom(args.path, args.importer)
        if (from === undefined) return undefined
        const found = await build.resolve(args.path, { kind: args.kind, resolveDir: from })
        return found.errors.length > 0 ? undefined : { path: found.path }
      })
      // A napi-rs package with no build for a page is taken as its WebAssembly half (napi-runtime.ts).
      const parents = build.initialOptions.platform === 'node' ? [] : napiParents(build.initialOptions.absWorkingDir ?? process.cwd())
      if (parents.length > 0) {
        build.onResolve({ filter: exactly(parents) }, async (args) => {
          const half = args.resolveDir === '' ? undefined : halfFor(args.path, args.resolveDir)
          if (half === undefined) return undefined
          const found = await build.resolve(half.name, { kind: args.kind, resolveDir: half.from })
          return found.errors.length > 0 ? undefined : { path: found.path }
        })
      }
      // Before the hooks below, which would look for an installed package of these names.
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join(SHIM_DIR, FEATURE_MODULES[args.path as keyof typeof FEATURE_MODULES]) } : undefined)
      // What a package name may be besides what esbuild finds: an optional one that is missing, an ES module that
      // `require()` answers by one export (none is in the shim's own tree, which is not asked about), a package whose
      // default export only Node has.
      const absent = registerAbsentOptional(build, installedAt)
      renameModules(build, options.appRoot)
      const requireEsm = registerRequireEsm(build, isShimTree, mayReach)
      registerBareHooks(build, [absent, requireEsm.bare, registerNodeDefaultExport(build, mayReach)])
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier))
      const context = registerContext(build, options.asyncContext ?? (options.modules === 'shared' ? true : 'auto'), PACKAGE_SOURCES, specifiers, (plugin) => plugin.name === 'orivon-shim', replaced, apart)
      const optional = registerOptions(build, options, isShimTree, PACKAGE_SOURCES, TABLE.virtualRoot)
      // Before the source pass, whose `onLoad` would otherwise answer for the entry the hold stands in for.
      registerSyncHold(build, {
        shared: options.modules === 'shared',
        skip: options.role === 'preload' || options.role === 'process',
        child: options.shared !== undefined,
        isShimTree,
        apart,
        // The module the helper loads to run a synchronous child is built with the same plugin.
        plugin: () => orivonShimPlugin()
      })
      // Before the source pass too: the engine is no program's file, and the Worker scripts it names for a page that asks for
      // its own API would be bundled as the app's children. A classic script has no `import.meta`, which the engine reads to
      // find `sqlite3.wasm` beside the bundle.
      const format = build.initialOptions.format ?? (build.initialOptions.platform === 'node' ? 'cjs' : 'iife')
      if (build.initialOptions.bundle === true) {
        build.onLoad({ filter: /[\\/]@sqlite\.org[\\/]sqlite-wasm[\\/]dist[\\/]index\.mjs$/, namespace: 'file' }, (args) => {
          loadedAsIs(args.path)
          const source = engineAtRoot(readFileSync(args.path, 'utf8'))
          return { contents: format === 'esm' ? source : classicEngine(source), loader: 'js', resolveDir: dirname(args.path) }
        })
      }
      // A page's bundle may run where nothing installed Node's globals (a Worker the app starts itself). A bundle for
      // Node has them, one with shared modules runs in the realms the boot gave them to, and the shim's own Worker
      // scripts install theirs (worker/early-globals.ts).
      const bare = build.initialOptions.platform !== 'node' && options.modules !== 'shared' && !isShimScript(build.initialOptions.entryPoints)
      // One onLoad, for this package's own TypeScript and no other file: it compiles each with `shimTsconfigRaw` and
      // appends the MIT notice. The compile is the plugin's, never esbuild's own: esbuild loads a module once, with the
      // tsconfig.json of the route that reached it first (none for a path a plugin resolved, or below node_modules), so a
      // file reached by two routes would be compiled by whichever came first. Its filter is the package's own folder, and
      // it stands before the source pass, so the pass is never asked about these files.
      const sourcemap = build.initialOptions.sourcemap === undefined || build.initialOptions.sourcemap === false ? false : 'inline'
      build.onLoad({ filter: OWN_TYPESCRIPT, namespace: 'file' }, async (args) => {
        if (!realpathSync(args.path).startsWith(PACKAGE_SOURCES)) return undefined
        const source = readFileSync(args.path, 'utf8')
        try {
          // Compiled ahead where no map is asked for, which the one in dist/ does not carry.
          const code = (sourcemap === false ? compiled(realpathSync(args.path), source) : undefined) ??
            (await build.esbuild.transform(source, { loader: 'ts', tsconfigRaw: shimTsconfigRaw, sourcefile: args.path, sourcemap })).code
          const given = bare && !INSTALLERS.test(args.path) ? await withBareGlobals(build, code, 'js', args.path, true) ?? code : code
          return { contents: withNotice(await context.shimFile(given, args.path)), loader: 'js' }
        } catch (failure) {
          const errors = (failure as Partial<TransformFailure>).errors
          if (errors === undefined) throw failure
          return { errors }
        }
      })
      // Every change to an app's own files is a step of this one pass, in the order given.
      // An Electron app's processes are listed in its manifest and built by their own builds (`dirname`).
      const workerRuntimeUse = options.workerRuntimeUse ?? { found: false }
      const forked = options.dirname === undefined ? [registerChildModules(build, { ...options, workerRuntimeUse }, TABLE.virtualRoot, join(SHIM_DIR, 'child-signals-install.ts'), (each) => [orivonShimPlugin(each)], apart).step] : []
      const warned = options.builds === undefined && !takesNodeBuilds(options.builds, options.role) ? [registerBrowserBuildsWarning(build, isShimTree, pooled ? THREAD_POOLS : undefined)] : []
      // A page's bundle of emnapi (napi-runtime.ts). It comes before the steps that give a file Node's globals.
      const napi: SourceStep[] = build.initialOptions.platform === 'node' ? [] : [{ wants: (source, file) => napiFile(file) && source.includes('emnapi'), apply: async (source, file) => napiSource(source, file) }]
      registerSourcePass(build, PACKAGE_SOURCES, [...napi, ...warned, ...optional.steps, ...forked, ...(options.dirname === undefined && options.role !== 'preload' ? [virtualDirnameStep(build, options.appRoot, TABLE.virtualRoot)] : []), namedFeaturesStep(build, options.modules === 'shared', isShimTree), globalBindingsStep(build, isShimTree), ...(bare ? [bareGlobalsStep(build, isShimTree, options.shared === undefined)] : []), requireMembersStep(build, optional.placeOf, PACKAGE_SOURCES, isShimTree, replaced, apart), ...(context.step === undefined ? [] : [context.step]), ...pools, requireEsm.step])
      // After the children's `onEnd`: a child's bundle may be the only one that starts a Worker.
      if (options.workerRuntime === 'file' && options.modules !== 'shared') {
        build.initialOptions.metafile = true
        registerWorkerRuntimeFile(build, options.shared?.from ?? '', workerRuntimeUse)
      }
      const packageRows: Record<string, Promise<Awaited<ReturnType<PluginBuild['resolve']>>>> = {}
      // `Atomics.wait` where the app's graph names it (polyfills/atomics-wait.ts); elsewhere an empty module stands in, so
      // the bundle holds none of the wait. The shim's own files that wait on a page import it themselves.
      build.initialOptions.inject = [...build.initialOptions.inject ?? [], ATOMICS_WAIT]
      build.onResolve({ filter: /[\\/]polyfills[\\/]atomics-wait\.ts$/ }, async (args) => {
        if (args.path !== ATOMICS_WAIT) return undefined
        const named = build.initialOptions.bundle !== true || await context.waits()
        return named ? { path: ATOMICS_WAIT, sideEffects: false } : { path: 'orivon-shim-wait', namespace: NO_WAIT, sideEffects: false }
      })
      build.onLoad({ filter: /.*/, namespace: NO_WAIT }, () => ({ contents: '', loader: 'js' }))
      build.onResolve({ filter: /^(orivon-node-shim\/(?:(?:sqlite|sync)-ready|programs)|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
        const shimPath = SHIM_SUBPATHS[args.path]
        return { path: shimPath ?? sqliteEngine() }
      })
      // `asn1.js` asks `vm` only to give a generated constructor a name, and names none where `vm` does not answer: left
      // unanswered, `crypto`'s key decoding brings neither the context engine nor its parser into a bundle.
      build.onResolve({ filter: /^vm$/ }, (args) => /[\\/]node_modules[\\/]asn1\.js[\\/]/.test(args.importer) ? { path: 'vm', namespace: 'orivon-unanswered' } : undefined)
      build.onLoad({ filter: /^vm$/, namespace: 'orivon-unanswered' }, () => ({ contents: '', loader: 'js' }))
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) => {
        // The package is `module.exports = Database`: a require() gets the default export, not a namespace copy.
        return args.kind === 'require-call' ? requireWrapper(BETTER_SQLITE3) : { path: BETTER_SQLITE3 }
      })
      const deferred = new Set(options.deferAddons)
      if (deferred.size > 0) {
        build.onResolve({ filter: /^require-addon$/ }, (args) => {
          const name = packageOf(args.importer)?.name
          return name !== undefined && deferred.has(name) ? { path: name, namespace: ADDON_NAMESPACE } : undefined
        })
        build.onLoad({ filter: /.*/, namespace: ADDON_NAMESPACE }, (args) => ({
          contents: `import { deferredAddon } from ${JSON.stringify(join(SHIM_DIR, 'addon', 'deferred.ts'))}\nmodule.exports = () => deferredAddon(${JSON.stringify(args.path)})\n`,
          loader: 'js',
          resolveDir: SHIM_DIR
        }))
      }
      build.onResolve({ filter: /^@electron\/remote\/main$/ }, (args) => optional.shared?.(REMOTE_MAIN, args) ?? { path: REMOTE_MAIN_MODULE })
      // A site that asks for `child_process` gets the programs a WASIX one may need beside its output (packaged-programs.ts).
      let startsChildren = false
      build.onStart(() => { startsChildren = false })
      build.onEnd((result) => {
        const { outdir, outfile, write } = build.initialOptions
        const folder = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
        if (!startsChildren || folder === undefined || write === false || result.errors.length > 0) return
        for (const file of listPackaged()) {
          const to = resolve(build.initialOptions.absWorkingDir ?? process.cwd(), folder, file.name)
          mkdirSync(dirname(to), { recursive: true })
          copyFileSync(file.path, to)
        }
      })
      const answerRow = async (entry: AliasTable['entries'][number], args: OnResolveArgs): Promise<OnResolveResult> => {
        if (entry.specifier === 'child_process' && !isShimTree(args.importer)) startsChildren = true
        // The runtime holds a module under its bare name, which answers the `node:` form too, and under the prefixed one where Node offers only that.
        const stub = optional.shared?.(entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier, args)
        if (stub !== undefined) return stub
        if (entry.kind === 'local') {
          // A bundle that holds its own modules gets the `electron` that carries what the boot gives a built app's.
          const path = entry.implementation === ELECTRON_ROW ? PAGE_ELECTRON_MODULE : join(SHIM_DIR, entry.implementation.replace(/\.js$/, '.ts'))
          // A CommonJS `require('assert')` is the module object itself in Node, and `require('process')` is the global: esbuild would hand it a copy of the ES module's namespace.
          return args.kind === 'require-call' ? requireWrapper(path) : { path }
        }
        // Asked from inside the package, so esbuild finds the copy Node finds for the shim, wherever npm put it.
        packageRows[entry.specifier] ??= build.resolve(packageRequest(entry.implementation), { kind: args.kind, resolveDir: shimPackageDir(entry.implementation), pluginData: PACKAGE_RESOLVE_MARK })
        const resolved = await packageRows[entry.specifier]!
        return resolved.errors.length > 0 ? { errors: resolved.errors } : { path: resolved.path }
      }
      // Before the browser-field resolver below, which answers every import of the shim's tree.
      for (const [name, specifier] of Object.entries(OWN_TREE_ROWS)) {
        const entry = TABLE.entries.find((candidate) => candidate.specifier === specifier)
        if (entry === undefined) continue
        build.onResolve({ filter: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return undefined
          return await answerRow(entry, args)
        })
      }
      build.onResolve({ filter: browserFieldRequests() }, async (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return undefined
        return await resolveBrowserField(build, args)
      })
      for (const entry of TABLE.entries) {
        const escaped = entry.specifier.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
        build.onResolve({ filter: new RegExp(entry.prefixOnly === true ? `^node:${escaped}$` : `^(?:node:)?${escaped}$`) }, async (args) => {
          // A package row's own inner resolve passes back through here.
          if (args.pluginData === PACKAGE_RESOLVE_MARK) return undefined
          return await answerRow(entry, args)
        })
      }
      build.onLoad({ filter: /.*/, namespace: REQUIRE_NAMESPACE }, (args) => ({
        contents: `import * as namespace from ${JSON.stringify(args.pluginData)}\nconst shaped = namespace.default\nmodule.exports = (typeof shaped === 'function' || (typeof shaped === 'object' && shaped !== null)) ? shaped : Object.assign({ __esModule: true }, namespace)\n`,
        loader: 'js',
        resolveDir: SHIM_DIR
      }))
      // Only a built-in no row answers: `node:` anything, or a bare name Node knows.
      build.onResolve({ filter: new RegExp(`^node:|${exactly([...NODE_BUILTINS].filter((name) => !specifiers.has(name))).source}`) }, (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK) return undefined
        const bare = args.path.replace(/^node:/, '')
        if (specifiers.has(bare) || !(args.path.startsWith('node:') || NODE_BUILTINS.has(args.path))) return undefined
        return optional.standIn?.(args) ?? {
          errors: [{
            text: `'${args.path}' is a Node builtin the Orivon shim has no module for (imported from ${args.importer === '' ? 'the entry point' : args.importer}); see src/shim/module-map.ts`
          }]
        }
      })
    }
  }
}
