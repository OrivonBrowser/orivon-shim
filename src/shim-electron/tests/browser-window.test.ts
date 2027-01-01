// The window model over fakes of its neighbours: the first window is the tab, a later one loads a listed page and is
// given a frame for it. `one-page-windows.test.ts` runs two windows of one page.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWindowModel } from '../browser-window.js'
import { contextBridgeModule } from '../context-bridge.js'
import { FRAME_MARK } from '../hidden-frame.js'
import { createIpcBus } from '../ipc.js'
import { createElectronRuntime, type ElectronModule } from '../runtime.js'
import { LOAD_EVENTS, type BootConfig, type BootEnv, type FrameJoin, type IpcMainEvent, type PageHost } from '../seams.js'
import { FAKE_FACTORIES, composeParts, fakeAppCore, fakeEnv, fakeIpcBus, fakePageHost, manualTasks } from './support/seam-fakes.js'
import { fakeWindow, type FakeWindow } from './support/fake-window.js'

const APP = '/orivon/app/.orivon/install/app'
const ONE_PAGE: BootConfig = {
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
  mainDirname: `${APP}/dist`
}
const THREE_PAGES: BootConfig = { ...ONE_PAGE, pages: [...ONE_PAGE.pages, { path: 'static/worker.html', hidden: true, require: false }, { path: 'about.html', hidden: true, require: false }] }

/** The `iframe` a fake page makes: what it was given, and the listeners it was handed. */
interface FakeFrame {
  readonly attributes: Record<string, string>
  readonly style: { cssText: string }
  readonly listeners: Record<string, () => void>
  setAttribute: (name: string, value: string) => void
  addEventListener: (type: string, listener: () => void) => void
  contentWindow?: { location: { href: string } }
}

/** Gives a fake page what a hidden frame is made with, and answers every frame added to its root element, in order. */
function frameable (realm: FakeWindow): FakeFrame[] {
  const added: FakeFrame[] = []
  const document = realm.document as unknown as { createElement: (tag: string) => unknown, documentElement: { appendChild?: (frame: FakeFrame) => void } }
  const createElement = document.createElement
  document.createElement = (tag) => {
    if (tag !== 'iframe') return createElement(tag)
    const frame: FakeFrame = {
      attributes: {},
      style: { cssText: '' },
      listeners: {},
      setAttribute: (name, value) => { frame.attributes[name] = value },
      addEventListener: (type, listener) => { frame.listeners[type] = listener }
    }
    return frame
  }
  document.documentElement.appendChild = (frame) => { added.push(frame) }
  return added
}

function make (given: { config?: BootConfig | null, page?: PageHost } = {}) {
  const tasks = manualTasks()
  const log: string[] = []
  const realm = fakeWindow()
  const frames = frameable(realm)
  const env = fakeEnv(tasks, log, { global: realm, config: given.config === undefined ? ONE_PAGE : given.config, ...(given.page === undefined ? {} : { page: given.page }) })
  const ipc = fakeIpcBus(env)
  const app = fakeAppCore(env)
  const windows = createWindowModel({ ...env, ipc, app })
  return { tasks, log, realm, frames, env, ipc, app, windows, BrowserWindow: windows.BrowserWindow }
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
    // An address that is no page the app lists: a later window's load is refused, by name.
    await expect(new BrowserWindow({ show: false }).loadURL('app://bundle/missing.html')).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell' })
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

    // The session another file adds to `electron` reaches the page's webContents through the env, with no global.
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
  it('keeps the options of each window on its webContents, by which an app of Electron 11 and before tells its windows apart', () => {
    const { BrowserWindow } = make({ config: THREE_PAGES })
    const main = new BrowserWindow({ title: 'main' })
    const hidden = new BrowserWindow({ title: 'hidden', show: false })
    const titleOf = (window: unknown): unknown => (window as { webContents: { browserWindowOptions: { title: string } } }).webContents.browserWindowOptions.title
    expect([titleOf(main), titleOf(hidden)]).toEqual(['main', 'hidden'])
    expect(Object.keys(main.webContents)).not.toContain('browserWindowOptions')
  })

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

  it('a first window made with show: false has the size it was made with until it is shown, as a hidden window has', () => {
    const { BrowserWindow } = make()
    const window = new BrowserWindow({ show: false, width: 400, height: 300 })
    expect([window.getContentSize(), window.getSize(), window.getBounds()]).toEqual([[400, 300], [400, 300], { x: 40, y: 30, width: 400, height: 300 }])
    window.show()
    expect(window.getContentSize()).toEqual([800, 600])
    const { BrowserWindow: other } = make()
    expect(new other({ show: false }).getContentSize()).toEqual([800, 600])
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
    // A tab has no frame: the content size is the page's inner size, as the size is.
    expect(window.getContentSize()).toEqual([800, 600])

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

  it('closes: close() asks, closed fires, and the window is gone', () => {
    const { BrowserWindow } = make()
    const window = new BrowserWindow()
    const fired: string[] = []
    window.on('close', () => { fired.push('close') }).on('closed', () => { fired.push('closed') })
    window.close()
    window.destroy()
    expect([fired, window.isDestroyed(), BrowserWindow.getAllWindows()]).toEqual([['close', 'closed'], true, []])
  })

  it('then refuses its methods and its webContents\' methods, as Electron does', () => {
    const { BrowserWindow } = make()
    const window = new BrowserWindow()
    const contents = window.webContents
    let destroyed = 0
    contents.on('destroyed', () => { destroyed++ })
    window.destroy()
    const gone = new TypeError('Object has been destroyed')
    expect(() => contents.send('note')).toThrow(gone)
    expect(() => contents.executeJavaScript('1')).toThrow(gone)
    for (const call of [() => window.send('note'), () => window.getTitle(), () => window.show(), () => window.close()]) expect(call).toThrow(gone)
    expect(() => window.destroy()).not.toThrow()
    expect([window.isDestroyed(), contents.isDestroyed(), destroyed]).toEqual([true, true, 1])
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
    await Promise.all([window.loadURL(`file://${APP}/index.html`), withWindow.tasks.drain()])
    expect(withWindow.env.page.held).toBe(false)

    const alone = make()
    await Promise.all([alone.windows.tab.loadURL('app://bundle/index.html'), alone.tasks.drain()])
    expect([alone.env.page.held, alone.windows.all()]).toEqual([false, []])
  })
})

describe('a second BrowserWindow, with no page for it', () => {
  it('is constructed and listed, and refuses by name the load of an address the app lists no page for', async () => {
    for (const config of [ONE_PAGE, null]) {
      const { windows, app, BrowserWindow } = make({ config })
      const created: unknown[] = []
      app.app.on('browser-window-created', (_event: unknown, window: unknown) => { created.push(window) })
      const first = new BrowserWindow({ title: 'Main' })
      const second = new BrowserWindow({ title: 'Preferences' })
      expect([windows.all(), created]).toEqual([[first, second], [first, second]])
      const refused = await second.loadURL('app://bundle/preferences.html').then(() => undefined, (error: unknown) => error as { name: string, reason: string, message: string })
      expect([refused?.name, refused?.reason]).toEqual(['ElectronShimError', 'desktop-shell'])
      expect(refused?.message).toContain('window 2')
      expect(refused?.message).toContain(config === null ? 'this app lists no pages' : 'none of the pages this app lists (index.html)')
      expect(second.isVisible()).toBe(false)
    }
  })
})

describe('a later BrowserWindow, with several pages', () => {
  it('is matched to its page when it loads, and an address that is no listed page is refused there, naming both', async () => {
    const { tasks, env, frames, windows, BrowserWindow } = make({ config: THREE_PAGES })
    const main = new BrowserWindow()
    const worker = new BrowserWindow({ show: false, title: 'Worker' })
    expect([worker.id, worker.webContents.id, worker.webContents === windows.tab, windows.all()]).toEqual([2, 2, false, [main, worker]])

    for (const address of ['app://bundle/missing.html', `file://${APP}/index.htm`]) {
      const refused = await worker.loadURL(address).then(() => undefined, (error: unknown) => error as { name: string, reason: string, message: string })
      expect([refused?.name, refused?.reason]).toEqual(['ElectronShimError', 'desktop-shell'])
      expect(refused?.message).toContain('window 2')
      expect(refused?.message).toContain(address)
      expect(refused?.message).toContain('(index.html, static/worker.html, about.html)')
    }
    expect([worker.webContents.getURL(), worker.webContents.isLoading()]).toEqual(['', false])
    await tasks.drain()
    expect(env.page.held).toBe(true)
    // No frame is made by constructing a window, nor for an address that was refused.
    expect(frames).toEqual([])
  })

  it('may show any page the build lists: the first window\'s, and one that is not hidden', async () => {
    const shown = { path: 'preferences.html', hidden: false, require: false }
    const { frames, BrowserWindow } = make({ config: { ...THREE_PAGES, pageFrames: false, pages: [...ONE_PAGE.pages, shown, ...THREE_PAGES.pages.slice(1)] } })
    void new BrowserWindow()
    for (const page of ['preferences.html', 'index.html', 'about.html']) void new BrowserWindow().loadURL(`app://bundle/${page}`)
    expect(frames.map((frame) => frame.attributes.src)).toEqual(['preferences.html', 'index.html', 'about.html'].map((page) => `https://app.example/${page}`))
  })

  it('loads in the frame that joins for its page: the load events, its messages, its title and its hash are the frame\'s', async () => {
    const { tasks, log, ipc, env, frames, windows, BrowserWindow } = make({ config: THREE_PAGES })
    void new BrowserWindow()
    const worker = new BrowserWindow({ show: false, width: 150, height: 120 })
    for (const { on, event } of LOAD_EVENTS) (on === 'window' ? worker : worker.webContents).on(event, () => { log.push(`${on}: ${event}`) })
    const done = worker.loadFile('static/worker.html').then(() => { log.push('resolved') })
    // The frame is in the tab's document as the call returns: at the listed page, from the site's root, for window 2.
    expect(frames).toHaveLength(1)
    expect(frames[0]?.attributes).toMatchObject({ src: 'https://app.example/static/worker.html', [FRAME_MARK]: '2' })
    expect(frames[0]?.style.cssText).toContain('width: 150px')
    expect(frames[0]?.style.cssText).toContain('height: 120px')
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
    expect(worker.isVisible()).toBe(true)
    // One frame for the window, and nothing to say of its load: its page joined.
    frames[0]?.listeners.load?.()
    expect([frames.length, env.reported]).toEqual([1, []])
  })

  it('reports by name a frame whose document loaded and did not join, once, and says nothing of one that joined or is still blank', async () => {
    const { tasks, env, frames, windows, BrowserWindow } = make({ config: THREE_PAGES })
    void new BrowserWindow()
    const worker = new BrowserWindow({ show: false })
    const about = new BrowserWindow({ show: false })
    void worker.loadURL('app://bundle/static/worker.html')
    void about.loadURL('app://bundle/about.html')
    expect(frames.map((frame) => frame.attributes[FRAME_MARK])).toEqual(['2', '3'])
    windows.adopt({ global: fakeWindow('https://app.example/about.html'), page: fakePageHost(tasks) })
    frames[1]?.listeners.load?.()
    // The empty document a frame begins with is not yet its page.
    Object.assign(frames[0] ?? {}, { contentWindow: { location: { href: 'about:blank' } } })
    frames[0]?.listeners.load?.()
    expect(env.reported).toEqual([])

    // The page arrived, or what the site answers in its place, and no boot in it joined the app.
    Object.assign(frames[0] ?? {}, { contentWindow: { location: { href: 'https://app.example/static/worker.html' } } })
    frames[0]?.listeners.load?.()
    frames[0]?.listeners.load?.()
    expect(env.reported).toHaveLength(1)
    const reported = env.reported[0] as { name: string, api: string, reason: string, message: string }
    expect([reported.name, reported.api, reported.reason]).toEqual(['ElectronShimError', 'BrowserWindow.loadURL', 'desktop-shell'])
    expect(reported.message).toContain('window 2')
    expect(reported.message).toContain("'static/worker.html'")
    expect(reported.message).toContain('The page of a later window is a file of the Web3site that a build listed and fitted')
    expect(worker.webContents.isLoading()).toBe(true)
  })

  it("seats a frame in the window that made it, told by the frame's own element, and by its page where the realm has none to tell by", () => {
    const { tasks, frames, windows, BrowserWindow } = make({ config: THREE_PAGES })
    void new BrowserWindow()
    const [second, third, fourth] = [new BrowserWindow(), new BrowserWindow(), new BrowserWindow()]
    for (const window of [second, third, fourth]) void window.loadURL('app://bundle/about.html')
    expect(frames).toHaveLength(3)
    const realm = (element?: unknown): FrameJoin => ({ global: Object.assign(fakeWindow('https://app.example/about.html'), { frameElement: element }), page: fakePageHost(tasks) })

    // The third window's frame loads first: it is the third window's, though the second waits longer for the same page.
    expect(windows.adopt(realm(frames[1])).window).toBe(third)
    // An element that is no window's: the page's own frame showing a listed page is none of the app's windows.
    expect(() => windows.adopt(realm({}))).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'BrowserWindow', reason: 'invalid-usage' }))
    // A realm that names no element is matched by its page, the window that has waited longest first.
    expect(windows.adopt(realm(null)).window).toBe(second)
    expect(windows.adopt(realm(frames[2])).window).toBe(fourth)
    // A frame's next document, after a reload or a navigation of its page's own, is that window's page again.
    expect(windows.adopt(realm(frames[2])).window).toBe(fourth)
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

describe('a window closed before its page loads', () => {
  it('raises nothing, as in Electron, with a listener that waits for the page', async () => {
    const unhandled: unknown[] = []
    const note = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', note)
    try {
      const { BrowserWindow, tasks } = make()
      const window = new BrowserWindow({ show: false })
      window.webContents.on('before-input-event', () => {})
      window.close()
      expect(window.isDestroyed()).toBe(true)
      await tasks.drain()
      expect(unhandled).toEqual([])
    } finally { process.off('unhandledRejection', note) }
  })
})
