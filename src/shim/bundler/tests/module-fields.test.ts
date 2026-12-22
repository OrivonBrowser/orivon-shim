// What Node's module wrapper gives a CommonJS file and esbuild's does not (require-members.ts): `require` inside a
// direct `eval`, and the fields of `module`. Each program runs in Node, as files, and in bundles built through the
// plugin, and the bundle answers what Node answers with the app's folder where Node's temporary one is.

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
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-module-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

function write (name: string, files: Record<string, string>): string {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

/** What Node leaves at `globalThis.out`, with the app's folder written as the virtual root and nothing above it. */
function inNode (root: string, entry: string): unknown {
  // `--require`, not `--import`, which would load the main module by the ES loader and give it another `id`.
  const report = join(dir, 'report.cjs')
  writeFileSync(report, "process.on('exit', () => process.stdout.write(JSON.stringify(globalThis.out)))")
  const ran = spawnSync(process.execPath, ['--require', report, join(root, entry)], { encoding: 'utf8' })
  expect(ran.stderr).toBe('')
  return JSON.parse(ran.stdout.replaceAll(pathToFileURL(root).href, 'file:///orivon/app').replaceAll(root, '/orivon/app'))
}

const NO_FILES = 'globalThis.orivon = { fs: new Proxy({}, { get: () => () => { throw Object.assign(new Error("none"), { code: "ENOENT" }) } }) };'

async function bundled (root: string, entry: string, more: BuildOptions): Promise<unknown> {
  const format = (more.format ?? 'iife') as 'esm' | 'iife'
  const built = await esbuild.build({
    entryPoints: [entry], absWorkingDir: root, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
    banner: { js: NO_FILES }, plugins: [orivonShimPlugin()], ...more
  })
  const ran = runBundles(dir, [{ text: built.outputFiles![0]!.text, format }], 'none')
  expect(ran.stderr).toBe('')
  return ran.out
}

const BUILDS: ReadonlyArray<readonly [string, BuildOptions]> = [
  ['classic script', {}], ['minified classic script', { minify: true }], ['ES module', { format: 'esm' }]
]

const PROGRAMS: Readonly<Record<string, Record<string, string>>> = {
  'a request and the folder of the module inside a direct eval': {
    'main.js': `
const out = []
out.push(eval('require')('./other.js'))
out.push(typeof eval("require")('events'))
out.push(eval('__dirname') === __dirname, eval('__filename') === __filename)
globalThis.out = out
`,
    'other.js': 'module.exports = 7\n'
  },
  'require in a direct eval': {
    'main.js': `
const out = []
const found = eval("typeof require !== 'undefined' ? require : function () { throw new Error('none') }")
out.push(typeof found, typeof found('fs').readFileSync, typeof eval('require')('path').join)
out.push(eval('require.main === module'))
let n = 0
n = 1
eval("require('path')")
out.push(n)
globalThis.out = out.concat(require('./dep'))
`,
    'dep.js': "module.exports = [eval('require.main === module'), typeof eval('require')]\n"
  },
  'the fields of module': {
    'main.js': `
const lib = require('./lib/a')
const dep = require('dep')
globalThis.out = {
  id: module.id, filename: module.filename, path: module.path, loaded: module.loaded, parent: module.parent,
  paths: module.paths.filter((p) => p.startsWith('/orivon/app') || p.startsWith(__dirname)),
  iterable: [...module.paths].length > 0,
  main: require.main === module, mainFile: require.main.filename,
  children: module.children.map((c) => [c.filename, c.loaded]),
  viaModule: module.require('./lib/b'), viaName: module.require('path').basename('/x/y'), dynamic: module.require(['./lib', 'b'].join('/')),
  lib, dep
}
`,
    'lib/a.js': `
const { id, filename } = module
exports.id = id
exports.filename = filename
exports.path = module.path
exports.during = module.loaded
exports.paths = module.paths.filter((p) => p.startsWith(__dirname.slice(0, -4)))
exports.main = require.main === module
exports.children = () => module.children.length
`,
    'lib/b.js': "module.exports = 'b'\n",
    'node_modules/dep/index.js': 'module.exports = [module.id, module.paths[0]]\n'
  },
  'a cycle through a file that names module': {
    'main.js': "globalThis.out = require('./a').seen\n",
    'a.js': "exports.early = module.id.slice(-4)\nexports.seen = require('./b')\n",
    'b.js': "module.exports = require('./a').early\n"
  }
}

describe.each(Object.entries(PROGRAMS))('%s', (name, files) => {
  it.each(BUILDS)('answers as Node does, built as a %s', async (label, more) => {
    const root = write(`${name} ${label}`.replaceAll(' ', '-'), files)
    expect(await bundled(root, 'main.js', more)).toEqual(inNode(root, 'main.js'))
  })
})

it('leaves eval in an ES module without a require', async () => {
  const root = write('esm-eval', { 'main.mjs': "globalThis.out = eval('typeof require')\n" })
  expect(await bundled(root, 'main.mjs', {})).toEqual(inNode(root, 'main.mjs'))
})
