// Builds dist/: the package's modules compiled once, for a bundler that is not esbuild. A site built with Vite,
// webpack or Next aliases `fs` to `orivon-shim/node/fs` (the table is dist/aliases.json) and needs nothing else of
// this package: no plugin, no TypeScript compiled below node_modules, no `browser` field applied by hand. esbuild users
// keep the plugin, which bundles the same sources.
//
//   node --experimental-strip-types scripts/build-dist.ts [<out dir>]
//
// `npm run build:dist` runs it, and so does `prepack`: a packed or published package always holds dist/, which is
// never committed. What it writes:
//
// - node/<name>.js for every row of src/shim/module-map.ts that is a Node builtin, `<name>` as the row writes it
//   (`fs`, `fs/promises`): ES modules from one esbuild build with the package's own plugin and code splitting, so the
//   plugin's work on dependencies and `browser` fields is done here, and a module two entries share is one file under
//   chunks/, one instance in a page however many entries it imports. Each holds the exports of its source.
// - cjs/<name>.cjs: `require('<name>')` as Node answers it, the default export of node/<name>.js (the module object
//   or function), so a CommonJS and an ES importer share the one instance.
// - node/sqlite/ready.js: what a site imports before the code that opens a database. Its top-level await is the
//   start of the engine node/sqlite.js uses, which is one module of the same build. ES only, with its types: a
//   require() cannot wait.
// - node/programs.js: `setProgram` (src/shim/programs.ts), which says what program of the site a name stands for.
// - node/hold/*.js: what `orivon-shim/vite` and `/webpack` put before a site's program (src/shim/bundler/site-build.js); no site
//   imports them itself.
// - orivon-shim-sync-run.js: the module the page's helper loads to run a synchronous child, which those two lay in a site.
// - node/better-sqlite3.js: the npm package `better-sqlite3` over node:sqlite, a name aliases.json maps too.
// - electron/index.js: the Electron module, in the same build as node/ so the code they share is shared.
// - electron/remote-main.js: `@electron/remote/main`, which is not the Electron module: main and the page share a
//   realm, so its `initialize` and `enable` do nothing, as in a bundle the plugin builds.
// - ssr/electron.cjs: what a server render loads for `electron`, a stub whose members throw when called.
// - electron/boot.js and the other classic scripts of CLASSIC_ENTRIES, each bundled whole into one script with no
//   import or export, which defines its global when a <script> tag runs it. electron/utility-process.js is the one a
//   Worker starts from, not a page; electron/program-kernel.js, a module, is what the Worker of the program a site's
//   app starts first starts from. The runtime scripts and electron/utility-process.js, which the SDK copies into
//   every build of an Electron app, are minified (CLASSIC_ENTRIES says how far), with their names kept.
// - aliases.json: every specifier a site's bundler maps, and the builtins it must refuse: those src/shim/support.json
//   lists as missing, so the file is the same whichever Node builds it.
// - types/<name>.d.ts: the module's types, those of `@types/node`; for a module it does not declare, the ones written below.
// - sqlite3.wasm beside the file that holds the SQLite engine, which fetches it relative to itself.
// - plugin/<path>.compiled: each TypeScript file of src/ as the plugin compiles it, and plugin/sources.json the hash of the
//   source of each, so the plugin takes one instead of compiling it (src/shim/bundler/precompiled.ts).
//
// The MIT notices stay: the plugin adds the package's to each of its files, and esbuild keeps every legal comment at
// the end of the file that holds the code.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import hostPath, { dirname, join, posix, resolve, type PlatformPath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { build, transform, type Metafile, type Plugin } from 'esbuild'
import { orivonShimPlugin, shimAssets, shimTsconfigRaw } from '../src/shim/bundler/index.js'
import { COMPILED_FOLDER, COMPILED_SUFFIX, COMPILED_TABLE, sourceHash } from '../src/shim/bundler/precompiled.ts'
import { isInvokedDirectly } from './cli.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PACKAGE = 'orivon-shim'
/** The main side of `@electron/remote`, which a site's bundler maps beside the row of `@electron/remote`. */
const REMOTE_MAIN = { specifier: '@electron/remote/main', out: 'electron/remote-main' } as const
const ALIAS_TABLE = 'src/shim/bundler/alias-table.generated.json'
/** The output of the SQLite ready module, and the name the plugin resolves to its source. */
const SQLITE_READY = 'node/sqlite/ready'
const SQLITE_READY_SPECIFIER = 'orivon-node-shim/sqlite-ready'
/** `setProgram`, which is no module of Node's: `orivon-shim/node/programs`. */
const PROGRAMS = 'node/programs'
const PROGRAMS_SPECIFIER = 'orivon-node-shim/programs'
/** The npm package the shim answers in a module of its own. */
const BETTER_SQLITE3 = 'better-sqlite3'
/** The parts of the hold before a site's program, each a file so that a site bundles only those it needs. */
const HOLD_PARTS = {
  'node/hold/start': 'src/shim/fs/sync-hold.ts',
  'node/hold/sync': 'src/shim/fs/sync-agent.ts',
  'node/hold/spare': 'src/shim/worker/spare-slot.ts',
  'node/hold/sqlite': 'src/shim/sqlite/held.ts',
  'node/hold/child': 'src/shim/child-signals-install.ts'
} as const
const SYNC_RUN = { out: 'orivon-shim-sync-run.js', source: 'src/shim/child-process/sync-run.ts' } as const
const NODE_EXPORTS = 'src/shim/node-builtin-exports.generated.json'
const SUPPORT_TABLE = 'src/shim/support.json'

interface AliasRow { readonly specifier: string, readonly kind: 'local' | 'package', readonly implementation: string, readonly prefixOnly?: boolean }
interface NodeExports { readonly modules: Readonly<Record<string, { readonly functions: readonly string[], readonly data: readonly string[] }>> }

/**
 * A classic script: one file with every import bundled in, for a `<script>` tag or a Worker with no module system.
 * `minify` is how far it is minified, for the two the SDK copies into every build of an Electron app (their size is the
 * app's): `all` is esbuild's `minify`; `keep-marks` is its syntax and identifiers, with the whitespace left, because
 * esbuild writes the comments inside an `import()` (the three marks a site's bundler reads) only while it leaves
 * whitespace alone. Names are kept in both, so `fn.name`, `constructor.name` and the names of errors read as written.
 * `asyncContext: false`: its own `await`s carry no store, for a script that runs no code of an app after one.
 */
interface ClassicEntry { readonly out: string, readonly source: string, readonly minify?: 'all' | 'keep-marks', readonly asyncContext?: false }

/** What esbuild is given for each way of minifying a classic script. */
const MINIFY = {
  all: { minify: true, keepNames: true, legalComments: 'eof' },
  'keep-marks': { minifySyntax: true, minifyIdentifiers: true, keepNames: true, legalComments: 'eof' }
} as const

/** The scripts a build of an Electron app places: in its pages, and for the Worker of each utility process. A row whose source is not in this tree is not built. */
const CLASSIC_ENTRIES: readonly ClassicEntry[] = [
  { out: 'electron/boot.js', source: 'src/shim-electron/boot.ts' },
  // The first script of a page that imports `electron` and has no main: the Electron identity, from its tag.
  { out: 'electron/identity.js', source: 'src/shim-electron/identity-script.ts' },
  // The one shared runtime the boot loads: `electron`, and every built-in but `node:sqlite`.
  { out: 'electron/runtime.js', source: 'src/shim/bundler/shared-runtime.ts', minify: 'all' },
  // What the Worker of a utility process starts from, in the place of a page's boot and runtime: the same built-ins.
  { out: 'electron/utility-process.js', source: 'src/shim/child-process/utility-worker.ts', minify: 'keep-marks' },
  // An audio worklet made from text: what a page starts with, and the one file of the site the worklet is given.
  { out: 'worklet/page.js', source: 'src/shim/worklet/page-script.ts', asyncContext: false },
  { out: 'worklet/run.js', source: 'src/shim/worklet/run.ts', minify: 'all', asyncContext: false }
]

async function buildClassic (entry: ClassicEntry, outDir: string): Promise<void> {
  await build({
    entryPoints: [join(ROOT, entry.source)],
    outfile: join(outDir, entry.out),
    absWorkingDir: ROOT,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2023',
    logLevel: 'silent',
    // No build of an app reads these again, and each loads before anything is known of it.
    plugins: [orivonShimPlugin({ asyncContext: entry.asyncContext ?? true })],
    ...(entry.minify === undefined ? {} : MINIFY[entry.minify])
  })
}

/** The classic scripts below `folder/` alone, written into `outDir`, for a test that needs those and no other file of dist/. */
export async function buildClassicScripts (folder: string, outDir: string): Promise<string[]> {
  const entries = CLASSIC_ENTRIES.filter((entry) => entry.out.startsWith(`${folder}/`))
  for (const entry of entries) await buildClassic(entry, outDir)
  return entries.map((entry) => entry.out)
}

/** What one build wrote. */
export interface DistResult {
  /** Output name (`node/fs`) to the specifier a site imports it by (`fs`), for every ES entry. */
  readonly nodeEntries: Readonly<Record<string, string>>
  /** The named exports esbuild wrote for each ES entry, by output name. */
  readonly exports: Readonly<Record<string, readonly string[]>>
  /** Every file written, relative to the out dir, with `/`. */
  readonly files: readonly string[]
}

function readJson<T> (path: string): T {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as T
}

function posixRelative (from: string, to: string, host: PlatformPath = hostPath): string {
  return host.relative(from, to).split(host.sep).join('/')
}

/**
 * The place under `outDir`, with `/`, of an output file esbuild's metafile names. The metafile writes a path relative to
 * the build's working directory (`root`), and the absolute path where there is no relative one: an output folder on
 * another drive than the checkout, as a temporary folder is on Windows. `resolve` takes either, where joining `root` to
 * an absolute path would run the two together. `host` is the path module of the machine the paths belong to.
 */
export function outputInOutDir (root: string, outDir: string, output: string, host: PlatformPath = hostPath): string {
  return posixRelative(outDir, host.resolve(root, output), host)
}

/** A row the Electron module answers (`electron`, and what aliases it): its implementation is a file of src/shim-electron/. */
function isElectronRow (row: AliasRow): boolean {
  return row.kind === 'local' && row.implementation.startsWith('../shim-electron/')
}

/** The specifier the plugin resolves a row by: a builtin's `node:` form, which names a `prefixOnly` row too. */
function pluginSpecifier (row: AliasRow): string {
  return isElectronRow(row) ? row.specifier : `node:${row.specifier}`
}

/**
 * The source of an ES entry. A local row's module is ES already: its exports pass through. A package row's is CommonJS,
 * whose names an ES module cannot re-export by `export *`: each of Node's names for the module is read off it once.
 */
function entrySource (row: AliasRow, nodeExports: NodeExports): string {
  const specifier = JSON.stringify(pluginSpecifier(row))
  if (row.kind === 'local') return `export * from ${specifier}\nexport { default } from ${specifier}\n`
  const node = nodeExports.modules[row.specifier]
  if (node === undefined) throw new Error(`${NODE_EXPORTS} has no row for '${row.specifier}', a package row of ${ALIAS_TABLE}`)
  const names = [...node.functions, ...node.data].sort()
  return `import shaped from ${specifier}\nexport default shaped\nexport const { ${names.join(', ')} } = shaped\n`
}

const ENTRY_PREFIX = 'orivon-dist:'

/** Resolves each `orivon-dist:<out>` entry point to the source written for it. */
function entriesPlugin (sources: ReadonlyMap<string, string>): Plugin {
  return {
    name: 'orivon-dist-entries',
    setup (b) {
      b.onResolve({ filter: /^orivon-dist:/ }, (args) => ({ path: args.path.slice(ENTRY_PREFIX.length), namespace: 'orivon-dist' }))
      b.onLoad({ filter: /.*/, namespace: 'orivon-dist' }, (args) => ({ contents: sources.get(args.path) ?? '', resolveDir: ROOT, loader: 'js' }))
    }
  }
}

const ENGINE = /[\\/]@sqlite\.org[\\/]sqlite-wasm[\\/]dist[\\/]index\.mjs$/
const ENGINE_WORKERS = /new URL\("(sqlite3-worker1\.mjs|sqlite3-opfs-async-proxy\.js)", import\.meta\.url\)/g

/**
 * The SQLite engine names two worker scripts the shim never starts (its own file layer replaces OPFS, and it uses no
 * worker API of the engine) as `new URL('<file>', import.meta.url)`. Vite and webpack take that form for a file to
 * bundle, and fail when it is not there; the plugin's bundles ship neither file. Written `String(import.meta.url)`,
 * no bundler reads it, and at run time it is the same URL. `sqlite3.wasm` keeps its form: a bundler emits the file.
 */
function engineWorkersPlugin (): Plugin {
  return {
    name: 'orivon-dist-engine-workers',
    setup (b) {
      b.onLoad({ filter: ENGINE }, (args) => {
        let found = 0
        const contents = readFileSync(args.path, 'utf8').replace(ENGINE_WORKERS, (_form, name: string) => {
          found += 1
          return `new URL(${JSON.stringify(name)}, String(import.meta.url))`
        })
        if (found !== 2) throw new Error(`${args.path} names its worker scripts ${String(found)} times, not twice: read how the engine starts them again`)
        return { contents, loader: 'js' }
      })
    }
  }
}

/** `require('<name>')`: the default export of the ES entry, as the plugin's own `require()` answers it. */
function cjsWrapper (from: string, esm: string): string {
  return [
    `// require() of this module answers what Node's does: the module object or function, the default export of the ES module beside`,
    `// it, so a CommonJS and an ES importer share one instance.`,
    `'use strict'`,
    `const namespace = require(${JSON.stringify(posixRelative(from, esm).replace(/^(?!\.)/, './'))})`,
    `const shaped = namespace.default`,
    `module.exports = (typeof shaped === 'function' || (typeof shaped === 'object' && shaped !== null)) ? shaped : Object.assign({ __esModule: true }, namespace)`,
    ''
  ].join('\n')
}

/**
 * `electron` for a server render (the `node` condition). A page that imports `electron` is rendered on a server by
 * some frameworks before the browser runs it; there the module loads, and every member, and every member read off one,
 * is a function that throws an `ElectronShimError` when called or constructed. Its names are written one by one, so
 * Node's ES import of this CommonJS file finds them; any other name read off the module is a stub too.
 */
function ssrStub (names: readonly string[]): string {
  return [
    `// \`electron\` for a server render. Every member throws an ElectronShimError when called or constructed: Electron`,
    `// runs only in the page, which loads orivon-shim/electron under the \`browser\` condition.`,
    `'use strict'`,
    `function refusal (api) {`,
    `  const error = new Error(\`\${api}() runs only in the page: this is a server render, where orivon-shim/electron is a stub\`)`,
    `  error.name = 'ElectronShimError'`,
    `  error.api = api`,
    `  error.reason = 'unimplemented'`,
    `  return error`,
    `}`,
    `function member (api) {`,
    `  return new Proxy(function () {}, {`,
    `    apply () { throw refusal(api) },`,
    `    construct () { throw refusal(api) },`,
    `    get (target, key) { return typeof key === 'string' && key !== 'then' && key !== 'prototype' ? member(\`\${api}.\${key}\`) : target[key] }`,
    `  })`,
    `}`,
    ...names.map((name) => `exports.${name} = member('electron.${name}')`),
    `module.exports = new Proxy(exports, {`,
    `  get (target, key) { return typeof key !== 'string' || key in target || key === '__esModule' || key === 'then' ? target[key] : member(\`electron.\${key}\`) }`,
    `})`,
    ''
  ].join('\n')
}

/**
 * The `@types/node` modules declared with `export =`, which `export *` cannot re-export: their types re-export the
 * declaration whole. The types test fails when a module changes form.
 */
const EXPORT_ASSIGNED = new Set(['assert', 'assert/strict', 'console', 'constants', 'events', 'module', 'path', 'path/posix', 'path/win32', 'process', 'stream', 'test'])

/**
 * The types of the Node modules `@types/node` does not declare: `sys`, which is `util`, and the legacy names Node keeps
 * for classes and helpers other modules export (`_http_*`, `_stream_*`, `_tls_*`). A symbol is a `unique symbol`, as the
 * module's own is; a function that refuses by name is typed as the `never` it returns.
 */
const UNDECLARED_TYPES: Readonly<Record<string, string>> = {
  sys: "export * from 'node:util'\nimport type * as node from 'node:util'\ndeclare const shaped: typeof node\nexport default shaped\n",
  _http_agent: [
    "import { Agent, globalAgent } from 'node:http'", 'export { Agent, globalAgent }',
    'declare const shaped: { Agent: typeof Agent, globalAgent: typeof globalAgent }', 'export default shaped', ''
  ].join('\n'),
  _http_client: [
    "import { ClientRequest } from 'node:http'", 'export { ClientRequest }',
    'declare const shaped: { ClientRequest: typeof ClientRequest }', 'export default shaped', ''
  ].join('\n'),
  _http_incoming: [
    "import { IncomingMessage } from 'node:http'", 'export { IncomingMessage }',
    'type PausableSocket = { _paused?: boolean, readable?: boolean, resume: () => unknown, pause: () => unknown }',
    'export declare function readStart (socket: PausableSocket | null | undefined): void',
    'export declare function readStop (socket: PausableSocket | null | undefined): void',
    'declare const shaped: { IncomingMessage: typeof IncomingMessage, readStart: typeof readStart, readStop: typeof readStop }', 'export default shaped', ''
  ].join('\n'),
  _http_outgoing: [
    "import { OutgoingMessage, validateHeaderName, validateHeaderValue } from 'node:http'", 'export { OutgoingMessage, validateHeaderName, validateHeaderValue }',
    'export declare const kHighWaterMark: unique symbol', 'export declare const kUniqueHeaders: unique symbol',
    'export declare function parseUniqueHeadersOption (headers: unknown): Set<string> | null',
    'declare const shaped: { OutgoingMessage: typeof OutgoingMessage, validateHeaderName: typeof validateHeaderName, validateHeaderValue: typeof validateHeaderValue, kHighWaterMark: typeof kHighWaterMark, kUniqueHeaders: typeof kUniqueHeaders, parseUniqueHeadersOption: typeof parseUniqueHeadersOption }',
    'export default shaped', ''
  ].join('\n'),
  _http_server: [
    "import { STATUS_CODES, Server, ServerResponse } from 'node:http'", 'export { STATUS_CODES, Server, ServerResponse }',
    'export declare const kServerResponse: unique symbol', 'export declare const kConnectionsCheckingInterval: unique symbol',
    'export declare function setupConnectionsTracking (this: unknown): void',
    'export declare function storeHTTPOptions (this: object, options: object): void',
    'export declare function httpServerPreClose (server: object): void',
    'export declare function _connectionListener (...args: unknown[]): never',
    'declare const shaped: { STATUS_CODES: typeof STATUS_CODES, Server: typeof Server, ServerResponse: typeof ServerResponse, kServerResponse: typeof kServerResponse, kConnectionsCheckingInterval: typeof kConnectionsCheckingInterval, setupConnectionsTracking: typeof setupConnectionsTracking, storeHTTPOptions: typeof storeHTTPOptions, httpServerPreClose: typeof httpServerPreClose, _connectionListener: typeof _connectionListener }',
    'export default shaped', ''
  ].join('\n'),
  _http_common: [
    'export declare function _checkIsHttpToken (value: string): boolean', 'export declare function _checkInvalidHeaderChar (value: string): boolean',
    'export declare const chunkExpression: RegExp', 'export declare const continueExpression: RegExp', "export declare const CRLF: '\\r\\n'",
    'export declare const methods: string[]', 'export declare const kIncomingMessage: unique symbol', 'export declare const kSkipPendingData: unique symbol',
    'export declare const parsers: undefined', 'export declare function isLenient (): boolean',
    'export declare function prepareError (err: Error, parser: { getCurrentBuffer: () => unknown }, rawPacket?: unknown): void',
    'export declare function HTTPParser (...args: unknown[]): never', 'export declare function freeParser (...args: unknown[]): never',
    'declare const shaped: { _checkIsHttpToken: typeof _checkIsHttpToken, _checkInvalidHeaderChar: typeof _checkInvalidHeaderChar, chunkExpression: RegExp, continueExpression: RegExp, CRLF: string, methods: string[], kIncomingMessage: typeof kIncomingMessage, kSkipPendingData: typeof kSkipPendingData, parsers: undefined, isLenient: typeof isLenient, prepareError: typeof prepareError, HTTPParser: typeof HTTPParser, freeParser: typeof freeParser }',
    'export default shaped', ''
  ].join('\n'),
  _stream_duplex: [
    "import { Duplex } from 'node:stream'", 'export declare const from: typeof Duplex.from', 'export declare const fromWeb: typeof Duplex.fromWeb', 'export declare const toWeb: typeof Duplex.toWeb',
    'export default Duplex', ''
  ].join('\n'),
  _stream_readable: [
    "import { Readable } from 'node:stream'", 'export declare const ReadableState: unknown', 'export declare const _fromList: (...args: unknown[]) => unknown',
    'export declare const from: typeof Readable.from', 'export declare const fromWeb: typeof Readable.fromWeb', 'export declare const toWeb: typeof Readable.toWeb',
    'export declare const wrap: (...args: unknown[]) => unknown', 'export default Readable', ''
  ].join('\n'),
  _stream_writable: [
    "import { Writable } from 'node:stream'", 'export declare const WritableState: unknown', 'export declare const fromWeb: typeof Writable.fromWeb', 'export declare const toWeb: typeof Writable.toWeb',
    'export default Writable', ''
  ].join('\n'),
  _stream_passthrough: "import { PassThrough } from 'node:stream'\nexport default PassThrough\n",
  _stream_transform: "import { Transform } from 'node:stream'\nexport default Transform\n",
  _stream_wrap: 'declare const JSStreamSocket: { new (stream: unknown): never, (stream: unknown): never }\nexport default JSStreamSocket\n',
  _tls_common: [
    "import type { SecureContext } from 'node:tls'", "import { createSecureContext } from 'node:tls'", 'export type { SecureContext }', 'export { createSecureContext }',
    'export declare function translatePeerCertificate (certificate: object | null | undefined): object | null',
    'declare const shaped: { createSecureContext: typeof createSecureContext, translatePeerCertificate: typeof translatePeerCertificate }', 'export default shaped', ''
  ].join('\n'),
  _tls_wrap: [
    "import { Server, TLSSocket, connect, createServer } from 'node:tls'", 'export { Server, TLSSocket, connect, createServer }',
    'declare const shaped: { Server: typeof Server, TLSSocket: typeof TLSSocket, connect: typeof connect, createServer: typeof createServer }', 'export default shaped', ''
  ].join('\n')
}

/** What src/shim/programs.ts, in-page-option.ts and in-page-files.ts of src/shim/child-process export, in one file that needs nothing else. */
const PROGRAMS_TYPES = [
  'export type SiteAddress = string | readonly string[]',
  'export interface InPagePiece { readonly url: string, readonly sha256: string }',
  'export interface InPageFile {',
  '  readonly path: string',
  '  readonly url?: SiteAddress',
  '  readonly sha256: string',
  '  readonly size?: number',
  '  readonly mtime?: number',
  '  readonly executable?: boolean',
  '  readonly pieces?: { readonly size: number, readonly parts: readonly InPagePiece[] }',
  '  readonly in?: { readonly pack: string, readonly offset: number }',
  '}',
  "export type InPagePack = Pick<InPageFile, 'path' | 'url' | 'sha256' | 'pieces'> & { readonly size: number }",
  'export interface InPageArchived { readonly path: string, readonly offset: number, readonly size: number, readonly mode?: number }',
  'export interface InPageArchive { readonly url: SiteAddress, readonly sha256: string, readonly files: readonly InPageArchived[] }',
  'export interface ProgramOption {',
  '  readonly url: SiteAddress',
  '  readonly sha256: string',
  '  readonly path?: string',
  '  readonly files?: readonly InPageFile[]',
  '  readonly packs?: readonly InPagePack[]',
  '  readonly archives?: readonly InPageArchive[]',
  '  readonly env?: Readonly<Record<string, string>>',
  '  readonly ahead?: boolean | readonly string[]',
  '  readonly gzip?: string',
  '  readonly gzipOnly?: boolean',
  '}',
  'export declare function setProgram (name: string, option: ProgramOption): void',
  ''
].join('\n')

/** The package's own types are `@types/better-sqlite3`'s, which a site that uses it already has. */
const BETTER_SQLITE3_TYPES = 'declare const Database: any\nexport default Database\nexport declare const SqliteError: any\n'

/**
 * The types of a Node module entry: `@types/node`'s, which a site's own TypeScript already has. They sit in types/, a
 * CommonJS folder, so a module declared with `export =` gives a default and its names under every module resolution.
 */
function nodeTypes (row: AliasRow): string {
  const specifier = JSON.stringify(`node:${row.specifier}`)
  const undeclared = UNDECLARED_TYPES[row.specifier]
  if (undeclared !== undefined) return undeclared
  if (EXPORT_ASSIGNED.has(row.specifier)) return `import node = require(${specifier})\nexport = node\n`
  return `export * from ${specifier}\nimport type * as node from ${specifier}\ndeclare const shaped: typeof node\nexport default shaped\n`
}

/**
 * The aliases a site's bundler maps, and the builtins with no module here. Each row of the alias table is its bare and
 * `node:` form (only `node:sqlite` for a row the bare name of which is another package), each pointing at its entry;
 * `electron` and what aliases it point at the Electron module, and `@electron/remote/main`, beside `@electron/remote`,
 * at a module of its own. `unmapped` is each name of `missing` that no alias maps, as Node names it: bare, or
 * `node:`-prefixed where only that form is a builtin. The build gives it `missing.node` of support.json, which names
 * every builtin of the Node the table follows, not of the Node that builds.
 */
export function aliasesFor (rows: readonly AliasRow[], missing: readonly string[]): { schema: 1, modules: Record<string, string>, unmapped: string[] } {
  const modules: Record<string, string> = {}
  for (const row of rows) {
    if (isElectronRow(row)) {
      modules[row.specifier] = `${PACKAGE}/electron`
      if (row.specifier === '@electron/remote') modules[REMOTE_MAIN.specifier] = `${PACKAGE}/${REMOTE_MAIN.out}`
      continue
    }
    const target = `${PACKAGE}/node/${row.specifier}`
    if (row.prefixOnly !== true) modules[row.specifier] = target
    modules[`node:${row.specifier}`] = target
  }
  if (modules['node:sqlite'] !== undefined) modules[BETTER_SQLITE3] = `${PACKAGE}/node/${BETTER_SQLITE3}`
  const unmapped = [...new Set(missing)].filter((name) => modules[name] === undefined && modules[`node:${name}`] === undefined).sort()
  return { schema: 1, modules, unmapped }
}

/** The output file of `metafile` that holds `input`, if one does. */
function outputHolding (metafile: Metafile, input: (path: string) => boolean): string | undefined {
  return Object.entries(metafile.outputs).find(([, output]) => Object.keys(output.inputs).some(input))?.[0]
}

function write (outDir: string, path: string, contents: string, written: string[]): void {
  const file = join(outDir, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
  written.push(path)
}

/** Writes each TypeScript file of src/ as the plugin compiles it, and the table of what each was compiled from. */
async function compileForPlugin (outDir: string, written: string[]): Promise<void> {
  const sources = join(ROOT, 'src')
  const names = readdirSync(sources, { recursive: true, encoding: 'utf8' })
    .map((name) => name.split(hostPath.sep).join('/'))
    .filter((name) => /\.[cm]?ts$/.test(name) && !/\.d\.[cm]?ts$/.test(name) && !name.split('/').includes('tests'))
    .sort()
  const table: Record<string, string> = {}
  await Promise.all(names.map(async (name) => {
    const source = readFileSync(join(sources, name), 'utf8')
    const { code } = await transform(source, { loader: 'ts', tsconfigRaw: shimTsconfigRaw, sourcefile: join(sources, name) })
    table[name] = sourceHash(source)
    write(outDir, `${COMPILED_FOLDER}/${name}${COMPILED_SUFFIX}`, code, written)
  }))
  write(outDir, `${COMPILED_FOLDER}/${COMPILED_TABLE}`, `${JSON.stringify(Object.fromEntries(names.map((name) => [name, table[name]])))}\n`, written)
}

/** Builds dist/ into `outDir`, emptied first. */
export async function buildDist (outDir: string = join(ROOT, 'dist')): Promise<DistResult> {
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const rows = readJson<{ entries: AliasRow[] }>(ALIAS_TABLE).entries
  const nodeExports = readJson<NodeExports>(NODE_EXPORTS)
  const written: string[] = []
  // The files below are ES modules to Node and to every bundler; the .cjs files are CommonJS by their extension.
  write(outDir, 'package.json', `${JSON.stringify({ type: 'module', private: true }, null, 2)}\n`, written)
  write(outDir, 'types/package.json', `${JSON.stringify({ type: 'commonjs', private: true }, null, 2)}\n`, written)

  const sources = new Map<string, string>()
  const nodeEntries: Record<string, string> = {}
  for (const row of rows) {
    if (isElectronRow(row)) continue
    sources.set(`node/${row.specifier}`, entrySource(row, nodeExports))
    nodeEntries[`node/${row.specifier}`] = row.prefixOnly === true ? `node:${row.specifier}` : row.specifier
  }
  sources.set(SQLITE_READY, `import ${JSON.stringify(SQLITE_READY_SPECIFIER)}\n`)
  sources.set(PROGRAMS, `export { setProgram } from ${JSON.stringify(PROGRAMS_SPECIFIER)}\n`)
  sources.set(`node/${BETTER_SQLITE3}`, `export * from ${JSON.stringify(BETTER_SQLITE3)}\nexport { default } from ${JSON.stringify(BETTER_SQLITE3)}\n`)
  for (const [out, source] of Object.entries(HOLD_PARTS)) sources.set(out, `export * from ${JSON.stringify(join(ROOT, source))}\n`)
  sources.set('electron/index', 'export * from "electron"\nexport { default } from "electron"\n')
  // The plugin answers the specifier with its own CommonJS module, whose names an ES module reads off it.
  const remoteMain = JSON.stringify(REMOTE_MAIN.specifier)
  sources.set(REMOTE_MAIN.out, `import main from ${remoteMain}\nexport default main\nexport const { initialize, enable } = main\n`)

  const modules = await build({
    entryPoints: [...sources.keys()].map((out) => ({ in: `${ENTRY_PREFIX}${out}`, out })),
    outdir: outDir,
    absWorkingDir: ROOT,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2023',
    chunkNames: 'chunks/[name]-[hash]',
    metafile: true,
    logLevel: 'silent',
    // Left as written: a site's bundler rewrites them with its own code, through `orivon-shim/vite` or `/webpack`.
    plugins: [entriesPlugin(sources), engineWorkersPlugin(), orivonShimPlugin({ asyncContext: false })]
  })
  const exportsOf: Record<string, readonly string[]> = {}
  for (const [path, output] of Object.entries(modules.metafile.outputs)) {
    const file = outputInOutDir(ROOT, outDir, path)
    written.push(file)
    if (output.entryPoint !== undefined) exportsOf[file.replace(/\.js$/, '')] = [...output.exports].sort()
  }

  for (const out of Object.keys(nodeEntries)) {
    write(outDir, `cjs/${out.slice('node/'.length)}.cjs`, cjsWrapper(join(outDir, 'cjs', dirname(out.slice('node/'.length))), join(outDir, `${out}.js`)), written)
    const row = rows.find((candidate) => `node/${candidate.specifier}` === out)!
    write(outDir, `types/${row.specifier}.d.ts`, nodeTypes(row), written)
  }
  write(outDir, `cjs/${BETTER_SQLITE3}.cjs`, cjsWrapper(join(outDir, 'cjs'), join(outDir, `node/${BETTER_SQLITE3}.js`)), written)
  for (const out of [...Object.keys(HOLD_PARTS), `node/${BETTER_SQLITE3}`]) write(outDir, `types/${out.slice('node/'.length)}.d.ts`, out.endsWith(BETTER_SQLITE3) ? BETTER_SQLITE3_TYPES : 'export {}\n', written)
  write(outDir, `types/${SQLITE_READY.slice('node/'.length)}.d.ts`, 'export {}\n', written)
  write(outDir, `types/${PROGRAMS.slice('node/'.length)}.d.ts`, PROGRAMS_TYPES, written)
  write(outDir, 'ssr/electron.cjs', ssrStub((exportsOf['electron/index'] ?? []).filter((name) => name !== 'default')), written)

  for (const entry of CLASSIC_ENTRIES) {
    if (!existsSync(join(ROOT, entry.source))) continue
    await buildClassic(entry, outDir)
    written.push(entry.out)
  }

  await build({
    entryPoints: [join(ROOT, SYNC_RUN.source)], outfile: join(outDir, SYNC_RUN.out), absWorkingDir: ROOT, bundle: true, format: 'esm',
    platform: 'browser', minify: true, legalComments: 'eof', logLevel: 'silent', plugins: [orivonShimPlugin()]
  })
  written.push(SYNC_RUN.out)

  // The Worker of the program an app starts first, as a file of its own: the runtime script above carries the same script packed (src/shim/worker/launch.ts) for a build that places none.
  write(outDir, 'electron/program-kernel.js', inflateRawSync(Buffer.from(readJson<{ packed: string }>('src/shim/worker/runtime-wasix.generated.json').packed, 'base64')).toString(), written)

  // The engine fetches sqlite3.wasm relative to the file that holds its code.
  const engine = outputHolding(modules.metafile, (input) => input.includes('@sqlite.org/sqlite-wasm/'))
  if (engine !== undefined) {
    for (const asset of shimAssets()) {
      const to = posix.join(posix.dirname(outputInOutDir(ROOT, outDir, engine)), asset.name)
      copyFileSync(asset.path, join(outDir, to))
      written.push(to)
    }
  }

  const missing = readJson<{ missing: { node: readonly string[] } }>(SUPPORT_TABLE).missing.node
  await compileForPlugin(outDir, written)
  write(outDir, 'aliases.json', `${JSON.stringify(aliasesFor(rows, missing), null, 2)}\n`, written)
  return { nodeEntries, exports: exportsOf, files: written.sort() }
}

if (isInvokedDirectly(import.meta.url)) {
  const out = process.argv[2] === undefined ? undefined : resolve(process.argv[2])
  const result = await buildDist(out)
  console.log(`dist/: ${String(Object.keys(result.nodeEntries).length)} Node modules, the Electron module and ${String(result.files.length)} files`)
}
