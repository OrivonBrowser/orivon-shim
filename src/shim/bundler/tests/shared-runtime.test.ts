// shared-runtime.ts is the entry of the one runtime a built Electron app loads before its main: bundled with the
// plugin into a classic script, it composes the runtime from the env the page's boot left and gives it every
// built-in of the module map. These tests bundle it that way, run it where a boot's env stands at the runtime's
// global, and then run bundles built with `modules: 'shared'` against the runtime it left.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'acorn'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RUNTIME_GLOBAL } from '../../../shim-electron/seams.js'
import { APP_PATH } from './run-bundles.js'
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

/** Why `text` is no classic script, as the parser says it, or null when it is one. */
function classicScriptError (text: string): string | null {
  try {
    parse(text, { ecmaVersion: 'latest', sourceType: 'script' })
    return null
  } catch (error) {
    return (error as Error).message
  }
}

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
  expect(Object.keys(built.metafile.inputs).filter((input) => input !== 'entry.js' && !input.startsWith('orivon-shim-')
    // The wait before a held program (sync-hold.ts) and the async context's carrier (carrier.ts, `asyncContext`) are put
    // in each bundle and import nothing of the shim; a held entry is the app's own file under a suffix.
    && !input.endsWith('src/shim/fs/sync-hold.ts') && !input.endsWith('src/shim/async-context/carrier.ts') && input !== 'entry.js?orivon-sync')).toEqual([])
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
    // Parsed as a classic script, which fails for an `import.meta` anywhere (`url`, `dirname`, `['url']`, a bare read), an
    // `import` declaration and a top-level `await`, and not for the text of them in a string, a comment or an error message,
    // which the parser the REPL carries holds.
    expect(classicScriptError(script)).toBeNull()
  })

  it('holds the script to what a classic script is: a read of import.meta, an import and a top-level await fail it, the text of them does not', () => {
    for (const source of ['const m = import.meta', "const u = import.meta['url']", 'export const x = import.meta.url', "import x from 'y'", 'await fetch(1)']) {
      expect(classicScriptError(source), source).not.toBeNull()
    }
    for (const source of ['const a = "import.meta.url"', "const b = 'import x from \\'y\\''", 'const c = `await ${1}`', '// import.meta.url\nconst d = 1', '/* import.meta */ const e = 2', 'const f = { await: 1 }.await']) {
      expect(classicScriptError(source), source).toBeNull()
    }
  })

  it("composes the runtime from the boot's env as it loads, and gives it every built-in and nothing under another name", () => {
    const probe = "globalThis.out = { electron: typeof globalThis.__orivonElectron.runtime.parts.electron().app.whenReady, path: typeof globalThis.__orivonElectron.runtime.require('node:path').join }"
    const ran = runBundles(dir, [{ text: script, format: 'iife' }, { text: probe, format: 'iife' }], 'env')
    expect(ran.status, ran.stderr).toBe(0)
    expect([...ran.defined ?? []].sort()).toEqual(CARRIED)
    expect(ran.asked).toEqual(['node:path'])
    expect(ran.out).toEqual({ electron: 'function', path: 'function' })
  })

  it('gives its built-ins to the runtime a page already has, and composes no second one', () => {
    const ran = runBundles(dir, [{ text: script, format: 'iife' }], 'empty')
    expect(ran.status, ran.stderr).toBe(0)
    expect([...ran.defined ?? []].sort()).toEqual(CARRIED)
    expect(ran.asked).toEqual([])
  })

  it('throws by name in a page where no boot left an env', () => {
    const ran = runBundles(dir, [{ text: script, format: 'iife' }], 'none')
    expect(ran.status).not.toBe(0)
    expect(ran.stderr).toContain('ElectronShimError')
    expect(ran.stderr).toContain(`globalThis.${RUNTIME_GLOBAL}.env`)
  })

  it("answers electron to a require made at run time, as a file that a preload chosen at run time requires asks for it", () => {
    const probe = [
      "const { runtime } = globalThis.__orivonElectron",
      "const load = runtime.require('module').createRequire('/app/preload.js')",
      "const electron = runtime.require('electron')",
      "globalThis.out = ['electron', 'electron/renderer', 'electron/main', 'electron/common'].map((name) => load(name) === electron)"
    ].join('\n')
    const ran = runBundles(dir, [{ text: script, format: 'iife' }, { text: probe, format: 'iife' }], 'env')
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual([true, true, true, true])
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
      "  query: require('querystring').stringify({ a: 1 }), formatted: require('util').format('%s!', 'ok'), app: app.getAppPath(), type: process.type, resources: process.resourcesPath",
      '}'
    ].join('\n'), 'main')
    const preload = await shared('preload', [
      "import fs from 'fs'",
      "import { EventEmitter } from 'node:events'",
      "globalThis.out.preload = { fs: fs === globalThis.mainSaw.fs, events: EventEmitter === globalThis.mainSaw.events, electron: require('electron/renderer') === require('@electron/remote'), type: process.type }"
    ].join('\n'), 'preload')
    const ran = runBundles(dir, [{ text: script, format: 'iife' }, { text: main, format: 'iife' }, { text: preload, format: 'iife' }], 'env')
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({
      read: 'function', promises: true, joined: '/b', posix: true, emitter: 'function', once: 'function', hex: '6869', assert: 'function',
      query: 'a=1', formatted: 'ok!', app: APP_PATH, type: 'browser', resources: APP_PATH.slice(0, APP_PATH.lastIndexOf('/')),
      preload: { fs: true, events: true, electron: true, type: 'renderer' }
    })
  }, 60_000)
})
