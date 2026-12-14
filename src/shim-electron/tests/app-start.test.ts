// A desktop app's main process from its first import to its first window: the calls real apps make as they start, in
// the order they make them, against the runtime of a built app over the real parts. Each must answer: one that threw
// would stop the app before it drew anything. The few a tab cannot do refuse by name, and the app goes on.

import { describe, expect, it } from 'vitest'
import { REAL_FACTORIES } from '../factories.js'
import { createElectronRuntime, type ElectronModule } from '../runtime.js'
import type { BootConfig, BootEnv } from '../seams.js'
import { fakeWindow } from './support/fake-window.js'
import { pageOrivon } from './support/real-page.js'
import { fakeEnv, manualTasks } from './support/seam-fakes.js'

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

const never = (name: string) => (): void => { throw new Error(`${name} fired, and nothing in a tab fires it`) }

/** The runtime as the boot leaves it for main: composed over a held page, with the app's manifest fetched. */
async function booted () {
  const tasks = manualTasks()
  const realm = fakeWindow('https://app.example/index.html')
  Object.assign(realm.document as object, { addEventListener: () => {}, removeEventListener: () => {} })
  const seed = fakeEnv(tasks, [], { orivon: pageOrivon(), config: CONFIG, global: realm })
  const runtime = createElectronRuntime(seed as BootEnv, REAL_FACTORIES)
  await runtime.parts.app.load()
  return { runtime, realm, tasks, reported: seed.reported }
}

describe('the start of a desktop app\'s main process', () => {
  it('answers every call, in order, from the imports to the first window', async () => {
    const { runtime, realm, tasks, reported } = await booted()
    const order: string[] = []

    // The imports: every export name is there, whichever specifier names the module.
    const electron = runtime.require('electron') as ElectronModule
    const { app, BrowserWindow, Menu, Tray, crashReporter, ipcMain, nativeTheme, net, powerMonitor, protocol, screen, session, WebContentsView } = electron
    expect(runtime.require('electron/main')).toBe(electron)
    expect((runtime.require('electron/renderer') as ElectronModule).ipcRenderer).toBe(electron.ipcRenderer)
    expect([typeof net.fetch, typeof WebContentsView, typeof ipcMain.handle]).toEqual(['function', 'function', 'function'])

    // The top of main, before the app is ready.
    expect(app.isReady()).toBe(false)
    expect(crashReporter.start({ submitURL: 'https://example.com/crashes' })).toBeUndefined()
    app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
    expect([app.commandLine.getSwitchValue('proxy-server'), app.commandLine.getSwitchValue('autoplay-policy')]).toEqual(['', 'no-user-gesture-required'])
    app.setAppLogsPath()
    app.setAppUserModelId('com.example.app')
    app.userAgentFallback = 'Example/1.0'
    expect([app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'), app.getPath('temp')])
      .toEqual(['/orivon/app', '/orivon/app/Documents', '/orivon/app/Downloads', '/orivon/app/tmp'])
    expect([app.requestSingleInstanceLock(), app.isPackaged, app.getName(), app.getVersion(), app.getSystemLocale()]).toEqual([true, true, 'Example App', '1.2.3', 'en-US'])
    expect(app.setAsDefaultProtocolClient('example')).toBe(false)
    expect(protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])).toBeUndefined()
    app.on('browser-window-created', () => { order.push('browser-window-created') })
    app.on('second-instance', never('second-instance'))
    app.on('window-all-closed', never('window-all-closed'))
    app.on('before-quit', never('before-quit'))
    app.once('settings-loaded', () => { order.push('the app\'s own event') })
    app.emit('settings-loaded')
    expect(powerMonitor.on('suspend', never('suspend'))).toBe(powerMonitor)
    nativeTheme.on('updated', () => { order.push('updated') })
    expect([nativeTheme.shouldUseDarkColors, nativeTheme.themeSource]).toEqual([false, 'system'])

    let window: any
    let loaded: Promise<void> | undefined
    app.on('ready', () => { order.push('ready') })
    const ready = app.whenReady().then(async () => {
      // The session, as an app sets it up once.
      const { defaultSession } = session
      expect([defaultSession.setPermissionRequestHandler(() => {}), defaultSession.setPermissionCheckHandler(() => true)]).toEqual([undefined, undefined])
      defaultSession.on('file-system-access-restricted', never('file-system-access-restricted'))
      expect(defaultSession.getUserAgent()).toBe('FakeBrowser/1.0')
      defaultSession.setUserAgent('Example/2.0')
      for (const name of ['consent', 'region', 'theme']) {
        await expect(defaultSession.cookies.set({ url: 'https://example.com', name, value: '1', sameSite: 'no_restriction' })).resolves.toBeUndefined()
      }
      await expect(defaultSession.cookies.get({ url: 'https://example.com/' })).resolves.toHaveLength(3)
      defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://*.example.com/*'] }, never('onBeforeSendHeaders'))
      defaultSession.webRequest.onHeadersReceived(never('onHeadersReceived'))
      defaultSession.webRequest.onBeforeRequest({ urls: ['https://example.com/*'] }, never('onBeforeRequest'))
      expect(protocol.handle('app', never('the scheme handler'))).toBeUndefined()

      // The first window.
      const [display] = screen.getAllDisplays()
      expect([screen.getAllDisplays().length, screen.getPrimaryDisplay().id, screen.getDisplayMatching({ x: 0, y: 0, width: 800, height: 600 }).id, typeof display.workAreaSize.width]).toEqual([1, 1, 1, 'number'])
      window = new BrowserWindow({ show: false, width: 1200, height: 800, backgroundColor: '#212121', autoHideMenuBar: true, webPreferences: { preload: `${APP}/preload.js` } })
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      for (const event of ['minimize', 'maximize', 'unmaximize', 'enter-html-full-screen', 'leave-html-full-screen', 'enter-full-screen', 'close', 'closed']) window.on(event, never(event))
      window.once('ready-to-show', () => { order.push('ready-to-show'); window.show() })
      window.on('show', () => { order.push('show') })
      for (const event of ['did-start-loading', 'dom-ready', 'did-finish-load']) window.webContents.on(event, () => { order.push(event) })
      expect([window.maximize(), window.setMenuBarVisibility(false), window.setFullScreen(false), window.isMaximized(), window.isFullScreen(), window.isMinimized()])
        .toEqual([undefined, undefined, undefined, false, false, false])
      expect(window.getNormalBounds()).toEqual({ x: 0, y: 0, width: 0, height: 0 })
      expect([window.webContents.setAudioMuted(true), window.webContents.isDevToolsOpened(), window.webContents.openDevTools(), window.webContents.navigationHistory.canGoBack()])
        .toEqual([undefined, false, undefined, false])
      loaded = window.loadURL('app://bundle/index.html')
      expect(window.webContents.getURL()).toBe('app://bundle/index.html')

      // The menu and the tray: built and kept, never shown.
      const menu = Menu.buildFromTemplate([
        { label: 'File', submenu: [{ label: 'New Window', accelerator: 'CmdOrCtrl+N', click: never('a menu click') }, { type: 'separator' }, { role: 'quit' }] },
        { label: 'View', submenu: [{ label: 'Full Screen', type: 'checkbox', checked: false }] }
      ])
      Menu.setApplicationMenu(menu)
      const fullScreen = Menu.getApplicationMenu().items[1].submenu.items.find((item: { label: string }) => item.label === 'Full Screen')
      fullScreen.checked = true
      const tray = new Tray(`${APP}/icon.png`)
      tray.on('click', never('a tray click'))
      expect([tray.setToolTip('Example'), tray.setContextMenu(menu), tray.setIgnoreDoubleClickEvents(true)]).toEqual([undefined, undefined, undefined])
    })
    runtime.parts.app.ready()
    await tasks.drain()
    await ready
    await tasks.drain()
    await loaded

    expect(order).toEqual(['the app\'s own event', 'ready', 'browser-window-created', 'did-start-loading', 'dom-ready', 'ready-to-show', 'show', 'did-finish-load'])
    expect(Menu.getApplicationMenu().items[1].submenu.items[0].checked).toBe(true)

    // The page, at every start: its locale, and the zoom it kept.
    expect(app.getSystemLocale()).toBe('en-US')
    electron.webFrame.setZoomFactor(1.1)
    expect([realm.rootStyle.zoom, window.webContents.getZoomFactor()]).toEqual(['1.1', 1.1])

    // What a running app asks of its window later.
    expect([window.minimize(), window.restore(), window.close(), window.isDestroyed(), app.quit()]).toEqual([undefined, undefined, undefined, false, undefined])
    expect(reported).toEqual([])
  })

  it('refuses by name what a tab cannot do, and nothing else of a start', async () => {
    const { runtime, tasks, reported } = await booted()
    const { session, net, shell, WebContentsView, BrowserWindow } = runtime.require('electron') as ElectronModule
    runtime.parts.app.ready()
    const named = (api: string): object => ({ name: 'ElectronShimError', api, message: expect.stringContaining(api) })
    await expect(session.defaultSession.setProxy({ proxyRules: 'socks5://127.0.0.1:9050' })).rejects.toMatchObject(named('session.setProxy'))
    await expect(session.defaultSession.clearCache()).rejects.toMatchObject(named('session.clearCache'))
    expect(() => net.request('https://example.com/')).toThrow(expect.objectContaining(named('net.request')))
    expect(() => new WebContentsView()).toThrow(expect.objectContaining(named('WebContentsView')))
    expect(() => shell.showItemInFolder('/orivon/app/file.txt')).toThrow(expect.objectContaining(named('shell.showItemInFolder')))
    expect(new BrowserWindow().id).toBe(1)
    expect(() => new BrowserWindow({ title: 'Settings' })).toThrow(expect.objectContaining({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'BrowserWindow' }))
    await tasks.drain()
    expect(reported).toEqual([])
  })
})
