// A site's own bundler, with no plugin of this package: only the aliases of dist/aliases.json. Each builds the same
// page (../fixtures/bundlers/) from a project where the package is installed as npm lays it out, and each bundle must
// hold the shim's modules themselves, never an empty stand-in, with one copy of a module two entries share, and run.
// The config each bundler needs is written here once, in `BUNDLERS`, and nowhere else. Each bundler has a test file of
// its own (../dist-bundlers-*.test.ts), with a project of its own: all of them in one process take over three gigabytes.

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build as esbuild } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildDist } from '../../build-dist.js'
import { unresolvedBuiltins } from '../../pack-smoke.mjs'
import { installFakeOrivon } from './fake-orivon.js'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../fixtures/bundlers/', import.meta.url))

/** A string of src/shim/orivon-global.ts, which both `fs` and `http` import: a bundle holds it once. */
const SHARED = 'orivon-node-shim: window.orivon is not present'
/** A string of src/shim/fs/dir.ts, which `fs` imports: the shim's `fs` is in the bundle, not a stand-in. */
const FS_CODE = 'Cannot do synchronous work on directory handle with concurrent asynchronous operations'
/** A string of src/shim/polyfills/path-node.ts, which the page's require('path'), the package's and `http`'s own all reach. */
const PATH_CODE = 'COM9'
/** What each bundler writes for a module it replaced with an empty one. */
const EMPTY_STAND_INS = ['__vite-browser-external', '(ignored)', '(disabled)']

/** The project the page is built from, and the table of its aliases, once `setUpProject`'s hook has run. */
export let project: string
export let aliases: Record<string, string>

/** Installs the package, built from this checkout, in a new project before the file's tests, and takes it away after them. */
export function setUpProject (): void {
  beforeAll(async () => {
    // The project's root is its real path. Vite 7 resolves the page and the files it serves to their real paths, so a root
    // reached through a link (macOS's temporary folder, `/var`, is `/private/var`; a Windows short name such as `RUNNER~1`
    // is the same kind) puts the page outside the root: the build stops, and the dev server serves the page as written.
    // Any Vite 7 project does that, whatever it aliases.
    project = realpathSync.native(mkdtempSync(join(tmpdir(), 'orivon-dist-bundlers-')))
    const shim = join(project, 'node_modules', 'orivon-shim')
    mkdirSync(shim, { recursive: true })
    writeFileSync(join(shim, 'package.json'), readFileSync(join(ROOT, 'package.json')))
    await buildDist(join(shim, 'dist'))
    cpSync(join(FIXTURE, 'cjs-dep'), join(project, 'node_modules', 'cjs-dep'), { recursive: true })
    for (const file of ['page.js', 'page-dev.js', 'index.html', 'dev.html']) cpSync(join(FIXTURE, file), join(project, file))
    writeFileSync(join(project, 'package.json'), '{ "name": "fixture", "private": true }\n')
    aliases = (JSON.parse(readFileSync(join(shim, 'dist', 'aliases.json'), 'utf8')) as { modules: Record<string, string> }).modules
  }, 120_000)

  afterAll(() => {
    vi.unstubAllGlobals()
    rmSync(project, { recursive: true, force: true })
  })
}

/** Each alias as Vite takes one that matches the whole specifier and nothing below it. */
function viteAliases (): { find: RegExp, replacement: string }[] {
  return Object.entries(aliases).map(([find, replacement]) => ({ find: new RegExp(`^${find.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`), replacement }))
}

async function viteBuild (module: string, out: string, build: Record<string, unknown>): Promise<void> {
  const vite = await import(pathToFileURL(join(ROOT, 'node_modules', module, 'dist', 'node', 'index.js')).href) as { build: (config: object) => Promise<unknown> }
  // No module preload polyfill: it reads `document`, and the test runs the bundle in Node. A site keeps it.
  await vite.build({ root: project, configFile: false, logLevel: 'silent', resolve: { alias: viteAliases() }, build: { outDir: out, minify: false, modulePreload: { polyfill: false }, ...build } })
}

interface WebpackStats {
  hasErrors: () => boolean
  toString: (options: string) => string
  toJson: (options: { all: false, warnings: true }) => { warnings?: { message: string, moduleName?: string }[] }
}

interface Webpack {
  (config: object, done: (error: Error | null, stats: WebpackStats) => void): void
  NormalModuleReplacementPlugin: new (pattern: RegExp, replace: (resource: { request: string }) => void) => object
}

/** Builds `entry` with webpack 5 and only the aliases; rejects on an error, resolves with the stats (warnings included). */
export async function webpackBuild (entry: string, out: string): Promise<WebpackStats> {
  const webpack = (await import('webpack')).default as unknown as Webpack
  const config = {
    context: project,
    mode: 'production',
    entry,
    output: { path: out },
    optimization: { minimize: false },
    performance: false,
    devtool: false,
    // An exact alias for each bare name; webpack reads a `node:` name as a URL scheme before any alias.
    resolve: { alias: Object.fromEntries(Object.entries(aliases).filter(([name]) => !name.startsWith('node:')).map(([name, to]) => [`${name}$`, to])) },
    plugins: [new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => { resource.request = aliases[resource.request] ?? resource.request })]
  }
  return await new Promise<WebpackStats>((resolve, reject) => {
    webpack(config, (error, stats) => {
      if (error !== null) reject(error)
      else if (stats.hasErrors()) reject(new Error(stats.toString('errors-only')))
      else resolve(stats)
    })
  })
}

/** The bundlers, each with the config it needs and nothing more. */
const BUNDLERS = {
  esbuild: async (out) => {
    await esbuild({ entryPoints: [join(project, 'page.js')], outdir: out, bundle: true, format: 'esm', platform: 'browser', alias: aliases, absWorkingDir: project, logLevel: 'silent' })
  },
  'webpack 5': async (out) => { await webpackBuild(join(project, 'page.js'), out) },
  // Vite 7 leaves a require() in a page's own ES module as it is: the page's file joins those its CommonJS step reads.
  'vite 7': async (out) => { await viteBuild('vite', out, { commonjsOptions: { include: [/node_modules/, /page\.js$/], transformMixedEsModules: true } }) },
  'vite 8': async (out) => { await viteBuild('vite-8', out, {}) }
} satisfies Record<string, (out: string) => Promise<void>>

/** The text of every script a build wrote, and the one the page loads first. */
function scripts (out: string): { text: string, entry: string } {
  const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((file) => file.isFile() && /\.m?js$/.test(file.name)).map((file) => join(file.parentPath, file.name))
  const entry = files.find((file) => /[\\/](page|main|index-[\w-]+)\.js$/.test(file))
  if (entry === undefined) throw new Error(`no entry script among ${files.join(', ')}`)
  return { text: files.map((file) => readFileSync(file, 'utf8')).join('\n'), entry }
}

/** How many letters of base64 around a string say that it stands in a packed program, and not in code. */
const PACKED = 256

/** How often `part` stands in the code. The programs a bundle carries as base64 are left out: a short string stands in them by chance. */
function count (text: string, part: string): number {
  let found = 0
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) {
    const before = /[A-Za-z0-9+/]*$/.exec(text.slice(Math.max(0, at - PACKED), at))?.[0].length ?? 0
    const after = /^[A-Za-z0-9+/]*/.exec(text.slice(at + part.length, at + part.length + PACKED))?.[0].length ?? 0
    if (before + after < PACKED) found++
  }
  return found
}

/** Builds the page with `bundler` and holds its scripts to what the package promises. */
export function describeOnlyAliases (bundler: keyof typeof BUNDLERS): void {
  describe(`${bundler}, with only the aliases`, () => {
    let out: string
    let text: string
    let entry: string

    beforeAll(async () => {
      out = join(project, `out-${bundler.replace(/\W+/g, '-')}`)
      await BUNDLERS[bundler](out)
      ;({ text, entry } = scripts(out))
    }, 120_000)

    it('bundles the shim\'s own modules, with no empty stand-in and no builtin left for the browser to load', () => {
      for (const standIn of EMPTY_STAND_INS) expect(count(text, standIn), standIn).toBe(0)
      expect(unresolvedBuiltins(text)).toEqual([])
      expect(count(text, FS_CODE)).toBe(1)
    })

    it('holds one copy of a module two entries share, however the page reached them', () => {
      expect(count(text, SHARED)).toBe(1)
      expect(count(text, PATH_CODE)).toBe(1)
    })

    it('runs: an import, a require() and a package\'s require() each get Node\'s shape of the module', async () => {
      installFakeOrivon()
      vi.stubGlobal('page', undefined)
      await import(pathToFileURL(entry).href)
      const page = (globalThis as unknown as { page: { join: (...parts: string[]) => string, createServer: unknown, readFile: unknown, dep: { joined: string, Emitter: { EventEmitter?: unknown } }, initialize: () => unknown } }).page
      expect(page.join('a', 'b')).toBe('a/b')
      expect(typeof page.createServer).toBe('function')
      expect(typeof page.readFile).toBe('function')
      expect(page.dep.joined).toBe('a/b')
      expect(typeof page.dep.Emitter).toBe('function')
      expect(page.dep.Emitter.EventEmitter).toBe(page.dep.Emitter)
      expect(page.initialize()).toBeUndefined()
    })
  })
}

/** Serves the page from the dev server of the Vite installed as `module`, and holds every module it serves to the same. */
export function describeDevServer (name: string, module: string): void {
  describe(`${name}, serving the page in development`, () => {
    it('pre-bundles the aliased modules with no more config, once each', async () => {
      rmSync(join(project, 'node_modules', '.vite'), { recursive: true, force: true })
      const vite = await import(pathToFileURL(join(ROOT, 'node_modules', module, 'dist', 'node', 'index.js')).href) as { createServer: (config: object) => Promise<{ listen: () => Promise<unknown>, close: () => Promise<void>, httpServer: { address: () => { port: number } } }> }
      const server = await vite.createServer({
        root: project,
        configFile: false,
        logLevel: 'silent',
        resolve: { alias: viteAliases() },
        server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, ws: false },
        optimizeDeps: { entries: ['dev.html'] }
      })
      await server.listen()
      try {
        const base = `http://127.0.0.1:${String(server.httpServer.address().port)}/`
        const served = new Map<string, string>()
        const queue = ['page-dev.js']
        while (queue.length > 0) {
          const url = new URL(queue.shift()!, base)
          // An import the server left as written (`node:fs`) is no address of its own: say so, rather than fail in fetch().
          expect(url.origin, `${url.href} is no address of the dev server: it is an import the page's code kept as written`).toBe(new URL(base).origin)
          if (served.has(url.pathname)) continue
          const response = await fetch(url)
          expect(response.status, url.pathname).toBe(200)
          const code = await response.text()
          served.set(url.pathname, code)
          // Each static import of the module: at the start of a line, its braces over as many lines as they take.
          for (const [, next] of code.matchAll(/^(?:import|export)\s*(?:[\w$*\s{},]*?\sfrom\s*)?["']([^"']+)["']/gm)) queue.push(new URL(next!, url).href)
        }
        const deps = [...served.keys()].filter((path) => path.startsWith('/node_modules/.vite/deps/'))
        expect(deps.length).toBeGreaterThan(0)
        const all = [...served.values()].join('\n')
        for (const standIn of EMPTY_STAND_INS) expect(count(all, standIn), standIn).toBe(0)
        expect(count(all, SHARED)).toBe(1)
        expect(count(all, FS_CODE)).toBe(1)
        expect(count(all, PATH_CODE)).toBe(1)
      } finally {
        await server.close()
      }
    }, 120_000)
  })
}
