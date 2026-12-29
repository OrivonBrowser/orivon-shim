// `orivon-shim/vite` and `orivon-shim/webpack`, for a site that starts children: its program waits for the page's helper,
// the helper's files and each child's bundle are laid beside the pages, and a site that starts none has none of it. The
// site of fixtures/bundled-site, which support/build-sites.mjs builds with every bundler, is what runs in a browser.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildDist } from '../build-dist.js'

// test:changed reads src/shim/bundler/ src/shim/fs/

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const HELPERS = ['orivon-node.js', 'orivon-shim-sync-agent.js', 'orivon-shim-sync-run.js']
let project: string
let aliases: Record<string, string>

beforeAll(async () => {
  project = realpathSync.native(mkdtempSync(join(tmpdir(), 'orivon-dist-children-')))
  const shim = join(project, 'node_modules', 'orivon-shim')
  mkdirSync(shim, { recursive: true })
  writeFileSync(join(shim, 'package.json'), readFileSync(join(ROOT, 'package.json')))
  await buildDist(join(shim, 'dist'))
  aliases = (JSON.parse(readFileSync(join(shim, 'dist', 'aliases.json'), 'utf8')) as { modules: Record<string, string> }).modules
  const files = {
    'package.json': '{ "name": "fixture", "private": true, "type": "module" }',
    'index.html': '<!doctype html><html><head><script type="module" src="/starts.js"></script></head><body></body></html>',
    'plain.html': '<!doctype html><html><head><script type="module" src="/plain.js"></script></head><body></body></html>',
    // The call that needs the helper is in a file of its own, as it is in a package.
    'starts.js': "import { join } from 'node:path'\nimport { fork } from 'node:child_process'\nimport { ask } from './ask.js'\nimport './style.css'\nglobalThis.started = [ask(), () => fork(join(import.meta.dirname, 'child.js')), __filename]\n",
    'ask.js': "import { execFileSync } from 'node:child_process'\nexport const ask = () => execFileSync('/orivon/app/a.wasm')\n",
    'style.css': 'body { color: red }\n',
    'child.js': "process.send(process.env.GIVEN)\n",
    'plain.js': "import path from 'node:path'\n// spawnSync is named in this comment alone\nglobalThis.plain = path.join('a', 'b')\n"
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text)
}, 240_000)

afterAll(() => { rmSync(project, { recursive: true, force: true }) })

async function vite (module: string, page: string): Promise<string> {
  const { build } = await import(pathToFileURL(join(ROOT, 'node_modules', module, 'dist', 'node', 'index.js')).href) as { build: (config: object) => Promise<unknown> }
  const { orivonShim } = await import(pathToFileURL(join(ROOT, 'src/shim/bundler/vite.js')).href) as { orivonShim: () => unknown }
  const out = join(project, `out-${module}-${page}`)
  // The plugin alone: it brings the aliases.
  await build({ root: project, configFile: false, logLevel: 'silent', plugins: [orivonShim()], build: { outDir: out, minify: false, rollupOptions: { input: join(project, `${page}.html`) } } })
  return out
}

async function webpacked (_module: string, page: string): Promise<string> {
  const webpack = (await import('webpack')).default as unknown as ((config: object, done: (error: Error | null, stats: { hasErrors: () => boolean, toString: (options: string) => string }) => void) => void) & { NormalModuleReplacementPlugin: new (pattern: RegExp, replace: (resource: { request: string }) => void) => object }
  const out = join(project, `out-webpack-${page}`)
  await new Promise<void>((resolve, reject) => {
    webpack({
      context: project,
      mode: 'production',
      entry: join(project, page === 'index' ? 'starts.js' : 'plain.js'),
      output: { path: out },
      optimization: { minimize: false },
      performance: false,
      module: { rules: [{ test: /\.css$/, type: 'asset/source' }, { test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: join(ROOT, 'src/shim/bundler/webpack.js') }] },
      resolve: { alias: Object.fromEntries(Object.entries(aliases).filter(([name]) => !name.startsWith('node:')).map(([name, to]) => [`${name}$`, to])) },
      plugins: [new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => { resource.request = aliases[resource.request] ?? resource.request })]
    }, (error, stats) => {
      if (error !== null) reject(error)
      else if (stats.hasErrors()) reject(new Error(stats.toString('errors-only')))
      else resolve()
    })
  })
  return out
}

/** The text of the site's own scripts: all but the files the package lays. */
function text (out: string): string {
  return readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && /\.m?js$/.test(file.name) && !HELPERS.includes(file.name))
    .map((file) => readFileSync(join(file.parentPath, file.name), 'utf8')).join('\n')
}

describe.each([['vite', vite], ['vite-8', vite], ['webpack', webpacked]] as const)('a site built by %s', (module, build) => {
  it('that starts children waits for the helper, serves its files, and has a bundle for each child', async () => {
    const out = await build(module, 'index')
    for (const name of HELPERS) expect(existsSync(join(out, name)), name).toBe(true)
    expect(existsSync(join(out, 'orivon-child', 'child.mjs'))).toBe(true)
    const code = text(out)
    expect(code).toContain('orivon.shim.sync-script')
    expect(code).toMatch(/holdModule\(|hold\(/)
    // The path the program makes is the one the child's bundle is registered under, and the file knows its own name.
    expect(code).toContain('"/orivon/app/child.js"')
    expect(code).toContain('"/orivon/app/starts.js"')
    expect(code).not.toContain('import.meta.dirname')
    // A child reads the environment it was started with, which Vite would write `{}` for.
    expect(readFileSync(join(out, 'orivon-child', 'child.mjs'), 'utf8')).toMatch(/process\.env\.GIVEN|"process"\)\?\.env/)
    // The styles of a program that is loaded late are asked for as the page loads.
    if (module !== 'webpack') expect(readFileSync(join(out, 'index.html'), 'utf8')).toMatch(/<link rel="stylesheet"[^>]*\.css"/)
  }, 240_000)

  it('that starts none has neither the wait nor a file for it', async () => {
    const out = await build(module, 'plain')
    for (const name of [...HELPERS, 'orivon-child', 'orivon-programs']) expect(existsSync(join(out, name)), name).toBe(false)
    expect(text(out)).not.toContain('orivon.shim.sync-script')
  }, 240_000)
})
