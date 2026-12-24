// A bundle holds no folder of the computer that built it beyond a file's own project: not in the places a program reads
// (`__filename`, `import.meta`, `process.argv[1]`, a child's address), and not in the names esbuild writes beside its
// modules. Each build here runs from a folder that shares only the temporary folder with the sources, which lie below
// a folder named as a person's home is.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'
import { placeName } from '../places.js'
import { REPOSITORY_ROOT } from './installed-layout.js'
import { runBundles } from './run-bundles.js'

/** The folders above the project and the build, none of which a bundle may name. */
const ABOVE = ['qzhome', 'qzuser-marlow', 'qzcode', 'qzbuild']

let dir = ''
let project = ''
let working = ''

function write (root: string, files: Record<string, string>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'qzscratch-')))
  project = join(dir, 'qzhome/qzuser-marlow/qzcode/app')
  working = join(dir, 'qzbuild')
  mkdirSync(working, { recursive: true })
  write(project, {
    'package.json': '{"name":"app"}',
    'main.js': [
      "const side = require('./lib/side.js')",
      "const dep = require('dep')",
      "const esm = require('esm')",
      "const path = require('path')",
      "const { fork } = require('child_process')",
      "if (globalThis.never) fork('./child.js')",
      'globalThis.out = { main: require.main === module, argv: process.argv[1], filename: __filename, dirname: __dirname, side, sibling: path.join(__dirname, "lib", "side.js"), dep, esm: esm.value }'
    ].join('\n'),
    'second.js': "require('./lib/side.js')",
    'child.js': "require('./lib/side.js')",
    'lib/side.js': 'module.exports = { filename: __filename, dirname: __dirname }',
    'node_modules/dep/package.json': '{"name":"dep","main":"i.js"}',
    'node_modules/dep/i.js': 'module.exports = __filename',
    'node_modules/esm/package.json': '{"name":"esm","type":"module","exports":{"node":"./i.js","default":"./i.js"}}',
    'node_modules/esm/i.js': 'export const value = 1'
  })
  write(working, { 'use.mjs': '' })
})
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function build (options: ShimPluginOptions, more: BuildOptions = {}): Promise<{ text: string, all: string }> {
  const built = await esbuild.build({
    entryPoints: [join(project, 'main.js')], absWorkingDir: working, bundle: true, platform: 'node', format: 'iife', write: false, outdir: join(working, 'out'), logLevel: 'silent',
    plugins: [orivonShimPlugin(options)], ...more
  })
  const main = built.outputFiles?.find((file) => file.path.endsWith('main.js'))?.text ?? ''
  return { text: main, all: (built.outputFiles ?? []).map((file) => `${relative(working, file.path)}\n${file.text}`).join('\n') }
}

/** The folder of this package, which the build shares nothing with either, written as esbuild would name it. */
const PACKAGE = REPOSITORY_ROOT.replaceAll('\\', '/').replace(/^(?:[A-Za-z]:)?\/|\/$/g, '')

const named = (text: string): string[] => [...ABOVE, PACKAGE].filter((part) => text.includes(part))

describe('a build of sources in a folder it shares nothing with', () => {
  const cases: ReadonlyArray<[string, ShimPluginOptions, BuildOptions]> = [
    ['no option', {}, {}],
    ['no option, minified', {}, { minify: true }],
    ['a browser platform', {}, { platform: 'browser' }],
    ['a browser platform, minified', {}, { platform: 'browser', minify: true }],
    ['an ES module output', {}, { format: 'esm' }],
    ['dirname: source-folder', { dirname: 'source-folder' }, {}],
    ['dirname: source-folder, minified', { dirname: 'source-folder' }, { minify: true }],
    ['dirname: main-folder', { dirname: 'main-folder' }, {}],
    ['shared modules', { modules: 'shared', role: 'main', dirname: 'source-folder' }, {}],
    ['stand-ins and asyncContext', { standIns: [], asyncContext: true }, {}]
  ]
  it.each(cases)('names no folder above the project: %s', async (_name, options, more) => {
    const { all } = await build(options, more)
    expect(all.length).toBeGreaterThan(100)
    expect(named(all)).toEqual([])
  })

  it('names none where the program takes the shim\'s own modules, its synchronous children among them', async () => {
    write(project, { 'wide.js': [
      "const names = [require('fs'), require('http'), require('https'), require('crypto'), require('stream'), require('tls'), require('zlib'), require('node:sqlite'), require('worker_threads'), require('cluster')]",
      "const { execFileSync, fork } = require('child_process')",
      "globalThis.out = [names.length, () => execFileSync('x'), () => fork(__filename), () => require(globalThis.name)]"
    ].join('\n') })
    const { all } = await build({}, { entryPoints: [join(project, 'wide.js')], platform: 'browser', format: 'esm' })
    expect(named(all)).toEqual([])
  }, 60_000)

  it('names none with several entry points', async () => {
    const { all } = await build({}, { entryPoints: [join(project, 'main.js'), join(project, 'second.js')] })
    expect(named(all)).toEqual([])
  })

  it('names none in the files it writes itself', async () => {
    const outdir = join(working, 'written')
    await esbuild.build({ entryPoints: [join(project, 'main.js')], absWorkingDir: working, bundle: true, platform: 'node', format: 'iife', outdir, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const files = (readdirSync(outdir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && /\.m?js$/.test(entry.name))
    expect(files.length).toBeGreaterThan(1)
    for (const file of files) {
      const path = join(file.parentPath, file.name)
      expect(named(`${relative(outdir, path)}\n${readFileSync(path, 'utf8')}`), path).toEqual([])
    }
  })

  it('runs with places that find each other', async () => {
    // A runner with no page has no address for a child's script.
    const { text } = await build({ forks: false }, { platform: 'browser' })
    const ran = runBundles(dir, [{ text, format: 'iife' }], 'none')
    expect(ran.stderr).toBe('')
    const out = ran.out as { main: boolean, argv: string, filename: string, dirname: string, side: { filename: string, dirname: string }, sibling: string, dep: string, esm: number }
    expect(out.filename).toMatch(/^\/orivon\/app\/outside\/[0-9a-f]{8}\/main\.js$/)
    expect(out).toMatchObject({ main: true, argv: out.filename, sibling: out.side.filename, dep: '/orivon/app/node_modules/dep/i.js', esm: 1 })
    expect(out.side.dirname).toBe(`${out.dirname}/lib`)
  })
})

describe('the name of a file', () => {
  const root = (): string => working
  it('is its path below the app folder, inside it', () => {
    expect(placeName(working, join(working, 'src/a.js'))).toBe('src/a.js')
    expect(placeName(working, join(working, 'node_modules/x/i.js'))).toBe('node_modules/x/i.js')
  })

  it('starts at node_modules for a package elsewhere', () => {
    expect(placeName(root(), join(project, 'node_modules/dep/i.js'))).toBe('node_modules/dep/i.js')
    expect(placeName(root(), join(project, 'node_modules/a/node_modules/dep/i.js'))).toBe('node_modules/a/node_modules/dep/i.js')
  })

  it('keeps the places of one project relative to each other, and tells two projects apart', () => {
    const main = placeName(root(), join(project, 'main.js'))
    const side = placeName(root(), join(project, 'lib/side.js'))
    expect(main).toMatch(/^outside\/[0-9a-f]{8}\/main\.js$/)
    expect(side).toBe(main.replace('main.js', 'lib/side.js'))
    expect(placeName(root(), join(dir, 'qzhome/other/main.js'))).not.toBe(main)
  })

  it('tells a hoisted package from the app folder\'s own of the same name', () => {
    write(dir, { 'mono/node_modules/twin/i.js': '', 'mono/app/node_modules/twin/i.js': '' })
    const app = join(dir, 'mono/app')
    expect(placeName(app, join(app, 'node_modules/twin/i.js'))).toBe('node_modules/twin/i.js')
    expect(placeName(app, join(dir, 'mono/node_modules/twin/i.js'))).toMatch(/^outside\/[0-9a-f]{8}\//)
  })
})
