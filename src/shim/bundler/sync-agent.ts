// What the plugin does for the page's synchronous calls past its blocking channel: it reads which of a program's own
// files name a call that needs the helper (fs/sync-agent.ts), puts the wait for it before such an entry (fs/sync-hold.ts),
// writes the helper's file beside the bundle and says so when the manifest does not list it. The same wait holds a
// program that both calls `Atomics.wait` and imports `worker_threads` until its spare thread is up
// (worker/spare-slot.ts). A program that needs neither is built exactly as without this file. Like the plugin, erasable TypeScript with `node:` imports only.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ImportKind, Loader, Plugin, PluginBuild } from 'esbuild'
import { exactly, literalSpecifiers } from './resolve-filters.ts'
import { maskSource } from './source-mask.ts'

export type SyncNeed = 'always' | 'large'

/**
 * The names that need the helper, in the code of the app and of its packages. A lane that gives the page another call
 * over the helper adds it here: under `always` where no first call can work without it, else under `large`.
 */
export const SYNC_NAMES: Readonly<Record<SyncNeed, readonly string[]>> = {
  always: ['spawnSync', 'execSync', 'execFileSync', 'DatabaseSync'],
  large: [
    'readFileSync', 'copyFileSync', 'cpSync', 'truncateSync', 'rmSync',
    'openSync', 'readSync', 'writeSync', 'readvSync', 'writevSync', 'appendFileSync', 'ftruncateSync', 'fsyncSync', 'fdatasyncSync', 'Utf8Stream',
    // `node:wasi`'s `start` reads and writes files synchronously on a page.
    'WASI'
  ]
}
/** The calls that only ask what is there: a picked folder's names and stats are read ahead for them (sync-looks.ts). */
export const LOOK_NAMES: readonly string[] = ['statSync', 'lstatSync', 'existsSync', 'accessSync', 'readdirSync', 'opendirSync']
/** A package whose use is a synchronous database, by the name a program imports it with. */
const ALWAYS_PACKAGES = ['better-sqlite3']

/** A program with one also has the SQLite engine loaded before it starts (sqlite/held.ts): a database opens synchronously. */
const DATABASE = new RegExp(`\\bDatabaseSync\\b|['"](?:${ALWAYS_PACKAGES.join('|')})['"]`)
const ALWAYS = new RegExp(`\\b(?:${SYNC_NAMES.always.join('|')})\\b|['"](?:${ALWAYS_PACKAGES.join('|')})['"]`)
/** The names that run a child while the page waits: the helper loads `RUN_NAME` for them. */
const CHILD = /\b(?:spawnSync|execSync|execFileSync)\b/
const LARGE = new RegExp(`\\b(?:${SYNC_NAMES.large.join('|')})\\b`)
const LOOKS = new RegExp(`\\b(?:${LOOK_NAMES.join('|')})\\b`)

/** Both together need the spare thread: a wait, and threads it could be waiting for. */
const WAITS = /\bAtomics\s*\.\s*wait\b/
const THREADS = new Set(['worker_threads', 'node:worker_threads'])

const SHIM_DIR = fileURLToPath(new URL('../', import.meta.url))
export const AGENT_NAME = 'orivon-shim-sync-agent.js'
/** The module the helper loads to run a synchronous child (child-process/sync-run.ts), by the name fs/sync-agent.ts asks for. */
export const RUN_NAME = 'orivon-shim-sync-run.js'
const RUN_ENTRY = join(SHIM_DIR, 'child-process', 'sync-run.ts')
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/
const BUILTINS = new Set(builtinModules)
const LOADERS: Readonly<Record<string, Loader>> = { '.js': 'js', '.cjs': 'js', '.mjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.cts': 'ts', '.mts': 'ts', '.tsx': 'tsx' }
const ENTRY_SUFFIX = '?orivon-sync'
const HELD = 'orivon-shim-held:'
const BEGIN = 'orivon-shim-sync-begin:'
const BEGIN_NAMESPACE = 'orivon-shim-sync-begin'
const MODULES: Readonly<Record<string, string>> = {
  'orivon-node-shim/sync-slot': join('fs', 'sync-agent.ts'),
  'orivon-node-shim/spare-slot': join('worker', 'spare-slot.ts'),
  'orivon-node-shim/sync-hold': join('fs', 'sync-hold.ts'),
  'orivon-node-shim/sync-looks': join('fs', 'sync-looks.ts'),
  'orivon-node-shim/sqlite-held': join('sqlite', 'held.ts'),
  'orivon-node-shim/sqlite-held-esm': join('sqlite', 'held-esm.ts')
}

/** `need` is the helper's, `spare` the spare thread's, `database` the SQLite engine's; an entry is held where the first two, or `database`, ask. `looks` marks one that asks what is there. */
interface Entry { readonly need: SyncNeed | undefined, readonly spare: boolean, readonly database: boolean, readonly looks: boolean, readonly exportsAnything: boolean, readonly exportsDefault: boolean, readonly runsChild: boolean }

export interface SyncHoldOptions {
  /** `modules: 'shared'`: the helper's code is the shared runtime's, so the bundle gets the wait alone. */
  readonly shared: boolean
  /** A preload and a utility process are no page: nothing is held. */
  readonly skip: boolean
  /** The build of a child, which runs where a call may block: it waits for a database alone, and needs no helper's file. */
  readonly child: boolean
  /** True for a file of the shim or of a package it stands on, whose names are not the program's. */
  readonly isShimTree: (file: string) => boolean
  /** A file that runs apart from the page (apart.ts), whose names are not this program's. */
  readonly apart: (file: string) => boolean
  /** This plugin, which builds the module that runs a child. */
  readonly plugin: () => Plugin
}

/** The file an entry point names, by its real path, or undefined where it is none on disk. */
function entryFile (build: PluginBuild, path: string): string | undefined {
  const base = resolve(build.initialOptions.absWorkingDir ?? process.cwd(), path)
  const extensions = build.initialOptions.resolveExtensions ?? ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts']
  const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join(base, `index${ext}`))]
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
  return found === undefined ? undefined : realpathSync(found)
}

interface Source { readonly child: boolean, readonly need: SyncNeed | undefined, readonly waits: boolean, readonly database: boolean, readonly looks: boolean, readonly imports: readonly (readonly [string, ImportKind])[], readonly exportsAnything: boolean, readonly exportsDefault: boolean }

const IMPORTS = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'])((?:(?!\1)[^\n\\])+)\1/g

/** What a file names and imports, read with its comments left out. A file esbuild cannot compile alone is read as it is. */
async function readSource (build: PluginBuild, file: string): Promise<Source> {
  let source: string
  try { source = readFileSync(file, 'utf8') } catch { return NOTHING }
  const loader = build.initialOptions.loader?.[extname(file)] ?? LOADERS[extname(file)] ?? 'js'
  // JavaScript that names none of the calls, comments and all, needs only its imports read, which takes no compile.
  if (loader === 'js' && ![ALWAYS, LARGE, WAITS, LOOKS, DATABASE, CHILD].some((name) => name.test(source))) {
    const code = maskSource(source)
    const imports = literalSpecifiers(source).map(({ text, kind }) => [text, kind === 'require-call' ? 'require-call' : 'import-statement'] as const)
    return { child: false, need: undefined, waits: false, database: false, looks: false, imports, ...exportsOf(code) }
  }
  let code = source
  try {
    code = (await build.esbuild.transform(source, { loader, minifyWhitespace: true, legalComments: 'none', logLevel: 'silent' })).code
  } catch {}
  return sourceOf(code)
}

const NOTHING: Source = { child: false, need: undefined, waits: false, database: false, looks: false, imports: [], exportsAnything: false, exportsDefault: false }

/** What `code`, a text with its comments left out, names and imports. */
function sourceOf (code: string): Source {
  const imports = [...code.matchAll(IMPORTS)].map((match) => [match[2]!, match[0].startsWith('require') ? 'require-call' : 'import-statement'] as const)
  return { child: CHILD.test(code), need: ALWAYS.test(code) ? 'always' : LARGE.test(code) ? 'large' : undefined, waits: WAITS.test(code), database: DATABASE.test(code), looks: LOOKS.test(code), imports, ...exportsOf(maskSource(code)) }
}

/** What a compiled file exports, read with its strings blanked: a text that says `as default` is no export. */
function exportsOf (mask: string): Pick<Source, 'exportsAnything' | 'exportsDefault'> {
  return { exportsAnything: /\bexports?\b/.test(mask), exportsDefault: /\bexport\s*default\b|\bas default\b/.test(mask) }
}

/**
 * What the program that starts at `entry` needs: its files and its packages' are followed through their imports, as
 * the build resolves them. Only `onResolve` hooks run, so no other plugin's loading is done twice.
 */
async function needOfEntry (build: PluginBuild, entry: string, isShimTree: (file: string) => boolean, sources: Map<string, Promise<Source>>, apart: (file: string) => boolean): Promise<Entry | undefined> {
  return await needOf(entry, (file) => {
    let source = sources.get(file)
    if (source === undefined) sources.set(file, source = readSource(build, file))
    return source
  }, async (specifier, file, kind) => {
    const found = await build.resolve(specifier, { kind, resolveDir: dirname(file), importer: file, namespace: 'file' })
    const path = found.path
    return found.errors.length > 0 || found.external || found.namespace !== 'file' || !existsSync(path) || isShimTree(path) || apart(path) ? undefined : path
  })
}

/** `follow` answers the file a specifier names in `file`, or undefined for one that is none of the program's. */
async function needOf (entry: string, read: (file: string) => Promise<Source>, follow: (specifier: string, file: string, kind: ImportKind) => Promise<string | undefined>): Promise<Entry | undefined> {
  const seen = new Set<string>([entry])
  let need: SyncNeed | undefined
  let runsChild = false
  let waits = false
  let threads = false
  let looks = false
  let database = false
  let level = [entry]
  while (level.length > 0 && !(need === 'always' && waits && threads && database && runsChild)) {
    const next: string[] = []
    await Promise.all(level.map(async (file) => {
      const source = await read(file)
      runsChild ||= source.child
      if (source.need === 'always' || need === undefined) need = source.need ?? need
      waits ||= source.waits
      looks ||= source.looks
      threads ||= source.imports.some(([specifier]) => THREADS.has(specifier))
      database ||= source.database
      await Promise.all(source.imports.map(async ([specifier, kind]) => {
        // A built-in is the shim's, or nothing: there is no file of the program's to follow.
        if (specifier.startsWith('node:') || BUILTINS.has(specifier)) return
        const path = await follow(specifier, file, kind)
        if (path === undefined || seen.has(path) || !SCRIPT.test(path)) return
        seen.add(path)
        next.push(path)
      }))
    }))
    level = next
  }
  const spare = waits && threads
  if (need === undefined && !spare && !looks) return undefined
  const { exportsAnything, exportsDefault } = await read(entry)
  return { need, spare, database, looks: need === undefined && looks, runsChild, exportsAnything, exportsDefault }
}

/** What a program needs before its first line, for a build that is not esbuild's (vite.js, webpack.js). */
export interface SiteNeeds { readonly need: SyncNeed | 'none', readonly spare: boolean, readonly database: boolean, readonly looks: boolean, readonly runsChild: boolean }

/**
 * The same question for another build tool, whose own resolver `follow` asks. `given` is the text of a file that is none
 * on disk, such as a script written in a page. Files are read without a compile, so an import of types alone is followed too.
 */
export async function needsOf (entry: string, follow: (specifier: string, file: string) => Promise<string | undefined>, given: (file: string) => string | undefined): Promise<SiteNeeds | undefined> {
  const found = await needOf(entry, async (file) => {
    let text = given(file)
    try { text ??= readFileSync(file, 'utf8') } catch { return NOTHING }
    return sourceOf(maskSource(text, true))
  }, follow)
  return found === undefined ? undefined : { need: found.need ?? 'none', spare: found.spare, database: found.database, looks: found.looks, runsChild: found.runsChild }
}

const slotsOf = (entry: Pick<Entry, 'need' | 'spare'>): readonly string[] =>
  [...entry.need === undefined ? [] : ['orivon-node-shim/sync-slot'], ...entry.spare ? ['orivon-node-shim/spare-slot'] : []]

/** The entry in place of `file`: the wait, then the program. */
function heldEntry (file: string, entry: Entry, format: string, shared: boolean): string {
  const held = JSON.stringify(HELD + file)
  const slots = shared ? [] : slotsOf(entry)
  const look = entry.looks ? 'orivon-node-shim/sync-looks' : undefined
  if (entry.need === undefined && !entry.spare) {
    // Nothing to wait for: the mark, then the program.
    return format === 'esm'
      ? [`import ${JSON.stringify(look)}`, `import ${held}`, `export * from ${held}`, ...(entry.exportsDefault ? [`export { default } from ${held}`] : []), ''].join('\n')
      : [`require(${JSON.stringify(look)})`, `module.exports = require(${held})`, ''].join('\n')
  }
  if (format === 'esm') {
    return [
      ...(look === undefined ? [] : [`import ${JSON.stringify(look)}`]),
      `import { end } from ${JSON.stringify(BEGIN + (entry.need ?? 'none') + (entry.spare ? '+spare' : ''))}`,
      ...(entry.database ? ["import 'orivon-node-shim/sqlite-held-esm'"] : []),
      `import ${held}`,
      `export * from ${held}`,
      ...(entry.exportsDefault ? [`export { default } from ${held}`] : []),
      'end()',
      ''
    ].join('\n')
  }
  const engine = entry.database ? ", function () { return require('orivon-node-shim/sqlite-held').engine() }" : ''
  return [
    ...(look === undefined ? [] : [`require(${JSON.stringify(look)})`]),
    ...slots.map((slot) => `require(${JSON.stringify(slot)})`),
    // A Worker has no `module`: only a program that exports something passes it on.
    `${entry.exportsAnything ? 'module.exports = ' : ''}require('orivon-node-shim/sync-hold').hold(function () { return require(${held}) }, ${JSON.stringify(entry.need ?? 'none')}, ${String(entry.spare)}${engine})`,
    ''
  ].join('\n')
}

/** The manifest of the app the bundle is written into, where one lies in its folder or above it. */
export function listed (outDir: string, name: string): boolean {
  for (const dir of [outDir, dirname(outDir), dirname(dirname(outDir))]) {
    const manifest = join(dir, '.well-known', 'orivon.json')
    if (!existsSync(manifest)) continue
    try {
      const { assets } = JSON.parse(readFileSync(manifest, 'utf8')) as { assets?: unknown }
      return Array.isArray(assets) && assets.some((asset) => typeof asset === 'string' && asset.split('/').pop() === name)
    } catch {
      return false
    }
  }
  return false
}

export function registerSyncHold (build: PluginBuild, options: SyncHoldOptions): void {
  if (options.skip || build.initialOptions.bundle !== true) return
  const sources = new Map<string, Promise<Source>>()
  const held = new Map<string, Entry>()
  build.onStart(() => {
    sources.clear()
    held.clear()
  })
  // Only an entry point is held, and esbuild says which request is one. An `inject` file counts as one to it.
  const given = build.initialOptions.entryPoints ?? []
  const written = [
    ...(Array.isArray(given) ? given.map((each) => typeof each === 'string' ? each : each.in) : Object.values(given)),
    ...build.initialOptions.inject ?? []
  ]
  const files = written.flatMap((path) => entryFile(build, path) ?? [])
  if (files.length === 0) return
  // esbuild hands an entry that names a file in the working folder over as `./name`.
  const asked = exactly(written.map((path) => path.replace(/^\.[\\/]/, '')))
  build.onResolve({ filter: new RegExp(`^(?:\\.[\\\\/])?${asked.source.slice(1)}`) }, async (args) => {
    if (args.kind !== 'entry-point') return undefined
    const file = entryFile(build, args.path)
    if (file === undefined || !SCRIPT.test(file) || file.startsWith(`${SHIM_DIR}${sep}`) || options.isShimTree(file)) return undefined
    const entry = await needOfEntry(build, file, options.isShimTree, sources, options.apart)
    if (entry === undefined) return undefined
    held.set(file, entry)
    return { path: file, suffix: ENTRY_SUFFIX }
  })
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }))
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }))
  build.onResolve({ filter: /^orivon-node-shim\/(?:sync-(?:slot|hold|looks)|spare-slot|sqlite-held(?:-esm)?)$/ }, (args) => ({ path: join(SHIM_DIR, MODULES[args.path]!), sideEffects: true }))
  build.onLoad({ filter: /.*/, namespace: BEGIN_NAMESPACE }, (args) => {
    const [need, spare] = args.path.split('+')
    const slots = options.shared ? [] : slotsOf({ need: need === 'none' ? undefined : need as SyncNeed, spare: spare !== undefined })
    return {
      contents: [
        // Where the helper is looked for: a module script has no `document.currentScript` to say where it is.
        "globalThis[Symbol.for('orivon.shim.sync-script')] = import.meta.url",
        ...slots.map((slot) => `import ${JSON.stringify(slot)}`),
        "import { begin } from 'orivon-node-shim/sync-hold'",
        `const held = begin(${JSON.stringify(need)}, ${String(spare !== undefined)})`,
        "export const end = typeof held === 'function' ? held : await held",
        ''
      ].join('\n'),
      loader: 'js',
      resolveDir: SHIM_DIR
    }
  })
  build.onLoad({ filter: exactly(files), namespace: 'file' }, (args) => {
    const entry = args.suffix === ENTRY_SUFFIX ? held.get(args.path) : undefined
    if (entry === undefined) return undefined
    const format = build.initialOptions.format ?? (build.initialOptions.platform === 'node' ? 'cjs' : 'iife')
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: 'js', resolveDir: dirname(args.path), watchFiles: [args.path] }
  })
  if (options.child) return
  build.onEnd(async (result) => {
    if (![...held.values()].some((entry) => entry.need !== undefined)) return
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions
    const target = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
    if (target === undefined) return
    const outDir = resolve(absWorkingDir ?? process.cwd(), target)
    const runs = [...held.values()].some((entry) => entry.runsChild)
    // With `write: false` the caller places the files, told of each by its warning.
    if (write !== false) {
      mkdirSync(outDir, { recursive: true })
      copyFileSync(join(SHIM_DIR, 'fs', 'sync-agent-worker.js'), join(outDir, AGENT_NAME))
      if (runs && result.errors.length === 0) {
        await build.esbuild.build({
          entryPoints: [RUN_ENTRY], outfile: join(outDir, RUN_NAME), bundle: true, format: 'esm', platform: 'browser',
          minify: true, legalComments: 'eof', logLevel: 'silent', plugins: [options.plugin()]
        })
      }
    }
    for (const name of runs ? [AGENT_NAME, RUN_NAME] : [AGENT_NAME]) {
      const unlisted = !listed(outDir, name)
      if (!unlisted && write !== false) continue
      const add = `add "${name}" to "assets" in the app's .well-known/orivon.json`
      const todo = write !== false
        ? `${add}, and serve it beside the bundle`
        : `this build wrote nothing, so place the file at ${join(outDir, name)}${unlisted ? ` and ${add}` : ''}`
      result.warnings.push({
        id: 'orivon-shim-sync-agent', pluginName: 'orivon-shim', location: null, notes: [], detail: undefined,
        text: `This program makes synchronous calls that need ${name}: ${todo}.`
      })
    }
  })
}
