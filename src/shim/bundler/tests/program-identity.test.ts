// A bundled program knows its own name (program-identity.ts): each case runs the same source files in Node, as files,
// and in bundles built through the plugin, plain and minified, and expects what Node says with the app's folder where
// Node's temporary one is.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { maskSource } from '../source-mask.js'
import { runBundles } from './run-bundles.js'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-identity-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

function write (name: string, files: Record<string, string>): string {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

/** What Node leaves at `globalThis.out` for `entry`, with the app's folder written as the virtual root. */
function inNode (root: string, entry: string): unknown {
  const report = "data:text/javascript,process.on('exit', () => process.stdout.write(JSON.stringify(globalThis.out)))"
  const ran = spawnSync(process.execPath, ['--import', report, join(root, entry)], { encoding: 'utf8' })
  expect(ran.stderr).toBe('')
  return JSON.parse(ran.stdout.replaceAll(pathToFileURL(root).href, 'file:///orivon/app').replaceAll(root, '/orivon/app'))
}

async function bundled (root: string, entry: string, more: BuildOptions): Promise<unknown> {
  const format = (more.format ?? 'esm') as 'esm' | 'iife'
  const built = await esbuild.build({
    entryPoints: [entry], absWorkingDir: root, bundle: true, format, platform: 'browser', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], ...more
  })
  const ran = runBundles(dir, [{ text: built.outputFiles![0]!.text, format }], 'none')
  expect(ran.stderr).toBe('')
  return ran.out
}

const BUILDS: ReadonlyArray<readonly [string, BuildOptions]> = [
  ['plain ES module', {}], ['minified ES module', { minify: true }], ['classic script', { format: 'iife' }], ['minified classic script', { format: 'iife', minify: true }]
]

const ESM = {
  'main.mjs': `
import { fileURLToPath, pathToFileURL, fileURLToPath as toPath } from 'node:url'
import { createRequire } from 'node:module'
import { dirname, basename } from 'node:path'
import * as lib from './lib/util.mjs'
const require = createRequire(import.meta.url)
const r = createRequire(import.meta.url)
const { filename: named } = import.meta
globalThis.out = {
  filename: import.meta.filename,
  dirname: import.meta.dirname,
  fromUrl: fileURLToPath(import.meta.url),
  aliased: toPath(import.meta.url),
  folder: fileURLToPath(new URL('.', import.meta.url)),
  named,
  argv1: process.argv[1],
  base: basename(process.argv[1]),
  isRun: import.meta.url === pathToFileURL(process.argv[1]).href,
  isRunReversed: pathToFileURL(process.argv[1]).href !== import.meta.url,
  isRunByPath: process.argv[1] === fileURLToPath(import.meta.url),
  main: import.meta.main,
  data: require('./data.json'),
  other: r('./lib/c.cjs'),
  inline: createRequire(import.meta.url)('./lib/c.cjs'),
  lib: lib.out,
  text: 'import.meta.filename and require.main' // import.meta.dirname
}
`,
  'lib/util.mjs': `
import { fileURLToPath, pathToFileURL } from 'node:url'
export const out = {
  filename: import.meta.filename,
  dirname: import.meta.dirname,
  isRun: import.meta.url === pathToFileURL(process.argv[1]).href,
  main: import.meta.main,
  fromUrl: fileURLToPath(import.meta.url)
}
`,
  'lib/c.cjs': 'module.exports = { c: require.main === module }\n',
  'data.json': '{ "name": "app" }\n'
}

const CJS = {
  'main.js': `
const lib = require('./lib/b.js')
let ran = false
if (require.main === module) ran = true
globalThis.out = {
  ran,
  not: require.main !== module,
  reversed: module == require.main,
  argv1: process.argv[1],
  mainFile: require.main.filename,
  lib
}
`,
  'lib/b.js': 'module.exports = { isMain: require.main === module, mainFile: require.main.filename }\n'
}

describe.each(BUILDS)('%s', (name, options) => {
  it('gives an ES module program its name, as Node does', async () => {
    const root = write(`esm ${name}`, ESM)
    expect(await bundled(root, 'main.mjs', options)).toEqual(inNode(root, 'main.mjs'))
  })

  it('gives a CommonJS program its name, as Node does', async () => {
    const root = write(`cjs ${name}`, CJS)
    expect(await bundled(root, 'main.js', options)).toEqual(inNode(root, 'main.js'))
  })
})

describe('the program identity step', () => {
  async function text (files: Record<string, string>, more: BuildOptions = {}): Promise<string> {
    const root = write(`text ${String(Math.random())}`, files)
    const built = await esbuild.build({ entryPoints: [Object.keys(files)[0]!], absWorkingDir: root, bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()], ...more })
    return built.outputFiles![0]!.text
  }

  it('leaves new URL(asset, import.meta.url) naming the served asset', async () => {
    const out = await text({ 'main.js': "import { fileURLToPath } from 'url'\nexport const a = new URL('./a.wasm', import.meta.url)\nexport const b = fileURLToPath(new URL('./b.txt', import.meta.url))\nexport const w = () => new Worker(new URL('./w.js', import.meta.url))\n" })
    expect(out).toContain('new URL("./a.wasm", import.meta.url)')
    expect(out).toContain('new URL("./b.txt", import.meta.url)')
    expect(out).toContain('new URL("./w.js", import.meta.url)')
  })

  it.each([['plain', false], ['minified', true]])('answers import.meta in a %s classic script, on a page, in a Worker and in a forked child', async (_name, minify) => {
    const root = write(`meta ${String(minify)}`, {
      'main.mjs': "const u = import.meta.url\nconst meta = import.meta\nconst { url } = import.meta\nglobalThis.out = [u, meta.url, url, new URL('./a.wasm', import.meta.url).href, import.meta.resolve('./b'), import.meta.resolve('fs'), meta.filename, meta.dirname, meta.main, import.meta.env?.MODE ?? null]\n"
    })
    const built = await esbuild.build({ entryPoints: ['main.mjs'], absWorkingDir: root, bundle: true, minify, format: 'iife', platform: 'browser', write: false, logLevel: 'warning', plugins: [orivonShimPlugin()] })
    expect(built.warnings).toEqual([])
    const after = (boot: string): unknown => runBundles(dir, [{ text: boot, format: 'iife' }, { text: built.outputFiles[0]!.text, format: 'iife' }], 'none').out
    const said = (script: string, beside: string): unknown[] => [script, script, script, `${beside}a.wasm`, `${beside}b`, 'node:fs', '/orivon/app/main.mjs', '/orivon/app', true, null]
    expect(after("globalThis.document = { currentScript: { src: 'https://app.test/js/main.js' } }")).toEqual(said('https://app.test/js/main.js', 'https://app.test/js/'))
    expect(after("globalThis.location = { href: 'https://app.test/w/main.js', origin: 'https://app.test' }; process.argv = ['node']")).toEqual(said('https://app.test/w/main.js', 'https://app.test/w/'))
    expect(after("globalThis.location = { href: 'https://app.test/runtime.js', origin: 'https://app.test' }; process.argv = ['node', '/dist/child.js']")).toEqual(said('https://app.test/dist/child.js', 'https://app.test/dist/'))
  })

  it('leaves an import.meta member the build defines to the build', async () => {
    const out = await text({ 'main.js': 'export const a = [import.meta.env.MODE, import.meta.url]\n' }, { format: 'iife', define: { 'import.meta.env.MODE': '"production"' } })
    expect(out).toContain('"production"')
  })

  it('leaves a request it cannot bundle, or does not know, to run time', async () => {
    const out = await text({ 'main.js': "import { createRequire } from 'module'\nconst r = createRequire(import.meta.url)\nexport const load = (name) => [r(name), r('not-installed')]\n" })
    expect(out).toContain('r("not-installed")')
  })

  it('adds the console module for console.Console, which Node has on the global console', async () => {
    const root = write('console', { 'main.js': "const out = []\nconst { Console } = console\nnew Console({ write: (line) => out.push(line), once () {}, removeListener () {}, listenerCount: () => 1 }).log('a %d', 1)\nnew console.Console({ write: (line) => out.push(line), once () {}, removeListener () {}, listenerCount: () => 1 }).log('b')\nglobalThis.out = out\n" })
    expect(await bundled(root, 'main.js', { format: 'iife' })).toEqual(['a 1\n', 'b\n'])
  })

  it('keeps the served path of a forked script out of process.argv[1], and remembers it', async () => {
    const root = write('forked', { 'worker.js': "globalThis.out = { argv: process.argv.slice(1), served: globalThis[Symbol.for('orivon.shim.served')].get('/orivon/app/worker.js') }\n" })
    const built = await esbuild.build({ entryPoints: ['worker.js'], absWorkingDir: root, bundle: true, format: 'iife', platform: 'browser', write: false, plugins: [orivonShimPlugin()] })
    const boot = "globalThis.location = { origin: 'https://app.test' }; process.argv = ['node', '/dist/worker.js', '--flag']"
    const ran = runBundles(dir, [{ text: boot, format: 'iife' }, { text: built.outputFiles[0]!.text, format: 'iife' }], 'none')
    expect(ran.out).toEqual({ argv: ['/orivon/app/worker.js', '--flag'], served: 'https://app.test/dist/worker.js' })
  })

  it('names each entry point of a build that has several', async () => {
    const root = write('two entries', { 'a.js': 'globalThis.out = [process.argv[1]]\n', 'b.js': 'globalThis.out = [process.argv[1], require.main === module]\n' })
    const built = await esbuild.build({ entryPoints: ['a.js', 'b.js'], absWorkingDir: root, outdir: 'dist', bundle: true, format: 'iife', platform: 'browser', write: false, plugins: [orivonShimPlugin()] })
    const run = (at: number): unknown => runBundles(dir, [{ text: built.outputFiles[at]!.text, format: 'iife' }], 'none').out
    expect(run(0)).toEqual(['/orivon/app/a.js'])
    expect(run(1)).toEqual(['/orivon/app/b.js', true])
  })

  it('names no program for an entry of the package\'s own, which runs before the app\'s', async () => {
    const built = await esbuild.build({ entryPoints: [fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    expect(built.outputFiles[0]!.text).not.toContain('orivon.shim.main')
  }, 60_000)

  it('adds no line to a file', async () => {
    const out = await text({ 'main.js': "'use strict'\nimport.meta.filename\nthrow new Error(import.meta.dirname)\n" }, { sourcemap: 'inline' })
    const map = JSON.parse(Buffer.from(out.split('base64,')[1]!, 'base64').toString()) as { sourcesContent: string[] }
    expect(map.sourcesContent.find((source) => source.includes('throw'))!.split('\n')).toHaveLength(4)
  })
})

describe('maskSource', () => {
  it.each([
    ["a = 'import.meta.url' // import.meta", "a = '               '"],
    ['`x ${import.meta.url + `y`} z`', '`  ${import.meta.url + ` `}  `'],
    ["x = /['\"]/g; y", "x = /    /g; y"],
    ['<p>Don\'t</p> ; b', '<p>Don\'t</p> ; b']
  ])('keeps the code of %s', (source, expected) => {
    const mask = maskSource(source)
    expect(mask).toHaveLength(source.length)
    expect(mask.trimEnd()).toBe(expected.trimEnd())
  })
})
