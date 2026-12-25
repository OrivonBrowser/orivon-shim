// The `replace` and `deferAddons` options (replace.ts): a made-up package answered by a module of the build's own,
// in bundles that Node runs.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-replace-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const NODE_PATHS = [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]

function write (root: string, files: Record<string, string>): string {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

/** A package's files, installed below `node_modules/<name>/` of the project. */
const installed = (name: string, version: string, files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries({ 'package.json': JSON.stringify({ name, version, main: 'index.js' }), ...files }).map(([path, text]) => [`node_modules/${name}/${path}`, text]))

/** A plugin package that holds the module, and a made-up package it takes the place of. */
const PROJECT: Record<string, string> = {
  'package.json': '{"name":"an-app"}',
  ...installed('made-up', '7.1.0', { 'index.js': "module.exports = function real () { return 'real' }\n" }),
  ...installed('made-up-plugin', '1.0.0', {
    'stand.js': "export default function stand () { return 'stand' }\nexport const named = 'named'\n",
    'wrap.js': "import real from 'made-up'\nexport default function wrap () { return 'wrap of ' + real() }\n"
  })
}
const STAND = 'node_modules/made-up-plugin/stand.js'

async function built (root: string, entry: string, options: ShimPluginOptions, more: BuildOptions = {}): Promise<{ text: string, inputs: string[] }> {
  const result = await esbuild.build({
    entryPoints: [join(root, entry)], absWorkingDir: root, bundle: true, platform: 'node', format: 'cjs', write: false, metafile: true, logLevel: 'silent',
    nodePaths: NODE_PATHS, plugins: [orivonShimPlugin(options)], ...more
  })
  return { text: result.outputFiles?.[0]?.text ?? '', inputs: Object.keys(result.metafile!.inputs) }
}

function run (root: string, text: string): unknown {
  const file = join(root, 'out.cjs')
  writeFileSync(file, text)
  const ran = spawnSync(process.execPath, [file], { encoding: 'utf8' })
  expect(ran.stderr).toBe('')
  return JSON.parse(ran.stdout)
}

const BOTH = "import stand, { named } from 'made-up'\nconst required = require('made-up')\nconsole.log(JSON.stringify([stand(), named, typeof required, required()]))\n"

describe('replace', () => {
  it.each(['stand.mjs', 'stand.mts'])('answers require() with the default export of a module named %s', async (name) => {
    const stand = "export default function stand () { return 'stand' }\n"
    const root = write(join(dir, name.replace('.', '-')), { ...PROJECT, [`node_modules/made-up-plugin/${name}`]: stand, 'app.js': "console.log(JSON.stringify([typeof require('made-up'), require('made-up')()]))\n" })
    const { text } = await built(root, 'app.js', { replace: { 'made-up': join(root, 'node_modules/made-up-plugin', name) } })
    expect(run(root, text)).toEqual(['function', 'stand'])
  })

  it('answers an import and a require, and bundles nothing of the package; a require gets the default export', async () => {
    const root = write(join(dir, 'both'), { ...PROJECT, 'app.js': BOTH })
    const { text, inputs } = await built(root, 'app.js', { replace: { 'made-up': STAND } })
    expect(run(root, text)).toEqual(['stand', 'named', 'function', 'stand'])
    expect(inputs.filter((input) => input.startsWith('node_modules/made-up/'))).toEqual([])
  }, 60_000)

  it.each([['met', 7, 'stand'], ['not met', 8, 'real']])('takes the place where `since` is %s', async (_, since, answer) => {
    const root = write(join(dir, `since-${since}`), { ...PROJECT, 'app.js': "console.log(JSON.stringify(require('made-up')()))\n" })
    const { text } = await built(root, 'app.js', { replace: { 'made-up': { file: STAND, since } } })
    expect(run(root, text)).toBe(answer)
  }, 60_000)

  it('leaves a package that is not installed to the build where `since` is given, and replaces it where not', async () => {
    const root = write(join(dir, 'absent'), { ...PROJECT, 'app.js': "console.log(JSON.stringify(require('not-there')()))\n" })
    await expect(built(root, 'app.js', { replace: { 'not-there': { file: STAND, since: 1 } } })).rejects.toThrow('Could not resolve "not-there"')
    const { text } = await built(root, 'app.js', { replace: { 'not-there': STAND } })
    expect(run(root, text)).toBe('stand')
  }, 60_000)

  it('leaves the import a file of the replacing package writes, so a module can wrap the package it stands for', async () => {
    const root = write(join(dir, 'wrap'), { ...PROJECT, 'app.js': "console.log(JSON.stringify(require('made-up')()))\n" })
    const { text } = await built(root, 'app.js', { replace: { 'made-up': 'node_modules/made-up-plugin/wrap.js' } })
    expect(run(root, text)).toBe('wrap of real')
  }, 60_000)

  it('replaces in the app\'s files where the module is one of them', async () => {
    const root = write(join(dir, 'own'), { ...PROJECT, 'mine.js': "module.exports = () => 'mine'\n", 'app.js': "console.log(JSON.stringify(require('made-up')()))\n" })
    const { text } = await built(root, 'app.js', { replace: { 'made-up': 'mine.js' } })
    expect(run(root, text)).toBe('mine')
  }, 60_000)

  it('takes each name whole: a path inside a package is a row of its own', async () => {
    const root = write(join(dir, 'sub'), { ...PROJECT, ...installed('made-up', '7.1.0', { 'index.js': "module.exports = () => 'real'\n", 'part.js': "module.exports = () => 'part'\n" }), 'app.js': "console.log(JSON.stringify([require('made-up')(), require('made-up/part')()]))\n" })
    const { text } = await built(root, 'app.js', { replace: { 'made-up': STAND } })
    expect(run(root, text)).toEqual(['stand', 'part'])
    const two = await built(root, 'app.js', { replace: { 'made-up/part': STAND } })
    expect(run(root, two.text)).toEqual(['real', 'stand'])
  }, 60_000)

  it.each(['fs', 'node:fs', 'fs/promises', 'electron', 'better-sqlite3', '@electron/remote/main', 'events'])('refuses %s, which the shim answers itself', async (name) => {
    const root = write(join(dir, 'reserved'), { ...PROJECT, 'app.js': '' })
    await expect(built(root, 'app.js', { replace: { [name]: STAND } })).rejects.toThrow(`replace: '${name}' is answered by the Orivon shim itself`)
  }, 60_000)

  it('says which row is no package name, has no file, or has a `since` that is no major version', async () => {
    const root = write(join(dir, 'bad'), { ...PROJECT, 'app.js': '' })
    await expect(built(root, 'app.js', { replace: { './x': STAND } })).rejects.toThrow("replace: './x' is not the name of an npm package")
    await expect(built(root, 'app.js', { replace: { 'made-up': 'nowhere.js' } })).rejects.toThrow("replace: 'made-up': no file nowhere.js")
    await expect(built(root, 'app.js', { replace: { 'made-up': { file: STAND, since: 1.5 } } })).rejects.toThrow('since must be a major version')
  }, 60_000)

  it('is given to the build of a child', async () => {
    const root = write(join(dir, 'child'), {
      ...PROJECT,
      'app.js': "const { fork } = require('child_process')\nfork('./worker.js')\n",
      'worker.js': "globalThis.out = require('made-up')()\n"
    })
    await built(root, 'app.js', { replace: { 'made-up': STAND } }, { write: true, outfile: join(root, 'dist', 'out.js'), format: 'iife', platform: 'browser' })
    const child = readFileSync(join(root, 'dist', 'orivon-child', 'worker.mjs'), 'utf8')
    expect(child).toContain("return \"stand\"")
    expect(child).not.toContain("return \"real\"")
  }, 120_000)

  it('answers in a main process\'s bundle that shares the shim\'s modules', async () => {
    const root = write(join(dir, 'shared'), { ...PROJECT, 'app.js': "globalThis.out = require('made-up')()\n" })
    const { text, inputs } = await built(root, 'app.js', { replace: { 'made-up': STAND }, modules: 'shared', role: 'main' })
    expect(inputs).toContain(STAND)
    expect(text).not.toContain("'real'")
    expect(inputs.filter((input) => input.startsWith('node_modules/made-up/'))).toEqual([])
  }, 60_000)

  it('gives the same bytes wherever the project lies, and names no folder of the disk', async () => {
    const texts = []
    for (const place of ['one', 'two/further/down']) {
      const root = write(join(dir, place, 'app'), { 'package.json': '{"name":"an-app"}', 'app.js': BOTH })
      write(join(dir, place, 'plugin'), { 'package.json': '{"name":"made-up-plugin"}', 'stand.js': PROJECT[STAND]! })
      const { text } = await built(root, 'app.js', { replace: { 'made-up': '../plugin/stand.js' } })
      expect(text).toContain('made-up-plugin/stand.js')
      expect(text).not.toContain(dir)
      texts.push(text)
    }
    expect(texts[0]).toBe(texts[1])
  }, 60_000)

  it('changes no byte of a bundle where no row is given', async () => {
    const root = write(join(dir, 'none'), { ...PROJECT, 'app.js': "import { join } from 'path'\nglobalThis.out = [join('a', 'b'), require('made-up')()]\n" })
    expect((await built(root, 'app.js', { replace: {}, deferAddons: [], apart: [] })).text).toBe((await built(root, 'app.js', {})).text)
  }, 60_000)
})

describe('deferAddons', () => {
  const ADDON = {
    ...installed('require-addon', '1.2.0', { 'index.js': "module.exports = () => { throw new Error('no add-on') }\n" }),
    ...installed('made-up-addon', '1.0.0', { 'index.js': "const addon = require('require-addon')\nmodule.exports = { open: () => addon('.', __filename) }\n" })
  }
  const APP = "const told = (run) => { try { run(); return 'ran' } catch (error) { return error.message } }\nconsole.log(JSON.stringify(told(() => require('made-up-addon').open().go())))\n"

  it('gives a named package a binding that throws when it is called, and no other package', async () => {
    const root = write(join(dir, 'addon'), { ...ADDON, 'app.js': APP })
    const deferred = await built(root, 'app.js', { deferAddons: ['made-up-addon'] })
    expect(run(root, deferred.text)).toMatch(/go of made-up-addon is not available: it is a native add-on/)
    const plain = await built(root, 'app.js', {})
    expect(run(root, plain.text)).toBe('no add-on')
  }, 60_000)
})
