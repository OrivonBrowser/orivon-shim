// An app of one page that opens a second window of it: each window runs a copy of the page over the one main, whoever
// asked for it (main, or the page through `window.open` or a link). `support/hidden-page.ts` is the browser's part.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { EventEmitter } from '../emitter.js'
import { browserOpen, createPageOpens, keepBrowserOpen, readFeatures } from '../window-open.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, frameOf, loadFrame, openTab, type Site } from './support/hidden-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const PAGE = `<!doctype html><html><head><title>Notes</title>
<script type="orivon/held" data-orivon-type="classic" src="page.js"></script></head><body></body></html>`

const MAIN = `(() => {
  const { app, BrowserWindow, ipcMain } = ${RUNTIME_GLOBAL}.runtime.require('electron')
  log('main: runs')
  const windows = globalThis.windows = []
  const add = (options) => { const window = new BrowserWindow(options); windows.push(window); return window }
  ipcMain.on('hello', (event, at) => {
    log('main: hello from window ' + BrowserWindow.fromWebContents(event.sender).id + ' at ' + at)
    event.reply('welcome', event.sender.id)
  })
  ipcMain.on('new-window', () => { add({ width: 400, height: 300 }).loadFile('index.html', { hash: 'second', query: { from: 'main' } }) })
  app.on('browser-window-created', (event, window) => { log('main: created ' + window.id) })
  app.whenReady().then(() => { add().loadFile('index.html') })
})()`

const PRELOAD = `${RUNTIME_GLOBAL}.runtime.require('electron').contextBridge.exposeInMainWorld('api', {
  send: (name, ...args) => ${RUNTIME_GLOBAL}.runtime.require('electron').ipcRenderer.send(name, ...args),
  on: (name, run) => ${RUNTIME_GLOBAL}.runtime.require('electron').ipcRenderer.on(name, (event, ...args) => run(...args))
})`

const SCRIPT = `
  api.on('welcome', (id) => { log('page ' + id + ': welcome') })
  api.send('hello', location.pathname + location.search + location.hash)`

const pages: HeldPage[] = []
const site = (config: BootConfig = CONFIG): Site => ({
  config, log: [], pages, files: { 'orivon-electron/main.js': MAIN, 'orivon-electron/preload.js': PRELOAD, 'page.js': SCRIPT }
})
const said = (log: readonly string[], who: string): string[] => log.filter((line) => line.startsWith(who))

// A load that a close cuts off is rejected, as Electron's is, and the app's main here listens to none.
const loadOver = (...windows: any[]): Promise<void> => until('the loads', () => windows.every((window) => !window.webContents.isLoading()))

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a second window of the page the first one shows', () => {
  it('runs its own copy of the page and its preload over the main that runs, and closing it leaves the first', async () => {
    const app = site()
    const { log } = app
    const tab = await openTab(app, PAGE)
    await until('the first page', () => log.includes('page 1: welcome'))
    ;(tab.view as unknown as { api: { send: (name: string) => void } }).api.send('new-window')
    const frame = await loadFrame(app, tab, 2, PAGE)
    await until('the second page', () => log.includes('page 2: welcome'))
    expect(frameOf(tab, 2)?.getAttribute('src')).toBe('http://site.test/index.html')
    expect(said(log, 'main: ')).toEqual([
      'main: runs',
      'main: created 1',
      'main: hello from window 1 at /index.html',
      'main: created 2',
      'main: hello from window 2 at /index.html?from=main#second'
    ])

    const { windows } = tab.view as unknown as { windows: any[] }
    expect(windows.map((window) => [window.id, window.webContents.getURL(), window.isDestroyed()])).toEqual([
      [1, `file://${APP}/index.html`, false], [2, `file://${APP}/index.html?from=main#second`, false]
    ])
    await loadOver(windows[0], windows[1])
    ;(frame.view as unknown as { close: () => void }).close()
    expect([windows[1].isDestroyed(), windows[0].isDestroyed(), frameOf(tab, 2)]).toEqual([true, false, null])
    windows[0].webContents.send('welcome', 'one')
    await until('a message after it', () => log.includes('page one: welcome'))
  })

  it('is what window.open of the page\'s own address opens, and its opener, its name and its closing are Electron\'s', async () => {
    const app = site()
    const { log } = app
    const tab = await openTab(app, PAGE)
    await until('the first page', () => log.includes('page 1: welcome'))
    const { BrowserWindow } = electronOf(tab) as any
    const first = BrowserWindow.fromId(1)
    const made: any[] = []
    first.webContents.on('did-create-window', (window: any, details: any) => { made.push([window.id, details.url, details.frameName, details.disposition, details.options.width, details.options.x]) })
    const view = tab.view as any
    const browsers: unknown[] = []
    const opened = view.open(`${String(view.location.href)}#note`, 'note', 'width=320,left=40')
    expect(made).toEqual([[2, 'http://site.test/index.html#note', 'note', 'new-window', 320, 40]])
    expect(opened).toBe((frameOf(tab, 2) as HTMLIFrameElement).contentWindow)
    const frame = await loadFrame(app, tab, 2, PAGE)
    await until('the opened page', () => log.includes('page 2: welcome'))
    expect(said(log, 'main: runs')).toHaveLength(1)
    expect(BrowserWindow.fromId(2).webContents.getURL()).toBe(`file://${APP}/index.html#note`)
    expect((frame.view as any).opener).toBe(tab.global)

    // A handler may refuse the window, or say how it is; a window with a name is used again.
    first.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
      browsers.push(url)
      return url.endsWith('#no') ? { action: 'deny' } : { action: 'allow', overrideBrowserWindowOptions: { width: 500, show: false } }
    })
    expect(view.open('/index.html#no')).toBeNull()
    view.open('/index.html#yes', 'note')
    expect(BrowserWindow.getAllWindows()).toHaveLength(2)
    view.open('/index.html#yes')
    expect(browsers).toEqual(['http://site.test/index.html#no', 'http://site.test/index.html#yes', 'http://site.test/index.html#yes'])
    const third = BrowserWindow.fromId(3)
    expect([third.getSize(), third.isVisible()]).toEqual([[500, 600], false])

    // The windows a page opened go with it.
    await loadOver(first, BrowserWindow.fromId(2))
    first.destroy()
    expect([BrowserWindow.getAllWindows(), third.isDestroyed()]).toEqual([[], true])
  })

  it('is a page a build lists: any other address is left to the browser, or fails as a load', async () => {
    const app = site()
    const { log } = app
    const asked: unknown[] = []
    const tab = await openTab(app, PAGE, (held) => { (held.view as any).open = (...args: unknown[]) => { asked.push(args[0]); return 'browser' } })
    await until('the first page', () => log.includes('page 1: welcome'))
    const { BrowserWindow } = electronOf(tab) as any
    expect((tab.view as any).open('https://other.example/index.html')).toBe('browser')
    expect((tab.view as any).open('/missing.html')).toBe('browser')
    expect([asked, BrowserWindow.getAllWindows().length]).toEqual([['https://other.example/index.html', '/missing.html'], 1])
    const second = new BrowserWindow()
    const failed: unknown[] = []
    second.webContents.on('did-fail-load', (_event: unknown, code: number, name: string, url: string) => { failed.push(code, name, url) })
    await expect(second.loadFile('missing.html')).rejects.toThrow("cannot load 'file:///orivon/app/.orivon/install/app/missing.html': that is none of the pages this app lists (index.html)")
    await until('the failure', () => failed.length > 0)
    expect([failed, second.isVisible()]).toEqual([[-2, 'ERR_FAILED', `file://${APP}/missing.html`], false])
  })
})

describe('the features of window.open', () => {
  it('are options of the window, as Electron reads them', () => {
    expect(readFeatures('width=300, height=200,left=10,top=20,frame=no,resizable,popup,noopener,title=A b')).toEqual({ width: 300, height: 200, x: 10, y: 20, frame: false, resizable: true, title: 'A b' })
  })
})

describe('a page that is only shown in the tab: another site\'s, or one with an origin of its own', () => {
  it('opens no window of the app, and asks the browser past the app\'s own page', () => {
    const made: unknown[] = []
    const opens = createPageOpens({
      pageOf: (url) => url,
      create: (options) => { made.push(options); throw new Error('made') },
      ownerOf: () => undefined,
      viewOf: () => undefined,
      report: () => {}
    })
    const asked = { url: 'http://site.test/index.html', frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: '', policy: '' }, answer: undefined }
    expect(opens.open(new EventEmitter(), { document: { title: '' } } as never, asked)).toBeUndefined()
    expect(made).toEqual([])

    const heard: string[] = []
    const tab = { open: (url: string) => { heard.push(`the app ${url}`) } }
    keepBrowserOpen(tab, (url) => { heard.push(`the browser ${String(url)}`) })
    browserOpen(tab, ['https://other.example/'])
    expect(heard).toEqual(['the browser https://other.example/'])
  })
})
