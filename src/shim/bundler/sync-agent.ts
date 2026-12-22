// What the plugin does for the page's synchronous calls past its blocking channel: it reads which of a program's own
// files name a call that needs the helper (fs/sync-agent.ts), puts the wait for it before such an entry (fs/sync-hold.ts),
// writes the helper's file beside the bundle and says so when the manifest does not list it. A program that names none
// is built exactly as without this file. Like the plugin, erasable TypeScript with `node:` imports only.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ImportKind, Loader, PluginBuild } from 'esbuild'

export type SyncNeed = 'always' | 'large'

/**
 * The names that need the helper, in the code of the app and of its packages. A lane that gives the page another call
 * over the helper adds it here: under `always` where no first call can work without it, else under `large`.
 */
export const SYNC_NAMES: Readonly<Record<SyncNeed, readonly string[]>> = {
  always: ['spawnSync', 'execSync', 'execFileSync', 'DatabaseSync'],
  large: [
    'readFileSync', 'copyFileSync', 'cpSync', 'truncateSync', 'rmSync',
    'openSync', 'readSync', 'writeSync', 'readvSync', 'writevSync', 'appendFileSync', 'ftruncateSync', 'fsyncSync', 'fdatasyncSync', 'Utf8Stream'
  ]
}
/** A package whose use is a synchronous database, by the name a program imports it with. */
const ALWAYS_PACKAGES = ['better-sqlite3']

/** A program with one also has the SQLite engine loaded before it starts (sqlite/held.ts): a database opens synchronously. */
const DATABASE = new RegExp(`\\bDatabaseSync\\b|['"](?:${ALWAYS_PACKAGES.join('|')})['"]`)
const ALWAYS = new RegExp(`\\b(?:${SYNC_NAMES.always.join('|')})\\b|['"](?:${ALWAYS_PACKAGES.join('|')})['"]`)
const LARGE = new RegExp(`\\b(?:${SYNC_NAMES.large.join('|')})\\b`)

const SHIM_DIR = fileURLToPath(new URL('../', import.meta.url))
export const AGENT_NAME = 'orivon-shim-sync-agent.js'
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/
const LOADERS: Readonly<Record<string, Loader>> = { '.js': 'js', '.cjs': 'js', '.mjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.cts': 'ts', '.mts': 'ts', '.tsx': 'tsx' }
const ENTRY_SUFFIX = '?orivon-sync'
const HELD = 'orivon-shim-held:'
const BEGIN = 'orivon-shim-sync-begin:'
const BEGIN_NAMESPACE = 'orivon-shim-sync-begin'
const MODULES: Readonly<Record<string, string>> = {
  'orivon-node-shim/sync-slot': join('fs', 'sync-agent.ts'),
  'orivon-node-shim/sync-hold': join('fs', 'sync-hold.ts'),
  'orivon-node-shim/sqlite-held': join('sqlite', 'held.ts'),
  'orivon-node-shim/sqlite-held-esm': join('sqlite', 'held-esm.ts')
}

interface Entry { readonly need: SyncNeed, readonly database: boolean, readonly exportsAnything: boolean, readonly exportsDefault: boolean }

export interface SyncHoldOptions {
  /** `modules: 'shared'`: the helper's code is the shared runtime's, so the bundle gets the wait alone. */
  readonly shared: boolean
  /** A preload and a utility process are no page: nothing is held. */
  readonly skip: boolean
  /** True for a file of the shim or of a package it stands on, whose names are not the program's. */
  readonly isShimTree: (file: string) => boolean
}

/** The file an entry point names, by its real path, or undefined where it is none on disk. */
function entryFile (build: PluginBuild, path: string): string | undefined {
  const base = resolve(build.initialOptions.absWorkingDir ?? process.cwd(), path)
  const extensions = build.initialOptions.resolveExtensions ?? ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts']
  const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join(base, `index${ext}`))]
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
  return found === undefined ? undefined : realpathSync(found)
}

interface Source { readonly need: SyncNeed | undefined, readonly database: boolean, readonly imports: readonly (readonly [string, ImportKind])[], readonly exportsAnything: boolean, readonly exportsDefault: boolean }

const IMPORTS = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'])((?:(?!\1)[^\n\\])+)\1/g

/** What a file names and imports, read with its comments left out. A file esbuild cannot compile alone is read as it is. */
async function readSource (build: PluginBuild, file: string): Promise<Source> {
  let source: string
  try { source = readFileSync(file, 'utf8') } catch { return { need: undefined, database: false, imports: [], exportsAnything: false, exportsDefault: false } }
  let code = source
  try {
    const loader = build.initialOptions.loader?.[extname(file)] ?? LOADERS[extname(file)] ?? 'js'
    code = (await build.esbuild.transform(source, { loader, minifyWhitespace: true, legalComments: 'none', logLevel: 'silent' })).code
  } catch {}
  const imports = [...code.matchAll(IMPORTS)].map((match) => [match[2]!, match[0].startsWith('require') ? 'require-call' : 'import-statement'] as const)
  return { need: ALWAYS.test(code) ? 'always' : LARGE.test(code) ? 'large' : undefined, database: DATABASE.test(code), imports, exportsAnything: /\bexports?\b/.test(code), exportsDefault: /\bexport\s*default\b|\bas default\b/.test(code) }
}

/**
 * What the program that starts at `entry` needs: its files and its packages' are followed through their imports, as
 * the build resolves them. Only `onResolve` hooks run, so no other plugin's loading is done twice.
 */
async function needOfEntry (build: PluginBuild, entry: string, isShimTree: (file: string) => boolean, sources: Map<string, Promise<Source>>): Promise<Entry | undefined> {
  const read = (file: string): Promise<Source> => {
    let source = sources.get(file)
    if (source === undefined) sources.set(file, source = readSource(build, file))
    return source
  }
  const seen = new Set<string>([entry])
  let need: SyncNeed | undefined
  let database = false
  let level = [entry]
  while (level.length > 0 && !(need === 'always' && database)) {
    const next: string[] = []
    await Promise.all(level.map(async (file) => {
      const source = await read(file)
      if (source.need === 'always' || need === undefined) need = source.need ?? need
      database ||= source.database
      await Promise.all(source.imports.map(async ([specifier, kind]) => {
        const found = await build.resolve(specifier, { kind, resolveDir: dirname(file), importer: file, namespace: 'file' })
        const path = found.path
        if (found.errors.length > 0 || found.external || found.namespace !== 'file' || seen.has(path) || !SCRIPT.test(path) || !existsSync(path) || isShimTree(path)) return
        seen.add(path)
        next.push(path)
      }))
    }))
    level = next
  }
  if (need === undefined) return undefined
  const { exportsAnything, exportsDefault } = await read(entry)
  return { need, database, exportsAnything, exportsDefault }
}

/** The entry in place of `file`: the wait, then the program. */
function heldEntry (file: string, entry: Entry, format: string, shared: boolean): string {
  const held = JSON.stringify(HELD + file)
  const slot = shared ? '' : 'orivon-node-shim/sync-slot'
  if (format === 'esm') {
    return [
      `import { end } from ${JSON.stringify(BEGIN + entry.need)}`,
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
    ...(slot === '' ? [] : [`require(${JSON.stringify(slot)})`]),
    // A Worker has no `module`: only a program that exports something passes it on.
    `${entry.exportsAnything ? 'module.exports = ' : ''}require('orivon-node-shim/sync-hold').hold(function () { return require(${held}) }, ${JSON.stringify(entry.need)}${engine})`,
    ''
  ].join('\n')
}

/** The manifest of the app the bundle is written into, where one lies in its folder or above it. */
function listed (outDir: string): boolean {
  for (const dir of [outDir, dirname(outDir), dirname(dirname(outDir))]) {
    const manifest = join(dir, '.well-known', 'orivon.json')
    if (!existsSync(manifest)) continue
    try {
      const { assets } = JSON.parse(readFileSync(manifest, 'utf8')) as { assets?: unknown }
      return Array.isArray(assets) && assets.some((asset) => typeof asset === 'string' && asset.split('/').pop() === AGENT_NAME)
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
  build.onResolve({ filter: /.*/ }, async (args) => {
    if (args.kind !== 'entry-point') return undefined
    const file = entryFile(build, args.path)
    if (file === undefined || !SCRIPT.test(file) || file.startsWith(`${SHIM_DIR}${sep}`) || options.isShimTree(file)) return undefined
    const entry = await needOfEntry(build, file, options.isShimTree, sources)
    if (entry === undefined) return undefined
    held.set(file, entry)
    return { path: file, suffix: ENTRY_SUFFIX }
  })
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }))
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }))
  build.onResolve({ filter: /^orivon-node-shim\/(?:sync-(?:slot|hold)|sqlite-held(?:-esm)?)$/ }, (args) => ({ path: join(SHIM_DIR, MODULES[args.path]!), sideEffects: true }))
  build.onLoad({ filter: /.*/, namespace: BEGIN_NAMESPACE }, (args) => ({
    contents: [
      ...(options.shared ? [] : ["import 'orivon-node-shim/sync-slot'"]),
      "import { begin } from 'orivon-node-shim/sync-hold'",
      `const held = begin(${JSON.stringify(args.path)})`,
      "export const end = typeof held === 'function' ? held : await held",
      ''
    ].join('\n'),
    loader: 'js',
    resolveDir: SHIM_DIR
  }))
  build.onLoad({ filter: SCRIPT, namespace: 'file' }, (args) => {
    const entry = args.suffix === ENTRY_SUFFIX ? held.get(args.path) : undefined
    if (entry === undefined) return undefined
    const format = build.initialOptions.format ?? (build.initialOptions.platform === 'node' ? 'cjs' : 'iife')
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: 'js', resolveDir: dirname(args.path), watchFiles: [args.path] }
  })
  build.onEnd((result) => {
    if (held.size === 0) return
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions
    const target = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
    if (target === undefined) return
    const outDir = resolve(absWorkingDir ?? process.cwd(), target)
    if (write !== false) {
      mkdirSync(outDir, { recursive: true })
      copyFileSync(join(SHIM_DIR, 'fs', 'sync-agent-worker.js'), join(outDir, AGENT_NAME))
    }
    if (!listed(outDir)) {
      result.warnings.push({
        id: 'orivon-shim-sync-agent', pluginName: 'orivon-shim', location: null, notes: [], detail: undefined,
        text: `This program makes synchronous calls that need ${AGENT_NAME}: add "${AGENT_NAME}" to "assets" in the app's .well-known/orivon.json, and serve it beside the bundle.`
      })
    }
  })
}
