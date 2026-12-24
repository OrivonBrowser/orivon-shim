// `@orivon/shim/vite` and `@orivon/shim/webpack`: a site built with the aliases of dist/aliases.json and the one line
// either asks for reads the same stores, in the same order of microtasks, as Node does for the program of
// fixtures/bundlers/context/scenarios.js. The dev server's modules are served, saved and run as they are served.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildDist } from '../build-dist.js'
import { packagedPrograms } from '../../src/shim/bundler/esbuild-plugin.js'

// test:changed reads src/shim/async-context/ src/shim/bundler/

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/bundlers/context/', import.meta.url))
const VITE_PLUGIN = pathToFileURL(join(ROOT, 'src/shim/bundler/vite.js')).href
const WEBPACK_LOADER = join(ROOT, 'src/shim/bundler/webpack.js')

let project: string
let aliases: Record<string, string>
let node: unknown

/** What a `node` of its own answers for `script`, which leaves its answer in `globalThis.contextLog`. */
function answered (script: string): unknown {
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(script).href)}); process.stdout.write(JSON.stringify(await globalThis.contextLog))`], { encoding: 'utf8', timeout: 60_000 }))
}

beforeAll(async () => {
  project = realpathSync.native(mkdtempSync(join(tmpdir(), 'orivon-dist-context-')))
  const shim = join(project, 'node_modules', '@orivon', 'shim')
  mkdirSync(shim, { recursive: true })
  writeFileSync(join(shim, 'package.json'), readFileSync(join(ROOT, 'package.json')))
  await buildDist(join(shim, 'dist'))
  cpSync(FIXTURE, project, { recursive: true })
  cpSync(join(FIXTURE, 'dep'), join(project, 'node_modules', 'ctx-dep'), { recursive: true })
  writeFileSync(join(project, 'package.json'), '{ "name": "fixture", "private": true, "type": "module" }\n')
  aliases = (JSON.parse(readFileSync(join(shim, 'dist', 'aliases.json'), 'utf8')) as { modules: Record<string, string> }).modules
  // Node's own side: the same program on its own AsyncLocalStorage.
  node = answered(join(project, 'page.js'))
  expect((node as { package: string }).package).toBe('P')
}, 120_000)

afterAll(() => { rmSync(project, { recursive: true, force: true }) })

const exact = (name: string): RegExp => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`)
const viteAliases = (): { find: RegExp, replacement: string }[] => Object.entries(aliases).map(([find, replacement]) => ({ find: exact(find), replacement }))

type Vite = { build: (config: object) => Promise<unknown>, createServer: (config: object) => Promise<{ listen: () => Promise<unknown>, close: () => Promise<void>, httpServer: { address: () => { port: number } } }> }
const vite = async (module: string): Promise<Vite> => await import(pathToFileURL(join(ROOT, 'node_modules', module, 'dist', 'node', 'index.js')).href) as Vite
const plugin = async (): Promise<unknown> => (await import(VITE_PLUGIN) as { orivonShim: () => unknown }).orivonShim()

/** Builds `entry` with Vite, and answers the output folder. */
async function viteOutput (module: string, entry: string): Promise<string> {
  const out = join(project, `out-${module}-${entry}`)
  await (await vite(module)).build({
    root: project,
    configFile: false,
    logLevel: 'silent',
    plugins: [await plugin()],
    resolve: { alias: viteAliases() },
    build: { outDir: out, minify: false, modulePreload: { polyfill: false }, rollupOptions: { input: join(project, entry), output: { entryFileNames: 'page.js' } } }
  })
  return out
}

async function viteBuilt (module: string): Promise<unknown> {
  const out = await viteOutput(module, 'page.js')
  writeFileSync(join(out, 'package.json'), '{ "type": "module" }\n')
  return answered(join(out, 'page.js'))
}

async function webpackOutput (entry: string): Promise<string> {
  const webpack = (await import('webpack')).default as unknown as ((config: object, done: (error: Error | null, stats: { hasErrors: () => boolean, toString: (options: string) => string, toJson: (options: object) => { warnings?: unknown[] } }) => void) => void) & { NormalModuleReplacementPlugin: new (pattern: RegExp, replace: (resource: { request: string }) => void) => object }
  const out = join(project, `out-webpack-${entry}`)
  await new Promise<void>((resolve, reject) => {
    webpack({
      context: project,
      mode: 'production',
      entry: join(project, entry),
      output: { path: out, filename: 'page.cjs' },
      optimization: { minimize: false },
      performance: false,
      devtool: false,
      module: { rules: [{ test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: WEBPACK_LOADER }] },
      resolve: { alias: Object.fromEntries(Object.entries(aliases).filter(([name]) => !name.startsWith('node:')).map(([name, to]) => [`${name}$`, to])) },
      plugins: [new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => { resource.request = aliases[resource.request] ?? resource.request })]
    }, (error, stats) => {
      if (error !== null) reject(error)
      else if (stats.hasErrors()) reject(new Error(stats.toString('errors-only')))
      else if ((stats.toJson({ all: false, warnings: true }).warnings ?? []).length > 0) reject(new Error(stats.toString('errors-warnings')))
      else resolve()
    })
  })
  return out
}

async function webpackBuilt (): Promise<unknown> {
  const out = await webpackOutput('page.js')
  return JSON.parse(execFileSync(process.execPath, ['-e', `require(${JSON.stringify(join(out, 'page.cjs'))}); globalThis.contextLog.then((log) => process.stdout.write(JSON.stringify(log)))`], { encoding: 'utf8', timeout: 60_000 }))
}

/** Every module the dev server serves for page.js, saved with its imports pointing at the saved files, and run. */
async function viteServed (module: string): Promise<unknown> {
  rmSync(join(project, 'node_modules', '.vite'), { recursive: true, force: true })
  const server = await (await vite(module)).createServer({
    root: project,
    configFile: false,
    logLevel: 'silent',
    plugins: [await plugin()],
    resolve: { alias: viteAliases() },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, ws: false, fs: { strict: false } },
    optimizeDeps: { entries: ['page.js'] }
  })
  await server.listen()
  const out = join(project, `served-${module}`)
  mkdirSync(out, { recursive: true })
  try {
    const base = `http://127.0.0.1:${String(server.httpServer.address().port)}`
    const names = new Map<string, string>([['/page.js', 'page.js']])
    const queue = ['/page.js']
    while (queue.length > 0) {
      const path = queue.shift()!
      const response = await fetch(base + path)
      expect(response.status, path).toBe(200)
      const code = (await response.text()).replace(/(\bfrom\s*|\bimport\s*)(["'])([./][^"'\n]*)\2/g, (_all, before: string, quote: string, specifier: string) => {
        const next = new URL(specifier, base + path)
        const address = next.pathname + next.search
        if (!names.has(address)) { names.set(address, `m${names.size}.js`); queue.push(address) }
        return `${before}${quote}./${names.get(address)!}${quote}`
      })
      writeFileSync(join(out, names.get(path)!), code)
    }
  } finally {
    await server.close()
  }
  expect(readdirSync(out).length).toBeGreaterThan(2)
  writeFileSync(join(out, 'package.json'), '{ "type": "module" }\n')
  return answered(join(out, 'page.js'))
}

describe('a site\'s own bundler, with the aliases and the one line that carries context', () => {
  it('reads Node\'s stores, built by webpack', async () => { expect(await webpackBuilt()).toEqual(node) }, 120_000)
  it.each(['vite', 'vite-8'])('reads Node\'s stores, built by %s', async (module) => { expect(await viteBuilt(module)).toEqual(node) }, 120_000)
  it.each(['vite', 'vite-8'])('reads Node\'s stores, served by %s in development', async (module) => { expect(await viteServed(module)).toEqual(node) }, 120_000)
})

describe('the programs a site carries for a WASIX one that asks for a shell', () => {
  const carried = (): Record<string, string> => Object.fromEntries(packagedPrograms().map(({ name, path }) => [name, readFileSync(path).toString('base64')]))
  /** The files under `orivon-programs/` in `out`. */
  const laid = (out: string): Record<string, string> => {
    const folder = join(out, 'orivon-programs')
    return existsSync(folder) ? Object.fromEntries(readdirSync(folder).map((name) => [`orivon-programs/${name}`, readFileSync(join(folder, name)).toString('base64')])) : {}
  }

  beforeAll(() => { writeFileSync(join(project, 'starts.js'), "import { spawn } from 'node:child_process'\nglobalThis.start = spawn\n") })

  it.each([
    ['webpack', webpackOutput],
    ['vite', async (entry: string) => await viteOutput('vite', entry)],
    ['vite-8', async (entry: string) => await viteOutput('vite-8', entry)]
  ] as const)('are laid beside a build of %s that can start one, and beside no other', async (_name, build) => {
    expect(Object.keys(carried()).length).toBeGreaterThan(3)
    expect(laid(await build('starts.js'))).toEqual(carried())
    expect(laid(await build('page.js'))).toEqual({})
  }, 120_000)
})
