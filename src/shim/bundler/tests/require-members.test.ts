// What a CommonJS file does with `require` beside calling it (require-members.ts): each program runs in Node, as files,
// and in bundles built through the plugin, and the bundle answers what Node answers with the app's folder where Node's
// temporary one is.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { runBundles } from './run-bundles.js'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-require-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

function write (name: string, files: Record<string, string>): string {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

function inNode (root: string, entry: string): unknown {
  const report = "data:text/javascript,process.on('exit', () => process.stdout.write(JSON.stringify(globalThis.out)))"
  const ran = spawnSync(process.execPath, ['--import', report, join(root, entry)], { encoding: 'utf8' })
  expect(ran.stderr).toBe('')
  // Each string is read before its folder is replaced: JSON writes a Windows path's backslashes doubled.
  const url = pathToFileURL(root).href
  return JSON.parse(ran.stdout, (_key, value: unknown) => {
    if (typeof value !== 'string') return value
    const named = value.replaceAll(url, 'file:///orivon/app')
    return named.includes(root) ? named.replaceAll(root, '/orivon/app').replaceAll('\\', '/') : named
  })
}

/** A site's files where nothing was written: what a `require` of the bundle's run time reads. */
const NO_FILES = 'globalThis.orivon = { fs: new Proxy({}, { get: () => () => { throw Object.assign(new Error("none"), { code: "ENOENT" }) } }) };'

async function build (root: string, entry: string, more: BuildOptions = {}): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [entry], absWorkingDir: root, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
    banner: { js: NO_FILES }, plugins: [orivonShimPlugin()], ...more
  })
  return built.outputFiles![0]!.text
}

async function bundled (root: string, entry: string, more: BuildOptions = {}): Promise<unknown> {
  const format = (more.format ?? 'iife') as 'esm' | 'iife'
  const ran = runBundles(dir, [{ text: await build(root, entry, more), format }], 'none')
  expect(ran.stderr).toBe('')
  return ran.out
}

const BUILDS: ReadonlyArray<readonly [string, BuildOptions]> = [
  ['classic script', {}], ['minified classic script', { minify: true }], ['ES module', { format: 'esm' }]
]

const PROGRAMS: Readonly<Record<string, Record<string, string>>> = {
  createRequire: {
    'main.js': `
const { createRequire } = require('module')
const own = createRequire(__filename)
const found = require.resolve('dep')
globalThis.out = [own(found), own.resolve(found)]
`,
    'node_modules/dep/index.js': 'module.exports = "dep"\n',
    'node_modules/dep/package.json': '{"name":"dep","main":"index.js"}'
  },
  resolve: {
    'main.js': `
const out = []
const r = require.resolve('./config')
out.push(r, require(r).n, require(require.resolve('./config.js')).n, require.resolve('fs'), require.resolve('dep'), require(require.resolve('dep')))
out.push(require.resolve('./data.txt'), typeof require.resolve.paths('dep'), require.resolve.paths('fs'), require.resolve.paths('./x').length)
try { require.resolve('nope') } catch (e) { out.push(e.code, e.message.split('\\n')[0], e.requireStack.length, e.requireStack[0]) }
try { require.resolve('./nope') } catch (e) { out.push(e.code) }
const name = 'con' + 'fig'
const path = require('path')
out.push(require(path.join(__dirname, name)).n)
globalThis.out = out
`,
    'config.js': 'module.exports = { n: 1 }\n',
    'data.txt': 'text\n',
    'node_modules/dep/index.js': 'module.exports = "dep"\n',
    'node_modules/dep/package.json': '{"name":"dep"}'
  },
  cache: {
    'main.js': `
const out = []
const r = require.resolve('./config')
const a = require('./config'); a.n = 2
out.push(require(r).n, require('./config') === a, require.cache[r].exports === a, require.cache[r].id === r, require.cache[r].filename === r)
out.push(require.cache[r].loaded, module.children.includes(require.cache[r]), require.cache[r].parent === module, require.main === module)
delete require.cache[r]
out.push(require('./config').n, require('./config') !== a)
// Node's --import loads the entry with its path as id, not '.', so either is its answer.
out.push(require.cache[__filename] === module, module.id === '.' || module.id === __filename, module.filename === __filename, module.loaded, typeof module.paths[0])
out.push(typeof require.extensions['.js'], Object.keys(require.extensions).slice(0, 3))
const reload = (name) => { delete require.cache[require.resolve(name)]; return require(name) }
out.push(require('./counter').runs, reload('./counter').runs, require('./cycle').seen)
globalThis.out = out
`,
    'config.js': 'module.exports = { n: 1 }\n',
    'counter.js': 'globalThis.runs = (globalThis.runs || 0) + 1\nexports.runs = globalThis.runs\n',
    'cycle.js': "exports.first = 1\nexports.seen = require('./other').saw\n",
    'other.js': "const cycle = require('./cycle')\nexports.saw = cycle.first\n"
  }
}

describe.each(Object.entries(PROGRAMS))('%s, in a bundle as in Node', (name, files) => {
  it.each(BUILDS)('%s', async (_, more) => {
    // The `__dirname` of a bundle is the `dirname` option's, or a define.
    const root = write(name, files)
    const expected = inNode(root, 'main.js')
    const got = await bundled(root, 'main.js', { define: { __dirname: '"/orivon/app"', __filename: '"/orivon/app/main.js"' }, ...more })
    expect(got).toEqual(expected)
  }, 60_000)
})

describe('import.meta.resolve', () => {
  it.each(BUILDS)('answers a builtin and a package as Node does: %s', async (_, more) => {
    const root = write('meta', {
      'main.mjs': "globalThis.out = [import.meta.resolve('fs'), import.meta.resolve('node:path'), import.meta.resolve('dep')]\n",
      'node_modules/dep/index.js': 'export default 1\n',
      'node_modules/dep/package.json': '{"name":"dep","type":"module","main":"index.js"}'
    })
    expect(await bundled(root, 'main.mjs', more)).toEqual(inNode(root, 'main.mjs'))
  }, 60_000)
})

describe('a createRequire of an ES module', () => {
  it.each(BUILDS)('resolves a package by name and requires the answer: %s', async (_, more) => {
    const root = write('esm-created', {
      'main.mjs': "import { createRequire } from 'node:module'\nconst own = createRequire(import.meta.url)\nglobalThis.out = [own.resolve('dep/package.json'), own(own.resolve('dep/package.json')).name, own(own.resolve('dep', {\n  paths: [own.resolve('dep/package.json')]\n}))]\n",
      'node_modules/dep/package.json': '{"name":"dep","main":"index.js"}',
      'node_modules/dep/index.js': 'module.exports = 1\n'
    })
    expect(await bundled(root, 'main.mjs', more)).toEqual(inNode(root, 'main.mjs'))
  }, 60_000)
})

describe('a bundle that uses none of it', () => {
  it('holds none of the run-time require', async () => {
    const root = write('none', { 'main.js': "const c = require('./c')\nglobalThis.out = [c.n, require.main === module]\n", 'c.js': 'module.exports = { n: 1 }\n' })
    const text = await build(root, 'main.js')
    expect(text).not.toContain('bundleRequire')
    expect(text).not.toContain('__orivonRequireOf')
  }, 60_000)

  it('leaves a file with a require of its own alone', async () => {
    const root = write('own', { 'main.js': 'globalThis.out = (function (require) { return require("./" + "x") })((id) => id)\n' })
    expect(await bundled(root, 'main.js')).toBe('./x')
  }, 60_000)
})
