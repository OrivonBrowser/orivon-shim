// A thread pool's two halves. The plugin builds a thread's script for Node, so the page takes the pool's Node build
// too: `workerpool` and `threads` have a browser build whose messages only a web Worker answers.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type ShimPluginOptions } from '../esbuild-plugin.js'

let root: string
function file (path: string, text: string | object): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-thread-pools-')))
  // As `workerpool` lays itself out: a `browser` string in place of the main file.
  file('node_modules/workerpool/package.json', { name: 'workerpool', main: 'src/index.js', browser: 'dist/browser.js' })
  file('node_modules/workerpool/src/index.js', "exports.side = require('./side')\n")
  file('node_modules/workerpool/src/side.js', "module.exports = 'node-side'\n")
  file('node_modules/workerpool/dist/browser.js', "exports.side = 'browser-side'\n")
  // As `threads` does: a `browser` map over files of its own, and over a package the Node file needs.
  file('node_modules/threads/package.json', { name: 'threads', main: 'dist/index.js', browser: { callsites: false, './dist/impl.js': './dist/impl.browser.js' }, exports: { '.': { require: './dist/index.js', default: './index.mjs' }, './worker': { require: './worker.js', default: './worker.mjs' } } })
  file('node_modules/threads/index.mjs', "export { side } from './dist/index.js'\n")
  file('node_modules/threads/worker.js', "exports.side = require('./dist/index.js').side\n")
  file('node_modules/threads/worker.mjs', "export { side } from './dist/index.js'\n")
  file('node_modules/threads/dist/index.js', "exports.side = require('./impl.js') + require('callsites')\n")
  file('node_modules/threads/dist/impl.js', "module.exports = 'node-side'\n")
  file('node_modules/threads/dist/impl.browser.js', "module.exports = 'browser-side'\n")
  file('node_modules/callsites/package.json', { name: 'callsites', main: 'index.js' })
  file('node_modules/callsites/index.js', "module.exports = '+callsites'\n")
  // As `piscina` does: an optional addon it asks for behind a `.catch`, which is not installed.
  file('node_modules/pool/package.json', { name: 'pool', main: 'index.js', optionalDependencies: { '@absent/nice': '^1.0.0' }, peerDependencies: { 'absent-peer': '*' }, peerDependenciesMeta: { 'absent-peer': { optional: true } } })
  file('node_modules/pool/index.js', [
    "const code = (load) => load().then(() => 'loaded', (error) => error.code)",
    "module.exports = () => Promise.all([code(() => Promise.resolve().then(() => require('@absent/nice'))), code(() => Promise.resolve().then(() => require('absent-peer')))])"
  ].join('\n'))
  file('src/pools.js', "import { side as pool } from 'workerpool'\nimport { side as threads } from 'threads'\nimport { side as worker } from 'threads/worker'\nglobalThis.out = [pool, threads, worker]\n")
  file('src/optional.js', "import codes from 'pool'\nglobalThis.out = codes()\n")
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

async function run (entry: string, options: ShimPluginOptions = {}, platform?: 'node' | 'browser'): Promise<unknown> {
  const result = await esbuild.build({ entryPoints: [entry], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', write: false, logLevel: 'silent', ...(platform === undefined ? {} : { platform }), plugins: [orivonShimPlugin(options)] })
  delete (globalThis as { out?: unknown }).out
  new Function(result.outputFiles[0]?.text ?? '')()
  return await (globalThis as { out?: unknown }).out
}

describe('a thread pool bundled with no option', () => {
  it('takes the Node side in the page, which is the side its thread is built for', async () => {
    expect(await run('src/pools.js')).toEqual(['node-side', 'node-side+callsites', 'node-side+callsites'])
  })

  it('names no browser build of a pool whose Node side it took', async () => {
    const result = await esbuild.build({ entryPoints: ['src/pools.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    expect(result.warnings.map((warning) => warning.text).filter((text) => /threads|workerpool/.test(text))).toEqual([])
  })

  it('leaves a build that asks for browser builds as it asked', async () => {
    const [pool] = await run('src/pools.js', { builds: 'browser' }) as string[]
    expect(pool).toBe('browser-side')
  })
})

describe('an optional dependency that is not installed', () => {
  it('builds, and is MODULE_NOT_FOUND where the package asks for it, as Node has it', async () => {
    expect(await run('src/optional.js')).toEqual(['MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'])
  })
})
