// `generated/exports.ts`: a named import of any export of Electron resolves, to the member of the realm's one
// `electron` module, and the default export is that module. `tests/support/electron-entry.ts` is the `electron`
// module here, composed over the fakes.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EXPORT_DATA from '../generated/electron-exports.json'
import type { ElectronModule } from '../runtime.js'
import { orivonShimPlugin } from '../../shim/bundler/esbuild-plugin.js'

const ENTRY = fileURLToPath(new URL('./support/electron-entry.ts', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/electron-imports.js', import.meta.url))

/** The members the fake parts give the module; every other export is a stand-in. */
const IMPLEMENTED = new Set(['app', 'ipcMain', 'ipcRenderer', 'BrowserWindow'])

interface Imports { net: ElectronModule, WebContentsView: new () => unknown, app: ElectronModule, renderer: ElectronModule, ready: Promise<boolean> }
type Scope = typeof globalThis & { electronImports?: Imports }

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

/** `electron` and its subpaths resolve to the module the tests stand up, ahead of the package's plugin. */
const electronAlias: esbuild.Plugin = {
  name: 'electron-alias',
  setup (build) { build.onResolve({ filter: /^electron(?:\/(?:main|renderer|common|utility))?$/ }, () => ({ path: ENTRY })) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  delete (globalThis as Scope).electronImports
})

describe('generated/exports.ts', () => {
  it("every export name of Electron is an own export of the module and of the default export, which is the realm's module", async () => {
    vi.stubGlobal('orivon', {})
    const mod = await import('./support/electron-entry.js') as unknown as Record<string, unknown> & { default: ElectronModule }
    const { realmElectron } = await import('../runtime.js')
    expect(mod.default).toBe(realmElectron())
    for (const { name } of EXPORT_DATA.exports) {
      expect(Object.hasOwn(mod, name), name).toBe(true)
      expect(Object.hasOwn(mod.default, name), name).toBe(true)
      expect(mod[name], name).toBe(mod.default[name])
    }
    expect(mod.remote).toBe(mod.default)
  })

  it('an export no part implements throws by name when called, constructed, or a member of it is called', async () => {
    vi.stubGlobal('orivon', {})
    const mod = await import('./support/electron-entry.js') as unknown as Record<string, any>
    const standIns = EXPORT_DATA.exports.filter(({ name }) => !IMPLEMENTED.has(name))
    expect(standIns.length).toBeGreaterThan(40)
    for (const { name, type } of standIns) {
      const value = mod[name]
      if (type === 'module') {
        expect(typeof value, name).toBe('object')
        expect(thrown(() => value.anyMember(1)), name).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: `${name}.anyMember` })
      } else {
        expect(thrown(() => value()), name).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: name })
        expect(thrown(() => new value()), name).toMatchObject({ name: 'ElectronShimError', api: name })
        expect(thrown(() => value.anyStatic()), name).toMatchObject({ name: 'ElectronShimError', api: `${name}.anyStatic` })
      }
    }
  })

  it('a fixture that imports net, WebContentsView and app by name, and electron/renderer by default, bundles with the plugin and runs', async () => {
    const built = await esbuild.build({
      entryPoints: [FIXTURE], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
      plugins: [electronAlias, orivonShimPlugin()]
    })
    vi.stubGlobal('orivon', {})
    new Function(built.outputFiles[0]?.text ?? '')()
    const seen = (globalThis as Scope).electronImports
    if (seen === undefined) throw new Error('the fixture did not run')
    expect(seen.renderer.app).toBe(seen.app)
    expect(seen.renderer.net).toBe(seen.net)
    expect(seen.renderer.WebContentsView).toBe(seen.WebContentsView)
    expect(thrown(() => seen.net.request('https://example.com'))).toMatchObject({ name: 'ElectronShimError', api: 'net.request' })
    expect(thrown(() => new seen.WebContentsView())).toMatchObject({ name: 'ElectronShimError', api: 'WebContentsView' })
    expect(await seen.ready).toBe(true)
  })
})
