// What a CommonJS file does with `require` beside calling it (require-members.ts): each program runs in Node, as files,
// and in bundles built through the plugin, and the bundle answers what Node answers with the app's folder where Node's
// temporary one is.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'
import { inAppPaths, runBundles } from './run-bundles.js'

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
  return inAppPaths(ran.stdout, root)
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
  'a package the build replaces': {
    'main.js': `
const found = require.resolve('made-up-one')
const out = [found, require.resolve('made-up-two'), typeof require('made-up-one'), require(found) === require('made-up-one')]
const { createRequire } = require('module')
const own = createRequire(__filename)
out.push(require('path').dirname(found), own.resolve('made-up-one'), own(found) === require('made-up-one'))
globalThis.out = out
`,
    'stand/one.js': 'export default class One {}\n',
    'stand/two.js': 'export default class Two {}\n',
    'node_modules/made-up-one/lib/one.js': 'module.exports = class One {}\n',
    'node_modules/made-up-one/package.json': '{"name":"made-up-one","main":"lib/one.js"}',
    'node_modules/made-up-two/index.js': 'module.exports = class Two {}\n',
    'node_modules/made-up-two/package.json': '{"name":"made-up-two","exports":{".":"./index.js"}}'
  },
  'a file that runs apart': {
    'main.js': `
const find = (name, resolve = require.resolve) => resolve(name)
require('./asks')
globalThis.out = [require.resolve('./program'), find('./program.js'), find('./config'), require(require.resolve('./config')).n]
`,
    // Asks for the program and starts nothing.
    'asks.js': "require.resolve('./program.js')\n",
    // A bundle that held it would not build.
    'program.js': "require('no-such-package')\n",
    'config.js': 'module.exports = { n: 1 }\n'
  },
  'a require.resolve handed on as a value': {
    'main.js': `
const find = (name, resolve = require.resolve) => resolve(name)
const own = { at: require.resolve }
const out = [find('dep'), find('made-up-one'), own.at('scoped/part'), own.at('./config'), find('fs'), typeof own.at.paths]
for (const missing of ['nope', './nope']) try { find(missing) } catch (e) { out.push(e.code) }
try { own.at('absent') } catch (e) { out.push(e.code, e.requireStack.length) }
globalThis.out = out
`,
    'config.js': 'module.exports = { n: 1 }\n',
    'node_modules/dep/lib/main.js': 'module.exports = "dep"\n',
    'node_modules/dep/package.json': '{"name":"dep","main":"lib/main.js"}',
    'node_modules/scoped/package.json': '{"name":"scoped","exports":{"./part":"./src/part.js"}}',
    'node_modules/scoped/src/part.js': 'module.exports = 1\n',
    'stand/one.js': 'export default class One {}\n',
    'node_modules/made-up-one/index.js': 'module.exports = class One {}\n',
    'node_modules/made-up-one/package.json': '{"name":"made-up-one"}'
  },
  'modules a list names, required by a computed name': {
    'main.js': `
const { all, byName, tried } = require('./lib/list')
globalThis.out = [all(), byName('three'), byName('data'), byName('one') === require('./one.js'), tried]
`,
    'lib/list.js': `
const NAMES = ['../one.js', './two']
const FILES = { one: '../one.js', three: './three', data: '../data.json' }
const tried = []
for (const name of ['./absent.js', 'absent']) try { require(name) } catch (e) { tried.push(e.code) }
module.exports = { all: () => NAMES.map((name) => require(name).n), byName: (name) => require(FILES[name]), tried }
`,
    'one.js': 'exports.n = 1\n',
    'data.json': '{"n":4}\n',
    'lib/two/index.js': 'exports.n = 2\n',
    'lib/three.js': 'exports.n = 3\n'
  },
  'a package the build replaces that is not installed': {
    'stand/one.js': 'export default class One {}\n',
    'main.js': "try { require.resolve('made-up-one') } catch (e) { globalThis.out = [e.code, e.requireStack.length] }\n"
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

/** The plugin's options for the programs that have any, by the program's name. */
const OPTIONS: Readonly<Record<string, ShimPluginOptions>> = {
  'a package the build replaces': { replace: { 'made-up-one': 'stand/one.js', 'made-up-two': 'stand/two.js' } },
  'a file that runs apart': { apart: ['program.js'] },
  'a require.resolve handed on as a value': { replace: { 'made-up-one': 'stand/one.js' } },
  'a package the build replaces that is not installed': { replace: { 'made-up-one': 'stand/one.js' } }
}

describe.each(Object.entries(PROGRAMS))('%s, in a bundle as in Node', (name, files) => {
  it.each(BUILDS)('%s', async (_, more) => {
    // The `__dirname` of a bundle is the `dirname` option's, or a define.
    const root = write(name, files)
    const expected = inNode(root, 'main.js')
    const options = OPTIONS[name]
    const plugins = options === undefined ? {} : { plugins: [orivonShimPlugin(options)] }
    const got = await bundled(root, 'main.js', { define: { __dirname: '"/orivon/app"', __filename: '"/orivon/app/main.js"' }, ...plugins, ...more })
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

  it('carries no file a call beside a computed require names, such as the script of a child', async () => {
    const root = write('beside', { 'main.js': "const start = (file) => file\nstart('./child.js')\nglobalThis.out = (name) => require(name)\n", 'child.js': "globalThis.child = 'only a child runs this'\n" })
    expect(await build(root, 'main.js')).not.toContain('only a child runs this')
  }, 60_000)

  it('leaves a file with a require of its own alone', async () => {
    const root = write('own', { 'main.js': 'globalThis.out = (function (require) { return require("./" + "x") })((id) => id)\n' })
    expect(await bundled(root, 'main.js')).toBe('./x')
  }, 60_000)
})
