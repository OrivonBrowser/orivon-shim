// shared-runtime.ts is the entry of the one runtime a built Electron app loads before its main: bundled with the
// plugin into a classic script, it gives the runtime every built-in of the module map. These tests bundle it that
// way, run it over a stand-in for the runtime the script is composed into, and then run bundles built with
// `modules: 'shared'` against what it left.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RUNTIME_GLOBAL } from '../../../shim-electron/seams.js'
import { buildAliasEntries } from '../../module-map.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { BundleRole } from '../esbuild-plugin.js'
import { REPOSITORY_ROOT } from './installed-layout.js'
import { runBundles } from './run-bundles.js'

const ENTRY = fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))

/**
 * What the script carries, each under the name the runtime holds it by: every row but the names of `electron`, which
 * the runtime answers itself, and `node:sqlite`, which is never shared. The name is the bare one, which answers the
 * `node:` form too; a module Node offers only with the prefix keeps it.
 */
const CARRIED = buildAliasEntries()
  .filter((entry) => !entry.implementation.startsWith('../shim-electron/'))
  .map((entry) => entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier)
  .filter((name) => name !== 'node:sqlite')
  .sort()

let dir = ''
let script = ''
beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-runtime-')))
  const built = await esbuild.build({ entryPoints: [ENTRY], absWorkingDir: REPOSITORY_ROOT, bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  expect(built.warnings).toEqual([])
  script = built.outputFiles[0]?.text ?? ''
}, 120_000)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** A bundle of `source` as a part of a built Electron app: nothing of the shim in it. */
async function shared (name: string, source: string, role: BundleRole): Promise<string> {
  const root = join(dir, name)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'entry.js'), source)
  const built = await esbuild.build({ entryPoints: [join(root, 'entry.js')], absWorkingDir: root, bundle: true, platform: 'node', format: 'iife', write: false, metafile: true, logLevel: 'silent', plugins: [orivonShimPlugin({ modules: 'shared', role })] })
  expect(Object.keys(built.metafile.inputs).filter((input) => input !== 'entry.js' && !input.startsWith('orivon-shim-'))).toEqual([])
  return built.outputFiles[0]?.text ?? ''
}

describe('the shared-runtime entry', () => {
  it('names every row of the module map it carries, each under the name a stub asks for', () => {
    const pairs = [...readFileSync(ENTRY, 'utf8').matchAll(/^\s*runtime\.define\('([^']+)', require\('([^']+)'\)\)$/gm)]
    expect(pairs.map((pair) => pair[1]).sort()).toEqual(CARRIED)
    for (const pair of pairs) expect(pair[2]).toBe(pair[1])
  })

  it('is one classic script that names no path of the machine that built it', () => {
    expect(script.startsWith('"use strict";\n(() => {') || script.startsWith('(() => {')).toBe(true)
    expect(script).not.toContain(REPOSITORY_ROOT.replace(/[\\/]$/, ''))
    expect(script).not.toContain('import.meta')
  })

  it('gives the runtime every built-in as it loads, and nothing under another name', () => {
    const ran = runBundles(dir, [{ text: script, format: 'iife' }], 'empty')
    expect(ran.status, ran.stderr).toBe(0)
    expect([...ran.defined ?? []].sort()).toEqual(CARRIED)
    expect(ran.asked).toEqual([])
  })

  it('throws by name where no runtime was composed before it', () => {
    const ran = runBundles(dir, [{ text: script, format: 'iife' }], 'none')
    expect(ran.status).not.toBe(0)
    expect(ran.stderr).toContain(`globalThis.${RUNTIME_GLOBAL}.runtime`)
  })

  it('answers the bundles of an app the same modules: a main and a preload built with shared modules run against it', async () => {
    const main = await shared('main', [
      "import { readFileSync } from 'fs'",
      "import path from 'node:path'",
      "import EventEmitter, { once } from 'events'",
      "const { app } = require('electron')",
      "const { Buffer } = require('buffer')",
      "globalThis.mainSaw = { fs: require('node:fs'), events: EventEmitter }",
      'globalThis.out = {',
      "  read: typeof readFileSync, promises: require('fs').promises === require('fs/promises'), joined: path.join('/a', '..', 'b'), posix: require('path/posix') === path,",
      "  emitter: typeof new EventEmitter().on, once: typeof once, hex: Buffer.from('hi').toString('hex'), assert: typeof require('assert'),",
      "  query: require('querystring').stringify({ a: 1 }), formatted: require('util').format('%s!', 'ok'), app: app.name, type: process.type",
      '}'
    ].join('\n'), 'main')
    const preload = await shared('preload', [
      "import fs from 'fs'",
      "import { EventEmitter } from 'node:events'",
      "globalThis.out.preload = { fs: fs === globalThis.mainSaw.fs, events: EventEmitter === globalThis.mainSaw.events, electron: require('electron/renderer') === require('@electron/remote'), type: process.type }"
    ].join('\n'), 'preload')
    const ran = runBundles(dir, [{ text: script, format: 'iife' }, { text: main, format: 'iife' }, { text: preload, format: 'iife' }], 'empty')
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({
      read: 'function', promises: true, joined: '/b', posix: true, emitter: 'function', once: 'function', hex: '6869', assert: 'function',
      query: 'a=1', formatted: 'ok!', app: 'stand-in app', type: 'browser',
      preload: { fs: true, events: true, electron: true, type: 'renderer' }
    })
  }, 60_000)
})
