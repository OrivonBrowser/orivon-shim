// `index.ts`, the `electron` module of a page: importing it starts the runtime of a page with no boot over the real
// parts, and every export name of Electron is then a named export and a member of the default export.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EXPORT_DATA from '../generated/electron-exports.json'
import { orivonShimPlugin } from '../../shim/bundler/esbuild-plugin.js'
import type { Manifest } from '../../contracts/manifest.js'
import type { Orivon } from '../../contracts/capability-api.js'

const FIXTURE = fileURLToPath(new URL('./fixtures/no-boot-page.js', import.meta.url))

const MANIFEST: Manifest = {
  orivonApiVersion: 0,
  id: 'com.example.app',
  name: 'Example App',
  version: '0.0.1',
  entry: 'index.html',
  capabilities: {}
}

/** A full Orivon fake: `index.ts` reads the real global, so these tests exercise that wiring. */
function fakeOrivon (): Orivon {
  const unused = async (): Promise<never> => { throw new Error('unused in this test') }
  const unusedSync = (): never => { throw new Error('unused in this test') }
  return {
    version: 0,
    app: { manifest: async () => MANIFEST, grants: async () => [], requestGrant: async () => false, onOpenUrl: () => () => {}, requestSchemeHandler: async () => false, isSchemeHandler: async () => false },
    net: { connect: unused, connectSecure: unused, listen: unused, listenSecure: unused, udpBind: unused, lookup: unused },
    fs: {
      readFile: async () => new Uint8Array(),
      writeFile: async () => {},
      readFileSync: unusedSync,
      open: unused,
      mkdir: async () => {},
      readdir: async () => [],
      stat: unused,
      rm: async () => {},
      rename: async () => {},
      userSelected: unused
    },
    id: { publicKey: async () => new Uint8Array(), sign: async () => new Uint8Array(), requestIdentity: async () => null },
    web: { openContext: unused, setEmbedScript: unused },
    secrets: { available: unused, encrypt: unused, decrypt: unused },
    trust: { websiteScore: unused }
  }
}

type Scope = typeof globalThis & { noBootPage?: { electron: Record<string, any>, named: Record<string, any>, answer: Promise<string>, version: Promise<string> } }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.restoreAllMocks()
  delete (globalThis as Scope).noBootPage
})

/** The exports Electron on Linux has as `undefined` in a main process. */
const UNDEFINED_ON_LINUX = new Set(['parentPort', 'IpcMainServiceWorker'])

describe('the electron module entry point', () => {
  it('throws naming window.orivon when imported outside a Web3site', async () => {
    vi.stubGlobal('orivon', undefined)
    await expect(import('../index.js')).rejects.toThrow(/window\.orivon, which only exists inside a Web3site's tab\./)
  })

  it('resolves and exposes the whole surface when orivon is present', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')

    expect(typeof mod.app.getVersion).toBe('function')
    expect(typeof mod.dialog.showOpenDialog).toBe('function')
    expect(typeof mod.ipcRenderer.invoke).toBe('function')
    expect(typeof mod.ipcMain.handle).toBe('function')
    expect(typeof mod.BrowserWindow).toBe('function')
    expect(typeof mod.Menu).toBe('function')
    expect(typeof mod.Tray).toBe('function')

    await mod.app.whenReady()
    expect(mod.app.getVersion()).toBe('0.0.1')
  })

  it('every export name of Electron is a named export, and the same member of the default export', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js') as unknown as Record<string, unknown> & { default: Record<string, unknown> }
    for (const { name } of EXPORT_DATA.exports) {
      expect(Object.hasOwn(mod, name), name).toBe(true)
      if (UNDEFINED_ON_LINUX.has(name)) expect(mod[name], name).toBeUndefined()
      else expect(mod[name], name).toBeDefined()
      expect(mod[name], name).toBe(mod.default[name])
    }
    expect(mod.remote).toBe(mod.default)
  })

  it('BrowserWindow is the window model\'s: the first one constructed is the tab, and a second has no page to show', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    const window = new mod.BrowserWindow({ show: false })
    expect(mod.BrowserWindow.getAllWindows()).toEqual([window])
    expect(mod.webContents.getAllWebContents()).toEqual([window.webContents])
    expect(() => new mod.BrowserWindow()).toThrow(mod.ElectronShimError)
    try {
      // eslint-disable-next-line no-new
      new mod.BrowserWindow({ title: 'second' })
    } catch (error) {
      expect((error as { reason?: string }).reason).toBe('desktop-shell')
    }
  })

  it('Menu and Tray are built when reached through the composed module', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    expect(new mod.Menu().items).toEqual([])
    expect(mod.Menu.getApplicationMenu()?.items.map((item: { role?: string }) => item.role)).toEqual(['filemenu', 'editmenu', 'viewmenu', 'windowmenu'])
    expect(new mod.Tray('/orivon/app/icon.png').setToolTip('Example')).toBeUndefined()
  })

  it('exports getOrivon, which answers the page\'s window.orivon and throws by name where the page has none', async () => {
    const orivon = fakeOrivon()
    vi.stubGlobal('orivon', orivon)
    const mod = await import('../index.js') as unknown as { getOrivon: () => unknown, default: Record<string, unknown> }
    expect(typeof mod.getOrivon).toBe('function')
    expect(mod.getOrivon()).toBe(orivon)
    vi.stubGlobal('orivon', undefined)
    expect(() => mod.getOrivon()).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'getOrivon', reason: 'invalid-usage' }))
  })

  it('leaves no global of the runtime: a page with no boot has none', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    await import('../index.js')
    expect((globalThis as Record<string, unknown>).__orivonElectron).toBeUndefined()
  })
})

describe('powerSaveBlocker and ipcRenderer.sendSync', () => {
  it('are named exports and sit on the default export; start works without a wake lock and sendSync answers', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mod = await import('../index.js')
    expect(mod.default.powerSaveBlocker).toBe(mod.powerSaveBlocker)
    const id = mod.powerSaveBlocker.start('prevent-display-sleep')
    expect(mod.powerSaveBlocker.isStarted(id)).toBe(true)
    mod.ipcMain.on('probe', (event: { returnValue: unknown }) => { event.returnValue = 'yes' })
    expect(mod.ipcRenderer.sendSync('probe')).toBe('yes')
  })
})

describe('clipboard and shell', () => {
  it('are built, not whole-module refusals: writeText, openExternal and openPath exist, and the rest of clipboard refuses by name', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    await expect(mod.clipboard.readText()).resolves.toBe('')
    await expect(mod.clipboard.writeText('x')).resolves.toBeUndefined()
    await expect(mod.shell.openExternal('not a url')).rejects.toThrow(mod.ElectronShimError)
    await expect(mod.shell.openPath('/orivon/app/none')).resolves.toBe('Failed to open path')
    expect(() => (mod.clipboard as unknown as Record<string, () => void>).writeBookmark!()).toThrow(mod.ElectronShimError)
  })
})

describe('desktopCapturer', () => {
  it('has a real getSources, which names the missing media devices rather than refusing as unimplemented', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    await expect(mod.desktopCapturer.getSources()).rejects.toThrow(/mediaDevices/)
  })
})

describe('the default export', () => {
  it('serves every named export as properties of one object, unchanged', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    await mod.app.whenReady()
    expect(mod.default.app).toBe(mod.app)
    expect(mod.default.dialog).toBe(mod.dialog)
    expect(mod.default.shell).toBe(mod.shell)
  })

  it('an export of Electron no file implements is a stand-in on the namespace too: reading it is safe, using it throws by name', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    expect(typeof mod.webFrameMain).toBe('object')
    expect(mod.default.webFrameMain).toBe(mod.webFrameMain)
    expect(() => mod.webFrameMain.fromId).not.toThrow()
    try {
      mod.webFrameMain.fromId(1, 1)
      throw new Error('expected a throw')
    } catch (error) {
      expect(error).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'webFrameMain.fromId' })
    }
    expect(() => new mod.ClipboardItem()).toThrow(mod.ElectronShimError)
  })

  it('a name Electron does not have throws by name when called off the default export, and reads undefined off the namespace', async () => {
    vi.stubGlobal('orivon', fakeOrivon())
    const mod = await import('../index.js')
    const asAny = mod.default as unknown as Record<string, () => unknown>
    expect(() => asAny.notAnElectronExport).not.toThrow()
    expect(() => asAny.notAnElectronExport!()).toThrow(mod.ElectronShimError)
    expect((mod as unknown as Record<string, unknown>).notAnElectronExport).toBeUndefined()
  })
})

describe('a page with no boot, bundled with the package\'s plugin', () => {
  it('imports ipcRenderer, app and dialog from electron, and they work: main and the page are one script', async () => {
    const built = await esbuild.build({
      entryPoints: [FIXTURE], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
      plugins: [orivonShimPlugin()]
    })
    vi.stubGlobal('orivon', fakeOrivon())
    new Function(built.outputFiles[0]?.text ?? '')()
    const page = (globalThis as Scope).noBootPage
    if (page === undefined) throw new Error('the fixture did not run')
    for (const [name, value] of Object.entries(page.named)) expect(page.electron[name], name).toBe(value)
    expect(typeof page.named.dialog.showOpenDialog).toBe('function')
    await expect(page.answer).resolves.toBe('pong page from webContents 1')
    await expect(page.version).resolves.toBe('0.0.1')
    expect((globalThis as Record<string, unknown>).__orivonElectron).toBeUndefined()
  }, 60_000)
})
