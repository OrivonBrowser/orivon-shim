// The window model over fakes of its neighbours: the first window is the tab, a later one needs a page of its own.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWindowModel } from '../browser-window.js'
import { contextBridgeModule } from '../context-bridge.js'
import { createIpcBus } from '../ipc.js'
import { createElectronRuntime, type ElectronModule } from '../runtime.js'
import { LOAD_EVENTS, RUNTIME_GLOBAL, type BootConfig, type BootEnv, type IpcMainEvent, type PageHost } from '../seams.js'
import { FAKE_FACTORIES, composeParts, fakeAppCore, fakeEnv, fakeIpcBus, fakePageHost, manualTasks } from './support/seam-fakes.js'
import { fakeWindow } from './support/fake-window.js'

const APP = '/orivon/app/.orivon/install/app'
const ONE_PAGE: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.1a2b.js',
  main: { url: 'orivon-electron/main.3c4d.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.5e6f.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/dist`
}
const THREE_PAGES: BootConfig = { ...ONE_PAGE, pages: [...ONE_PAGE.pages, { path: 'static/worker.html', hidden: true }, { path: 'about.html', hidden: true }] }

function make (given: { config?: BootConfig | null, page?: PageHost } = {}) {
  const tasks = manualTasks()
  const log: string[] = []
  const realm = fakeWindow()
  const env = fakeEnv(tasks, log, { global: realm, config: given.config === undefined ? ONE_PAGE : given.config, ...(given.page === undefined ? {} : { page: given.page }) })
  const ipc = fakeIpcBus(env)
  const app = fakeAppCore(env)
  const windows = createWindowModel({ ...env, ipc, app })
  return { tasks, log, realm, env, ipc, app, windows, BrowserWindow: windows.BrowserWindow }
}

afterEach(() => { vi.restoreAllMocks() })

describe('the window model in the reference run of tests/seams.test.ts', () => {
  it.each([['a fake of the IPC bus', fakeIpcBus], ['the IPC bus itself', createIpcBus]])('gives the same order beside %s: main, ready, the window, one task, preload, scripts, the replayed events', async (_name, ipc) => {
    const tasks = manualTasks()
    const log: string[] = []
    const parts = composeParts(fakeEnv(tasks, log, { config: ONE_PAGE, global: fakeWindow() }), { ...FAKE_FACTORIES, ipc, windows: createWindowModel })
    const { app } = parts.app
    const { ipcMain } = parts.ipc
    const { ipcRenderer, BrowserWindow } = parts.windows

    const events: IpcMainEvent[] = []
    app.on('browser-window-created', (_event: unknown, window: { id: number }) => { log.push(`app: browser-window-created ${String(window.id)}`) })
    app.on('ready', () => { log.push('app: ready') })
    ipcMain.on('hello', (event: IpcMainEvent, name: string) => { events.push(event); log.push(`main: hello ${name}`); event.reply('welcome', name) })
    void app.whenReady().then(() => {
      log.push('main: whenReady')
      const window = new BrowserWindow({ backgroundColor: '#123456' })
      void window.loadURL('app://bundle/index.html').then(() => { log.push('main: loadURL resolved') })
      for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : window.webContents).once(event, () => { log.push(`${on}: ${event}`) })
      window.webContents.send('early', 1)
    })
    ipcRenderer.on('early', (_event: unknown, value: number) => { log.push(`renderer: early ${String(value)}`) })
    ipcRenderer.on('welcome', (_event: unknown, name: string) => { log.push(`renderer: welcome ${name}`) })

    await parts.app.load()
    parts.app.ready()
    await tasks.drain()

    expect(log).toEqual([
      'app: ready',
      'main: whenReady',
      'page: paint #123456',
      'app: browser-window-created 1',
      'webContents: did-start-loading',
      'page: preload',
      'page: scripts',
      'page: DOMContentLoaded',
      'webContents: dom-ready',
      'renderer: early 1',
      'window: ready-to-show',
      'page: load',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'main: loadURL resolved'
    ])
    expect(parts.page.held).toBe(false)

    log.length = 0
    ipcRenderer.send('hello', 'page')
    await tasks.drain()
    expect(log).toEqual(['main: hello page', 'renderer: welcome page'])
    expect(events[0]?.sender).toBe(parts.windows.tab)
    expect(events[0]?.senderFrame.url).toBe('app://bundle/index.html')
    expect(parts.windows.all()).toHaveLength(1)
    expect(() => new BrowserWindow({})).toThrow(expect.objectContaining({ name: 'ElectronShimError' }))
  })

  it('is electron.BrowserWindow in the composed runtime, whose other exports its webContents reads at each use', async () => {
    const tasks = manualTasks()
    const realm = fakeWindow()
    const env = fakeEnv(tasks, [], { config: ONE_PAGE, global: realm }) as BootEnv & { reported: unknown[] }
    const defaultSession = { name: 'default' }
    const runtime = createElectronRuntime(env, { ipc: createIpcBus, app: fakeAppCore, windows: createWindowModel, modules: [contextBridgeModule, () => ({ session: { defaultSession } })] })
    const electron = runtime.require('electron') as ElectronModule
    const window = new electron.BrowserWindow({ show: false })
    expect([window.webContents, electron.BrowserWindow.getAllWindows()]).toEqual([runtime.parts.windows.tab, [window]])

    // Until the boot has written the runtime beside the env, the page has no session to answer.
    expect(() => window.webContents.session.clearCache()).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'webContents.session.clearCache' }))
    realm[RUNTIME_GLOBAL] = { env, runtime }
    expect(window.webContents.session).toBe(defaultSession)
    window.webContents.setZoomFactor(1.25)
    expect(realm.rootStyle.zoom).toBe('1.25')

    // What the page sends is heard on the webContents itself, which the bus emits on, then on ipcMain.
    const heard: string[] = []
    window.webContents.on('ipc-message', (_event: unknown, channel: string, text: string) => { heard.push(`webContents ${channel} ${text}`) })
    electron.ipcMain.on('note', (event: IpcMainEvent, text: string) => { heard.push(`ipcMain ${text} from ${event.senderFrame.url}`) })
    electron.contextBridge.exposeInMainWorld('api', { note: (text: string) => { electron.ipcRenderer.send('note', text) } })
    await Promise.all([window.loadFile('index.html', { hash: '/home' }), tasks.drain()])
    ;(realm.api as { note: (text: string) => void }).note('from the page')
    await tasks.drain()
    expect(heard).toEqual(['webContents note from the page', `ipcMain from the page from file://${APP}/index.html#/home`])
  })
})

describe('the first BrowserWindow', () => {
  it('is the tab: it wraps the tab\'s webContents, which exists before any window does', () => {
    const { windows, BrowserWindow } = make()
    expect([windows.all(), windows.tab.id, typeof windows.ipcRenderer.send]).toEqual([[], 1, 'function'])
    const window = new BrowserWindow({ width: 640, height: 480, webPreferences: { preload: `${APP}/preload.js` } })
    expect([window.id, window.webContents, windows.all()]).toEqual([1, windows.tab, [window]])
  })

  it('tells the app of itself before the constructor returns', () => {
    const { app, BrowserWindow } = make()
    const created: unknown[] = []
    app.app.on('browser-window-created', (_event: unknown, window: unknown) => { created.push(window) })
    class MainWindow extends BrowserWindow {
      readonly seenAtConstruction = created.length
    }
    const window = new MainWindow()
    expect([created, window.seenAtConstruction, window instanceof BrowserWindow, BrowserWindow.getAllWindows()]).toEqual([[window], 1, true, [window]])
  })

  it('paints backgroundColor while the page is held, as an option and as a method', () => {
    const { log, BrowserWindow } = make()
    const window = new BrowserWindow({ backgroundColor: '#ffffff' })
    window.setBackgroundColor('#000000')
    expect(log).toEqual(['page: paint #ffffff', 'page: paint #000000'])
  })

  it('created hidden, shows on show(): an event and no more', async () => {
    const { tasks, BrowserWindow } = make()
    const window = new BrowserWindow({ show: false })
    const order: string[] = []
    window.on('show', () => { order.push('show') })
    window.once('ready-to-show', () => { order.push(`ready-to-show visible=${String(window.isVisible())}`); window.show(); order.push(`shown visible=${String(window.isVisible())}`) })
    void window.loadFile('index.html')
    await tasks.drain()
    window.show()
    expect(order).toEqual(['ready-to-show visible=false', 'show', 'shown visible=true'])
    expect(window.webContents.getURL()).toBe(`file://${APP}/index.html`)
  })

  it('answers what the document knows: visible, focused, full screen, the size, the title', () => {
    const { realm, BrowserWindow } = make()
    const window = new BrowserWindow()
    expect([window.isVisible(), window.isFocused(), window.isFullScreen(), window.isMaximized(), window.isMinimized(), window.isDestroyed()]).toEqual([true, true, false, false, false, false])
    realm.page = { ...realm.page, focused: false, visibility: 'hidden', fullscreen: true }
    realm.outerWidth = 1920
    realm.outerHeight = 1080
    expect([window.isVisible(), window.isFocused(), window.isFullScreen(), window.isMaximized()]).toEqual([false, false, true, true])

    expect(window.getBounds()).toEqual({ x: 40, y: 30, width: 800, height: 600 })
    expect(window.getContentBounds()).toEqual({ x: 40, y: 30, width: 800, height: 600 })
    expect([window.getSize(), window.getPosition()]).toEqual([[800, 600], [40, 30]])

    expect(window.getTitle()).toBe('Fake page')
    window.setTitle('Renamed')
    expect([realm.page.title, window.getTitle(), window.webContents.getTitle()]).toEqual(['Renamed', 'Renamed', 'Renamed'])
    window.focus()
    expect(realm.counts.focus).toBe(1)
  })

  it('forwards send, loadURL, loadFile, getURL, reload and the DevTools four to its webContents', async () => {
    const { tasks, realm, windows, BrowserWindow } = make()
    const window = new BrowserWindow()
    const heard: unknown[] = []
    windows.ipcRenderer.on('note', (_event: unknown, text: string) => { heard.push(text) })
    window.send('note', 'through the window')
    await Promise.all([window.loadURL('app://bundle/index.html'), tasks.drain()])
    expect(heard).toEqual(['through the window'])
    expect([window.getURL(), windows.tab.getURL()]).toEqual(['app://bundle/index.html', 'app://bundle/index.html'])
    window.reload()
    expect(realm.counts.reload).toBe(1)
    expect([window.openDevTools(), window.closeDevTools(), window.toggleDevTools(), window.isDevToolsOpened()]).toEqual([undefined, undefined, undefined, false])
  })

  it('never closes: close() and destroy() do nothing, and close and closed never fire', () => {
    const { BrowserWindow } = make()
    const window = new BrowserWindow()
    const fired: string[] = []
    window.on('close', () => { fired.push('close') }).on('closed', () => { fired.push('closed') })
    window.close()
    window.destroy()
    expect([fired, window.isDestroyed(), BrowserWindow.getAllWindows()]).toEqual([[], false, [window]])
  })

  it('is found by the statics: every window, the focused one, by webContents, by id', () => {
    const { realm, windows, BrowserWindow } = make()
    expect([BrowserWindow.getAllWindows(), BrowserWindow.getFocusedWindow(), BrowserWindow.fromWebContents(windows.tab), BrowserWindow.fromId(1)]).toEqual([[], null, null, null])
    const window = new BrowserWindow()
    expect(BrowserWindow.getAllWindows()).not.toBe(windows.all())
    expect([BrowserWindow.getAllWindows(), BrowserWindow.getFocusedWindow(), BrowserWindow.fromWebContents(windows.tab), BrowserWindow.fromId(1), BrowserWindow.fromId(2)]).toEqual([[window], window, window, window, null])
    realm.page.focused = false
    expect(BrowserWindow.getFocusedWindow()).toBeNull()
  })

  it('is the tab whatever address it loads, and its webContents loads without it', async () => {
    const withWindow = make({ config: THREE_PAGES })
    const window = new withWindow.BrowserWindow()
    await Promise.all([window.loadURL(`file://${APP}/static/worker.html`), withWindow.tasks.drain()])
    expect(withWindow.env.page.held).toBe(false)

    const alone = make()
    await Promise.all([alone.windows.tab.loadURL('app://bundle/index.html'), alone.tasks.drain()])
    expect([alone.env.page.held, alone.windows.all()]).toEqual([false, []])
  })
})

describe('a second BrowserWindow, with one page', () => {
  it('throws by name, saying which window it was and that a tab is one window', () => {
    for (const config of [ONE_PAGE, null]) {
      const { windows, app, BrowserWindow } = make({ config })
      const created: unknown[] = []
      app.app.on('browser-window-created', (_event: unknown, window: unknown) => { created.push(window) })
      const first = new BrowserWindow({ title: 'Main' })
      let thrown: { name?: string, reason?: string, api?: string, message?: string } = {}
      try { void new BrowserWindow({ title: 'Preferences' }) } catch (error) { thrown = error as typeof thrown }
      expect([thrown.name, thrown.reason, thrown.api]).toEqual(['ElectronShimError', 'desktop-shell', 'BrowserWindow'])
      expect(thrown.message).toContain('window 2')
      expect(thrown.message).toContain("'Preferences'")
      expect(thrown.message).toContain('a tab is one window')
      expect([windows.all(), created]).toEqual([[first], [first]])
      expect(() => new BrowserWindow()).toThrow('window 2 (no title)')
    }
  })
})

describe('a later BrowserWindow, with several pages', () => {
  it('is matched to its page when it loads, and an address that is no listed page is refused there, naming both', async () => {
    const { tasks, env, windows, BrowserWindow } = make({ config: THREE_PAGES })
    const main = new BrowserWindow()
    const worker = new BrowserWindow({ show: false, title: 'Worker' })
    expect([worker.id, worker.webContents.id, worker.webContents === windows.tab, windows.all()]).toEqual([2, 2, false, [main, worker]])

    for (const address of ['app://bundle/missing.html', `file://${APP}/index.html`]) {
      const refused = await worker.loadURL(address).then(() => undefined, (error: unknown) => error as { name: string, reason: string, message: string })
      expect([refused?.name, refused?.reason]).toEqual(['ElectronShimError', 'desktop-shell'])
      expect(refused?.message).toContain('window 2')
      expect(refused?.message).toContain(address)
      expect(refused?.message).toContain('static/worker.html, about.html')
    }
    expect([worker.webContents.getURL(), worker.webContents.isLoading()]).toEqual(['', false])
    await tasks.drain()
    expect(env.page.held).toBe(true)
  })

  it('loads in the frame that joins for its page: the load events, its messages, its title and its hash are the frame\'s', async () => {
    const { tasks, log, ipc, env, windows, BrowserWindow } = make({ config: THREE_PAGES })
    void new BrowserWindow()
    const worker = new BrowserWindow({ show: false })
    for (const { on, event } of LOAD_EVENTS) (on === 'window' ? worker : worker.webContents).on(event, () => { log.push(`${on}: ${event}`) })
    const done = worker.loadFile('static/worker.html').then(() => { log.push('resolved') })
    worker.webContents.send('job', { n: 1 })
    await tasks.drain()
    expect(log).toEqual(['webContents: did-start-loading'])
    expect([worker.webContents.getURL(), worker.webContents.getTitle(), worker.isVisible(), worker.isFocused()]).toEqual([`file://${APP}/static/worker.html`, '', false, false])

    const cloned: unknown[] = []
    const frame = Object.assign(fakeWindow('https://app.example/static/worker.html'), {
      structuredClone: <T>(value: T): T => { cloned.push(value); return structuredClone(value) }
    })
    frame.page = { ...frame.page, title: 'Worker page', focused: false }
    const seat = windows.adopt({ global: frame, page: fakePageHost(tasks, log) })
    expect(seat.window).toBe(worker)
    seat.ipcRenderer.on('job', (_event: unknown, job: { n: number }) => { log.push(`frame: job ${String(job.n)}`) })
    await tasks.drain()
    await done
    expect(log).toEqual([
      'webContents: did-start-loading',
      'page: preload',
      'page: scripts',
      'page: DOMContentLoaded',
      'webContents: dom-ready',
      'frame: job 1',
      'window: ready-to-show',
      'page: load',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'resolved'
    ])
    expect(cloned).toEqual([{ n: 1 }])
    expect(env.page.held).toBe(true)

    const senders: unknown[] = []
    ipc.ipcMain.on('done', (event: IpcMainEvent) => { senders.push(event.sender, event.senderFrame.url) })
    seat.ipcRenderer.send('done')
    frame.go('#/busy')
    await tasks.drain()
    expect(senders).toEqual([worker.webContents, `file://${APP}/static/worker.html#/busy`])
    expect([worker.webContents.getTitle(), worker.getTitle(), worker.isVisible()]).toEqual(['Worker page', 'Worker page', false])
    worker.show()
    expect(worker.isVisible()).toBe(false)
  })

  it('refuses a frame no window is waiting for', () => {
    const { tasks, windows, BrowserWindow } = make({ config: THREE_PAGES })
    void new BrowserWindow()
    const about = new BrowserWindow()
    void about.loadURL('app://bundle/about.html')
    const stray = fakeWindow('https://app.example/static/worker.html')
    expect(() => windows.adopt({ global: stray, page: fakePageHost(tasks) })).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'BrowserWindow' }))
    expect(() => windows.adopt({ global: stray, page: fakePageHost(tasks) })).toThrow('/static/worker.html')
    expect(windows.adopt({ global: fakeWindow('https://app.example/about.html'), page: fakePageHost(tasks) }).window).toBe(about)
  })
})
