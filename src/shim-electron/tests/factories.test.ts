// `REAL_FACTORIES`: the real parts and every module of today, composed by `runtime.ts` into one `electron` module.

import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EXPORT_DATA from '../generated/electron-exports.json'
import { REAL_FACTORIES, createPageHost } from '../factories.js'
import { createElectronRuntime, startPageRuntime, type ElectronModule } from '../runtime.js'
import type { BootConfig, BootEnv, IpcMainEvent } from '../seams.js'
import { fakeEnv, manualTasks } from './support/seam-fakes.js'
import { fakeWindow, type FakeWindow } from './support/fake-window.js'
import { nextTask, pageOrivon, realPage } from './support/real-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.1a2b.js',
  main: { url: 'orivon-electron/main.3c4d.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.5e6f.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: APP
}

/** The exports the real parts, the modules and the support rows give; every other export of Electron is still a stand-in. */
const BUILT = [
  'app', 'ipcMain', 'ipcRenderer', 'BrowserWindow', 'MessageChannelMain', 'contextBridge', 'dialog', 'safeStorage', 'clipboard', 'ClipboardItem',
  'shell', 'powerSaveBlocker', 'desktopCapturer', 'Menu', 'MenuItem', 'Tray', 'webContents', 'session', 'protocol', 'nativeTheme',
  'webFrame', 'net', 'screen', 'powerMonitor', 'crashReporter', 'globalShortcut', 'autoUpdater', 'nativeImage', 'View', 'WebContentsView', 'BaseWindow',
  'BrowserView', 'webUtils', 'Notification', 'systemPreferences', 'inAppPurchase', 'pushNotifications', 'netLog', 'contentTracing',
  'sharedTexture', 'ShareMenu', 'TouchBar', 'ImageView', 'WebSocket', 'parentPort', 'IpcMainServiceWorker',
  'utilityProcess', 'webFrameMain'
]

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

/**
 * A fake window whose document also takes listeners, as the modules that hear the page's events ask of it, and which
 * has a window's timers, as the page host does. No timer ever fires: no test here waits for a paint.
 */
function pageWindow (): FakeWindow {
  const made = fakeWindow()
  Object.assign(made.document as object, { addEventListener: () => {}, removeEventListener: () => {} })
  Object.assign(made, { setTimeout: () => 0, clearTimeout: () => {} })
  return made
}

/** The runtime of a built app over the real parts, in a fake window whose page is held. */
function booted (): { electron: ElectronModule, realm: FakeWindow, tasks: ReturnType<typeof manualTasks>, log: string[] } {
  const tasks = manualTasks()
  const log: string[] = []
  const realm = pageWindow()
  const seed = fakeEnv(tasks, log, { orivon: pageOrivon(), config: CONFIG, global: realm }) as BootEnv
  const runtime = createElectronRuntime(seed, REAL_FACTORIES)
  return { electron: runtime.require('electron') as ElectronModule, realm, tasks, log }
}

afterEach(() => { vi.restoreAllMocks() })

describe('REAL_FACTORIES', () => {
  it('composes the real parts: one app, one bus, and the window model as BrowserWindow', async () => {
    const { electron, global } = realPage()
    expect([typeof electron.app.whenReady, typeof electron.ipcMain.handle, typeof electron.ipcRenderer.invoke]).toEqual(['function', 'function', 'function'])
    await electron.app.whenReady()
    expect(electron.app.getVersion()).toBe('1.2.3')
    const window = new electron.BrowserWindow({ show: false })
    expect(electron.BrowserWindow.getAllWindows()).toEqual([window])
    const later = new electron.BrowserWindow({ show: false })
    await expect(later.loadURL('app://bundle/index.html')).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell' })
    expect(global.__orivonElectron).toBeUndefined()
  })

  it('gives every module of today, and leaves every other export of Electron a stand-in', async () => {
    const { electron } = realPage()
    for (const name of BUILT) expect(Object.hasOwn(electron, name), name).toBe(true)
    expect(typeof electron.dialog.showOpenDialog).toBe('function')
    expect(electron.safeStorage.isEncryptionAvailable()).toBe(false)
    await expect(electron.clipboard.readText()).resolves.toBe('')
    expect(electron.powerSaveBlocker.isStarted(1)).toBe(false)
    expect(typeof electron.desktopCapturer.getSources).toBe('function')
    expect(typeof electron.MessageChannelMain).toBe('function')
    expect(electron.desktopCapturer.somethingElse).toBeUndefined()
    for (const { name, type } of EXPORT_DATA.exports) {
      if (BUILT.includes(name)) continue
      const standIn = electron[name]
      const call = type === 'module' ? () => standIn.anyMember() : () => standIn()
      expect(thrown(call), name).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented' })
    }
  })

  it('a Menu is built and kept and a Tray is constructed, with nothing to draw in a realm with no document', () => {
    const { electron } = realPage()
    const menu = electron.Menu.buildFromTemplate([{ label: 'File', submenu: [new electron.MenuItem({ label: 'Close', role: 'close' })] }])
    electron.Menu.setApplicationMenu(menu)
    expect(electron.Menu.getApplicationMenu().items[0].submenu.items[0].label).toBe('Close')
    expect([menu.popup(), menu.closePopup()]).toEqual([undefined, undefined])
    const tray = new electron.Tray('/orivon/app/icon.png')
    expect([tray.setContextMenu(menu), tray.setToolTip('Example'), tray.isDestroyed(), tray.destroy()]).toEqual([undefined, undefined, false, undefined])
    // Each runtime has its own: a fresh one answers Electron's default menu.
    expect(realPage().electron.Menu.getApplicationMenu().items.map((item: { label: string }) => item.label)).toEqual(['File', 'Edit', 'View', 'Window'])
  })

  it('an export no file builds is made from its rows: its listed members answer, a name Electron does not have is undefined', () => {
    const { electron } = realPage()
    expect([electron.crashReporter.start({ submitURL: 'https://example.com/' }), electron.autoUpdater.checkForUpdates()]).toEqual([undefined, undefined])
    expect(electron.powerMonitor.on('suspend', () => {})).toBe(electron.powerMonitor)
    expect(electron.nativeImage.createFromPath('/orivon/app/icon.png').isEmpty()).toBe(true)
    expect(electron.powerMonitor.somethingElse).toBeUndefined()
  })

  it('globalShortcut answers as Electron does for a key it cannot take: register false, the rest quiet, and no member throws', () => {
    const { electron } = realPage()
    const keys = electron.globalShortcut
    let pressed = 0
    expect([typeof keys, typeof keys.register]).toEqual(['object', 'function'])
    expect([keys.register('MediaPlayPause', () => { pressed += 1 }), keys.isRegistered('MediaPlayPause')]).toEqual([false, false])
    expect([keys.registerAll(['MediaNextTrack', 'MediaPreviousTrack'], () => { pressed += 1 }), keys.unregister('MediaPlayPause'), keys.unregisterAll()])
      .toEqual([undefined, undefined, undefined])
    expect([keys.isSuspended(), keys.setSuspended(true)]).toEqual([false, undefined])
    expect(pressed).toBe(0)
    expect(keys.somethingElse).toBeUndefined()
  })

  it('a member no code gives throws by name, or rejects by name where Electron answers a promise, and a member Linux has not reads undefined', async () => {
    const { electron } = realPage()
    const window = new electron.BrowserWindow()
    // `startDrag` is implemented: an icon it cannot load throws Electron's own `Error`.
    expect(() => window.webContents.startDrag({ file: '/x', icon: '' })).toThrow("Failed to load image from path ''")
    // `capturePage` is implemented: a page with nothing to draw rejects with Electron's own `Error`.
    await expect(window.capturePage()).rejects.toThrow('Current display surface not available for capture')
    await expect(window.webContents.printToPDF({})).rejects.toThrow('Failed to print to PDF')
    await expect(window.webContents.printToPDF({ scale: 9 })).rejects.toThrow('scale value must be between 0.1 and 2.0')
    await expect(window.webContents.takeHeapSnapshot('/x')).rejects.toMatchObject({ reason: 'desktop-shell', api: 'webContents.takeHeapSnapshot' })
    await expect(electron.session.defaultSession.loadExtension('/x')).rejects.toThrow('Extension directory not found: /x')
    expect([electron.app.showEmojiPanel, window.addTabbedWindow]).toEqual([undefined, undefined])
    expect([window.neverAMemberOfElectron, electron.app.neverAMemberOfElectron]).toEqual([undefined, undefined])
  })

  it('installs the rewrite of the app\'s own file: addresses in the realm', () => {
    const set = vi.fn()
    class HTMLImageElement { set src (value: string) { set(value) } }
    realPage({ HTMLImageElement })
    new HTMLImageElement().src = 'file:///orivon/app/cover.png'
    expect(set).toHaveBeenCalledWith('/orivon/app/cover.png')
  })

  it('contextBridge exposes on the realm, and ipcRenderer reaches ipcMain there', async () => {
    const { electron, global } = realPage()
    electron.ipcMain.handle('add', (_event: unknown, a: number, b: number) => a + b)
    electron.contextBridge.exposeInMainWorld('api', { add: (a: number, b: number) => electron.ipcRenderer.invoke('add', a, b) })
    await expect((global.api as { add: (a: number, b: number) => Promise<number> }).add(2, 3)).resolves.toBe(5)
  })
})

describe('shell.openExternal', () => {
  it('opens through the open the page had as the runtime was composed, whatever a window-open handler answers', async () => {
    const { electron, realm, tasks } = booted()
    const window = new electron.BrowserWindow()
    const asked: string[] = []
    window.webContents.setWindowOpenHandler(({ url }: { url: string }) => { asked.push(url); return { action: 'deny' } })
    // The page's own call is put to the handler, and denied.
    expect((realm.open as (...args: unknown[]) => unknown)('https://example.com/from-the-page')).toBeNull()
    expect([asked, realm.opened]).toEqual([['https://example.com/from-the-page'], []])

    await electron.shell.openExternal('https://example.com/external')
    expect(asked).toHaveLength(1)
    expect(realm.opened).toEqual([['https://example.com/external', '_blank', 'noopener,noreferrer']])
    await tasks.drain()
  })

  it('does not ask a handler that itself opens the address after an await', async () => {
    const { electron, realm, tasks } = booted()
    const window = new electron.BrowserWindow()
    let asked = 0
    window.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
      asked++
      void Promise.resolve().then(async () => { await electron.shell.openExternal(url) })
      return { action: 'deny' }
    })
    ;(realm.open as (...args: unknown[]) => unknown)('https://example.com/link')
    await tasks.drain()
    expect(asked).toBe(1)
    expect(realm.opened).toEqual([['https://example.com/link', '_blank', 'noopener,noreferrer']])
  })

  it('rejects by name in a realm that has no open', async () => {
    const { electron } = realPage()
    await expect(electron.shell.openExternal('https://example.com/')).rejects.toMatchObject({ name: 'ElectronShimError', api: 'shell.openExternal', reason: 'invalid-usage' })
  })
})

describe('electron.webContents', () => {
  it('lists the tab\'s webContents from the start, finds one by id, and answers the focused one', () => {
    const { electron, realm } = booted()
    const { webContents } = electron
    const [tab] = webContents.getAllWebContents()
    expect(webContents.getAllWebContents()).toHaveLength(1)
    expect(tab.id).toBe(1)
    const window = new electron.BrowserWindow()
    expect(webContents.getAllWebContents()).toEqual([window.webContents])
    expect([webContents.fromId(1), webContents.fromId(7)]).toEqual([tab, undefined])
    expect(webContents.getFocusedWebContents()).toBe(tab)
    realm.page.focused = false
    expect(webContents.getFocusedWebContents()).toBeNull()
    // A frame of no page of the app's is in no webContents.
    expect(webContents.fromFrame({})).toBeUndefined()
  })
})

describe('the modules a tab backs, over the real parts', () => {
  it('in a page with no Node layer session.fetch and net.fetch are the page\'s fetch, and the session\'s protocol is the protocol module', async () => {
    const asked: unknown[] = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron } = realPage({ fetch: async (input: unknown) => { asked.push(input); return 'answer' } })
    await expect(electron.net.fetch('https://example.com/a')).resolves.toBe('answer')
    await expect(electron.session.defaultSession.fetch('file:///orivon/app/static/data.json')).resolves.toBe('answer')
    expect(asked).toEqual(['https://example.com/a', '/orivon/app/static/data.json'])
    expect(electron.session.defaultSession.protocol).toBe(electron.protocol)
    expect(electron.session.fromPartition('persist:other')).not.toBe(electron.session.defaultSession)
  })

  it('a webContents is in the default session, and its zoom is webFrame\'s', () => {
    const { electron, realm } = booted()
    const { webContents } = new electron.BrowserWindow()
    expect(webContents.session).toBe(electron.session.defaultSession)
    expect(webContents.session.getUserAgent()).toBe('FakeBrowser/1.0')
    webContents.setZoomFactor(1.25)
    expect([electron.webFrame.getZoomFactor(), realm.rootStyle.zoom]).toEqual([1.25, '1.25'])
    electron.webFrame.setZoomLevel(0)
    expect([webContents.getZoomFactor(), realm.rootStyle.zoom]).toEqual([1, '1'])
  })

  it('what a row says of a session holds on the composed one: setProxy rejects by name, cookies.set works, a handler and a webRequest listener are taken', async () => {
    const { electron } = realPage()
    const { defaultSession } = electron.session
    await expect(defaultSession.setProxy({ proxyRules: 'socks5://127.0.0.1:9050' })).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'session.setProxy' })
    await expect(defaultSession.cookies.set({ url: 'https://example.com', name: 'a', value: 'b' })).resolves.toBeUndefined()
    await expect(defaultSession.cookies.get({ url: 'https://example.com/x' })).resolves.toMatchObject([{ name: 'a', value: 'b', domain: 'example.com' }])
    expect([defaultSession.setPermissionRequestHandler(() => {}), defaultSession.webRequest.onBeforeSendHeaders({ urls: [] }, () => {})]).toEqual([undefined, undefined])
  })

  describe('the cookies of the session on the composed runtime', () => {
    /** A realm whose runtime carries `http`, `https`, `zlib` and a memory `fs`, as a built app's does. */
    function withNodeLayer (): { electron: ElectronModule, files: Map<string, string>, pageFetches: unknown[][] } {
      // The site's own origin, whose requests stay the page's.
      const location = new URL('http://site.test/index.html') as unknown as Location
      const files = new Map<string, string>()
      const pageFetches: unknown[][] = []
      const modules: Record<string, unknown> = {
        http, https, zlib,
        fs: { promises: {
          readFile: async (path: string) => { const text = files.get(path); if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return text },
          writeFile: async (path: string, text: string) => { files.set(path, text) },
          rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from) },
          mkdir: async () => undefined
        } }
      }
      const { electron, global } = realPage({ fetch: async (...args: unknown[]) => { pageFetches.push(args); return new Response('from the page') }, location })
      // The runtime script writes its slot after the parts are composed, as it does here.
      Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
      return { electron, files, pageFetches }
    }

    it('net.fetch and session.fetch send another origin\'s request by the Node layer, with the cookie that applies, and the site\'s own by the page\'s fetch', async () => {
      const seen: Array<string | undefined> = []
      const server = http.createServer((request, response) => { seen.push(request.headers.cookie); response.end('from the server') })
      await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
      try {
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const { electron, pageFetches } = withNodeLayer()
        await electron.session.defaultSession.cookies.set({ url: origin, name: 'a', value: '1' })
        await expect((await electron.net.fetch(`${origin}/one`)).text()).resolves.toBe('from the server')
        await expect((await electron.session.defaultSession.fetch(`${origin}/two`)).text()).resolves.toBe('from the server')
        await expect((await electron.net.fetch('http://site.test/own')).text()).resolves.toBe('from the page')
        expect([seen, pageFetches]).toEqual([['a=1', 'a=1'], [['http://site.test/own']]])
      } finally { await new Promise<void>((done) => { server.closeAllConnections(); server.close(() => { done() }) }) }
    })

    it('the cookies with an expiry are written under the session data folder, and read back by the next page', async () => {
      const first = withNodeLayer()
      await first.electron.session.defaultSession.cookies.set({ url: 'https://example.com/', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
      await first.electron.session.defaultSession.cookies.set({ url: 'https://example.com/', name: 'visit', value: '2' })
      await first.electron.session.defaultSession.cookies.flushStore()
      expect([...first.files.keys()]).toEqual(['/orivon/app/Network/Cookies.json'])

      const second = withNodeLayer()
      for (const [path, text] of first.files) second.files.set(path, text)
      await expect(second.electron.session.defaultSession.cookies.get()).resolves.toMatchObject([{ name: 'kept' }])
    })

    it('clearStorageData of the composed session empties the store, the file the next page reads included', async () => {
      const first = withNodeLayer()
      const { defaultSession } = first.electron.session
      await defaultSession.cookies.set({ url: 'https://example.com/', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
      await defaultSession.cookies.flushStore()
      await expect(defaultSession.clearStorageData({ storages: ['cookies'] })).resolves.toBeUndefined()
      await defaultSession.cookies.flushStore()
      const second = withNodeLayer()
      for (const [path, text] of first.files) second.files.set(path, text)
      await expect(second.electron.session.defaultSession.cookies.get()).resolves.toEqual([])
    })

    it('a page with no Node layer keeps the cookies in memory and says once that the expiring ones are not kept', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { electron } = realPage()
      const { cookies } = electron.session.defaultSession
      await cookies.set({ url: 'https://example.com/', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
      await cookies.flushStore()
      await cookies.set({ url: 'https://example.com/', name: 'again', value: '2', expirationDate: Date.now() / 1000 + 3600 })
      await cookies.flushStore()
      await expect(cookies.get()).resolves.toHaveLength(2)
      expect(warn.mock.calls.filter(([message]) => String(message).includes('cookies'))).toHaveLength(1)
    })
  })
})

describe('@electron/remote', () => {
  it('getCurrentWindow is the first window, getCurrentWebContents its webContents, getGlobal a global of the realm', () => {
    const tasks = manualTasks()
    const realm = pageWindow()
    const runtime = createElectronRuntime(fakeEnv(tasks, [], { orivon: pageOrivon(), config: CONFIG, global: realm }) as BootEnv, REAL_FACTORIES)
    const remote = runtime.require('@electron/remote') as ElectronModule
    const electron = runtime.require('electron') as ElectronModule
    expect(remote).toBe(electron)
    expect(runtime.require('@electron/remote/renderer')).toBe(electron)
    const main = runtime.require('@electron/remote/main') as { initialize: () => void, enable: (contents: unknown) => void }
    expect([main.initialize(), main.enable({})]).toEqual([undefined, undefined])

    const window = new electron.BrowserWindow({ title: 'main' })
    expect(remote.getCurrentWindow()).toBe(window)
    expect(remote.getCurrentWebContents()).toBe(window.webContents)
    realm.sharedState = { theme: 'dark' }
    expect(remote.getGlobal('sharedState')).toBe(realm.sharedState)
    expect(remote.getGlobal('nothingByThisName')).toBeUndefined()
    expect(electron.remote.getCurrentWindow()).toBe(window)
  })

  it('in a page whose main constructed no window, getCurrentWindow answers the tab as its first window', () => {
    const { electron } = realPage()
    const created: unknown[] = []
    electron.app.on('browser-window-created', (_event: unknown, window: unknown) => { created.push(window) })
    const window = electron.remote.getCurrentWindow()
    expect(window.webContents).toBe(electron.remote.getCurrentWebContents())
    expect(electron.remote.getCurrentWindow()).toBe(window)
    expect(electron.BrowserWindow.getAllWindows()).toEqual([window])
    expect(created).toEqual([window])
  })
})

describe('a page with no boot, over the real parts', () => {
  it('answers its own address from getURL and senderFrame.url until a window loads another', async () => {
    const realm = pageWindow()
    const electron = startPageRuntime(REAL_FACTORIES, createPageHost, { ...realm, orivon: pageOrivon(), setImmediate: (run: () => void) => setImmediate(run) }).require('electron') as ElectronModule
    const contents = electron.remote.getCurrentWebContents()
    expect([contents.getURL(), contents.mainFrame.url, electron.remote.getCurrentWindow().getURL()])
      .toEqual(['https://app.example/index.html', 'https://app.example/index.html', 'https://app.example/index.html'])
    realm.go('#/settings')
    expect(contents.getURL()).toBe('https://app.example/index.html#/settings')
    // The address a window is loaded with replaces it; the page's live hash stays, as after any load.
    void contents.loadURL('app://bundle/index.html')
    expect(contents.getURL()).toBe('app://bundle/index.html#/settings')
  })

  it('a message it sends names its own address as event.senderFrame.url, the address getURL answers', async () => {
    const realm = pageWindow()
    const electron = startPageRuntime(REAL_FACTORIES, createPageHost, { ...realm, orivon: pageOrivon(), setImmediate: (run: () => void) => setImmediate(run) }).require('electron') as ElectronModule
    const heard: string[] = []
    electron.ipcMain.on('where', (event: IpcMainEvent) => { event.returnValue = event.senderFrame.url })
    electron.ipcMain.on('told', (event: IpcMainEvent) => { heard.push(event.senderFrame.url) })
    electron.ipcMain.handle('ask', (event: IpcMainEvent) => event.senderFrame.url)
    const own = 'https://app.example/index.html'
    expect(electron.ipcRenderer.sendSync('where')).toBe(own)
    await expect(electron.ipcRenderer.invoke('ask')).resolves.toBe(own)
    electron.ipcRenderer.send('told')
    await nextTask()
    await nextTask()
    expect(heard).toEqual([own])
  })

  it('a built app\'s webContents answers an empty address until its window is loaded', () => {
    const { electron } = booted()
    expect(electron.webContents.getAllWebContents()[0].getURL()).toBe('')
  })

  it('main and the page are one realm: a send, its reply, an invoke and a sendSync all arrive', async () => {
    const { electron, reported } = realPage()
    const { ipcMain, ipcRenderer } = electron
    const heard: string[] = []
    ipcMain.on('ping', (event: IpcMainEvent, n: number) => { event.reply('pong', n + 1) })
    ipcMain.on('now', (event: IpcMainEvent) => { event.returnValue = 'at once' })
    ipcMain.handle('double', (_event: unknown, n: number) => n * 2)
    ipcRenderer.on('pong', (_event: unknown, n: number) => { heard.push(`pong ${String(n)}`) })
    ipcRenderer.send('ping', 1)
    expect(ipcRenderer.sendSync('now')).toBe('at once')
    await expect(ipcRenderer.invoke('double', 21)).resolves.toBe(42)
    await nextTask()
    await nextTask()
    expect(heard).toEqual(['pong 2'])
    expect(reported).toEqual([])
  })

  it('webContents.session and zoom read what other files add to the realm\'s electron module, with no boot as with one', () => {
    const defaultSession = { name: 'default' }
    let factor = 1
    const webFrame = { getZoomFactor: () => factor, setZoomFactor: (value: number) => { factor = value } }
    const factories = { ...REAL_FACTORIES, modules: [...REAL_FACTORIES.modules, () => ({ session: { defaultSession }, webFrame })] }
    const realm = pageWindow()
    const global = { ...realm, orivon: pageOrivon() }
    const electron = startPageRuntime(factories, createPageHost, global).require('electron') as ElectronModule
    const contents = electron.remote.getCurrentWebContents()
    expect(contents.session).toBe(defaultSession)
    contents.setZoomFactor(1.25)
    expect([factor, contents.getZoomFactor(), realm.rootStyle.zoom]).toEqual([1.25, 1.25, undefined])
  })
})
