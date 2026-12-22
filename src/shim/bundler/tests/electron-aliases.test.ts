// The names an Electron app reaches `electron` by: `electron/main`, `electron/renderer`, `electron/common`,
// `electron/utility`, `@electron/remote` and `@electron/remote/renderer` are rows of the module map that name the
// Electron module, so every bundler that reads the alias table gets them. `@electron/remote/main` is no row: it is the
// plugin's own module of two functions that do nothing, or under shared modules a stub over the runtime's.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAliasEntries } from '../../module-map.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'
import { runBundles } from './run-bundles.js'

const ALIASES = ['electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote', '@electron/remote/renderer']
const ELECTRON_MODULE = 'src/shim-electron/index.ts'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-aliases-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function bundle (name: string, files: Record<string, string>, options: ShimPluginOptions = {}): Promise<{ text: string, inputs: string[] }> {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  const built = await esbuild.build({
    entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', format: 'iife', write: false, metafile: true, logLevel: 'silent', plugins: [orivonShimPlugin(options)]
  })
  return { text: built.outputFiles[0]?.text ?? '', inputs: Object.keys(built.metafile.inputs) }
}

describe('the names of electron', () => {
  it('are rows of the module map that name the Electron module', () => {
    const rows = buildAliasEntries().filter((entry) => entry.implementation === '../shim-electron/index.js')
    expect(rows.map((entry) => entry.specifier)).toEqual(['electron', ...ALIASES])
    for (const row of rows) expect(row).toEqual({ specifier: row.specifier, kind: 'local', implementation: '../shim-electron/index.js' })
  })

  it('resolve to one copy of the Electron module, imported or required', async () => {
    const source = [
      ...ALIASES.map((name, at) => `import * as imported${String(at)} from '${name}'`),
      "const electron = require('electron')",
      `globalThis.out = [${ALIASES.map((name, at) => `require('${name}') === electron, imported${String(at)}.app === electron.app`).join(', ')}]`
    ].join('\n')
    const { text, inputs } = await bundle('one-copy', { 'main.js': source })
    // The file itself, once; a `require()` reaches it through the plugin's one wrapper of it.
    const files = inputs.filter((input) => input.endsWith(ELECTRON_MODULE) && !input.startsWith('orivon-shim-require:'))
    expect(files).toHaveLength(1)
    // In a bundle, `electron` is `page-electron.ts` over the module (its defaults for an app with no boot).
    expect(inputs.filter((input) => input.startsWith('orivon-shim-require:') && input.includes('electron'))).toEqual(['orivon-shim-require:src/shim/bundler/page-electron.ts'])
    expect(text.split('\n').filter((line) => line.trim() === `// ${files[0] ?? ''}`)).toHaveLength(1)
    // The module reads the `orivon` global as it loads; an empty one is enough to compare what each name answers.
    const ran = runBundles(dir, [{ text: 'globalThis.orivon = {}', format: 'iife' }, { text, format: 'iife' }], 'none')
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual(ALIASES.flatMap(() => [true, true]))
  }, 60_000)

  it('are each a stub by its own name under shared modules, and the runtime answers one object', async () => {
    const source = `const electron = require('electron')\nglobalThis.out = [${ALIASES.map((name) => `require('${name}') === electron`).join(', ')}]\n`
    const { text, inputs } = await bundle('shared', { 'main.js': source }, { modules: 'shared' })
    expect(inputs.filter((input) => input.startsWith('orivon-shim-shared:')).sort()).toEqual(['electron', ...ALIASES].map((name) => `orivon-shim-shared:${name}`).sort())
    const ran = runBundles(dir, [{ text, format: 'iife' }])
    expect(ran.out).toEqual(ALIASES.map(() => true))
    expect([...ran.asked ?? []].sort()).toEqual(['electron', ...ALIASES].sort())
  })
})

describe('@electron/remote/main', () => {
  const SOURCE = [
    "import { initialize } from '@electron/remote/main'",
    "const main = require('@electron/remote/main')",
    'globalThis.out = [Object.keys(main).sort(), main.initialize === initialize, main.initialize() === undefined, main.enable({ id: 1 }) === undefined]'
  ].join('\n')
  const SEEN = [['enable', 'initialize'], true, true, true]

  it('is a module of two functions that do nothing, whatever package of that name the app has installed', async () => {
    const { text, inputs } = await bundle('remote-main', { 'main.js': SOURCE, 'node_modules/@electron/remote/main/index.js': "throw new Error('the package itself was bundled')\n" })
    expect(inputs.some((input) => input.includes('node_modules'))).toBe(false)
    expect(runBundles(dir, [{ text, format: 'iife' }], 'none').out).toEqual(SEEN)
  })

  it('is a stub over the runtime\'s own under shared modules, never the Electron module', async () => {
    const { text, inputs } = await bundle('remote-main-shared', { 'main.js': SOURCE }, { modules: 'shared', role: 'main' })
    // Nothing of the package's own but what follows a context through an `await`, which shared mode adds by itself. The stand-in the plugin injects for `Atomics.wait` is empty where the app names none.
    expect(inputs.filter((input) => input !== 'orivon-shim-entry:only' && !input.replaceAll('\\', '/').endsWith('/src/shim/async-context/carrier.ts')).sort()).toEqual(['main.js', 'orivon-shim-free:process', 'orivon-shim-no-atomics-wait:orivon-shim-wait', 'orivon-shim-shared:@electron/remote/main'])
    const ran = runBundles(dir, [{ text, format: 'iife' }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual(SEEN)
    expect(ran.asked).toEqual(['@electron/remote/main'])
  })
})
