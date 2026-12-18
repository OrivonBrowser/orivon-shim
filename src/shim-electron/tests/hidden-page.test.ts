// A hidden page, in a document. Main opens its second window on a page the build lists hidden, the page starts in a
// frame of its own, and the two exchange messages. Then the calls an app with a hidden worker window makes, in the
// order it makes them: a relay it puts in place of `ipcMain.emit`, which tells the two pages apart by their titles.
// Every part is the package's own (`factories.ts`), started by the boot. `support/hidden-page.ts` is the app tab and
// the browser's part in a frame.
//
// What this DOM cannot show, and only a browser can: that a frame's element loads its page at all (the site's own
// policy may forbid it), the order of a real frame's load beside the tab's, that the boot of a real frame finds the
// tab through `parent`, and what a page that is laid out and never painted is given (timers, animation frames, media).

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { crossingOf } from '../realm-crossing.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, frameOf, loadFrame, openTab, type Site } from './support/hidden-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  // The tab's page is given no `require`, and the hidden one is.
  pages: [{ path: 'static/main.html', hidden: false, require: false }, { path: 'static/worker.html', hidden: true, require: true }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const MAIN_PAGE = `<!doctype html>
<html>
<head>
  <title>Main page</title>
  <script type="orivon/held" data-orivon-type="classic" src="main-page.js"></script>
</head>
<body></body>
</html>`

/** As the hidden page of an app is written: one classic inline script in the head, which calls `require`. */
const workerPage = (script: string): string => `<!doctype html>
<html>
<head>
  <title>Hidden Worker Window</title>
  <script type="orivon/held" data-orivon-type="classic">${script}</script>
</head>
<body></body>
</html>`

const pages: HeldPage[] = []

function site (files: Site['files']): Site {
  return { config: CONFIG, files, log: [], pages }
}

/** The lines of `log` that begin with `who`, in order. */
const said = (log: readonly string[], who: string): string[] => log.filter((line) => line.startsWith(`${who}: `))

interface WindowView { id: number, isVisible: () => boolean, getTitle: () => string, webContents: { id: number, getTitle: () => string, getURL: () => string } }

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a window main opens on a page listed hidden', () => {
  const MAIN = `(() => {
    const require = ${RUNTIME_GLOBAL}.runtime.require
    const { app, BrowserWindow, ipcMain } = require('electron')
    ipcMain.on('worker-ready', (event, hello) => {
      log('main: worker-ready from window ' + BrowserWindow.fromWebContents(event.sender).id + ', titled ' + event.sender.getTitle() + ', saying ' + JSON.stringify(hello))
      event.reply('job', { n: 20 })
    })
    ipcMain.handle('double', (event, n) => n * 2)
    ipcMain.on('job-done', (event, result) => { log('main: job-done ' + JSON.stringify(result) + ' from ' + event.senderFrame.url) })
    app.whenReady().then(() => {
      const main = new BrowserWindow({ width: 1024, height: 700 })
      main.loadURL('file://${APP}/static/main.html')
      const worker = new BrowserWindow({ show: false, width: 150, height: 120, title: 'worker-window' })
      worker.webContents.once('did-finish-load', () => { log('main: the worker finished loading, titled ' + worker.getTitle()) })
      worker.loadURL('file://${APP}/static/worker.html?mode=test#start')
      worker.webContents.send('early', 'sent before the page ran')
      globalThis.windows = { main, worker }
    })
  })()`

  const MAIN_SCRIPT = `
    const electron = ${RUNTIME_GLOBAL}.runtime.require('electron')
    log('page: runs in window ' + electron.getCurrentWindow().id + ', webContents ' + electron.getCurrentWebContents().id + ', require is ' + typeof require)
    electron.ipcRenderer.on('job', () => { log('page: a job that was meant for the worker') })`

  const WORKER_SCRIPT = `
    const { ipcRenderer } = require('electron')
    const remote = require('@electron/remote')
    log('worker: runs in window ' + remote.getCurrentWindow().id + ', webContents ' + remote.getCurrentWebContents().id + ', at ' + location.pathname + location.search + location.hash)
    ipcRenderer.on('early', (event, text) => { log('worker: early, ' + text) })
    ipcRenderer.on('job', async (event, job) => {
      log('worker: job ' + JSON.stringify(job))
      ipcRenderer.send('job-done', { doubled: await ipcRenderer.invoke('double', job.n) })
    })
    ipcRenderer.send('worker-ready', { from: document.title })`

  const FILES = { 'orivon-electron/main.js': MAIN, 'static/main-page.js': MAIN_SCRIPT }

  it('starts the page in a frame of its own: the two exchange messages, and the current window of each page is its own', async () => {
    const app = site(FILES)
    const { log } = app
    const tab = await openTab(app, MAIN_PAGE)
    const frame = await loadFrame(app, tab, 2, workerPage(WORKER_SCRIPT))
    await until('the job', () => log.some((line) => line.startsWith('main: job-done')) && log.some((line) => line.startsWith('main: the worker finished')))
    // The tab's own script runs beside the worker, not before it.
    await until('the page', () => log.some((line) => line.startsWith('page: ')))

    // The frame is the window's: at the listed page, of the window's size, and no part of what the tab shows.
    const element = frameOf(tab, 2) as HTMLIFrameElement
    expect(element.getAttribute('src')).toBe('http://site.test/static/worker.html')
    expect([element.style.getPropertyValue('width'), element.style.getPropertyValue('height'), element.style.getPropertyValue('visibility')]).toEqual(['150px', '120px', 'hidden'])
    expect(frameOf(tab, 1)).toBeNull()

    expect(said(log, 'page')).toEqual(['page: runs in window 1, webContents 1, require is undefined'])
    expect(said(log, 'worker')).toEqual([
      // The query and the hash main loaded it with are the page's before its first script reads them.
      'worker: runs in window 2, webContents 2, at /static/worker.html?mode=test#start',
      'worker: early, sent before the page ran',
      'worker: job {"n":20}'
    ])
    // The sender is the frame's `webContents`, and its title the frame document's, not the `title` option.
    const finished = 'main: the worker finished loading, titled Hidden Worker Window'
    expect(said(log, 'main').filter((line) => line !== finished)).toEqual([
      'main: worker-ready from window 2, titled Hidden Worker Window, saying {"from":"Hidden Worker Window"}',
      `main: job-done {"doubled":40} from file://${APP}/static/worker.html?mode=test#start`
    ])
    expect(log).toContain(finished)

    const { main, worker } = (tab.view as unknown as { windows: { main: WindowView, worker: WindowView } }).windows
    expect([main.id, main.webContents.id, worker.id, worker.webContents.id]).toEqual([1, 1, 2, 2])
    expect([worker.isVisible(), worker.getTitle(), main.getTitle()]).toEqual([false, 'Hidden Worker Window', 'Main page'])
    expect(worker.webContents.getURL()).toBe(`file://${APP}/static/worker.html?mode=test#start`)

    // Each realm has an `electron` of its own over the one app: the frame's answers for the frame's window. What the
    // frame reaches of the tab's is a stand-in of its own realm, which crosses back as the tab's object.
    const [inTab, inFrame] = [electronOf(tab), electronOf(frame)]
    const { there } = crossingOf(frame.global, tab.global)
    expect(inFrame).not.toBe(inTab)
    for (const shared of ['app', 'ipcMain', 'BrowserWindow']) expect([shared, inFrame[shared] === inTab[shared], there(inFrame[shared]) === inTab[shared]]).toEqual([shared, false, true])
    expect(inTab.getCurrentWindow()).toBe(main)
    expect(inTab.getCurrentWebContents()).toBe(main.webContents)
    expect(there(inFrame.getCurrentWindow())).toBe(worker)
    expect(there(inFrame.getCurrentWebContents())).toBe(worker.webContents)
    expect(inFrame.remote.getCurrentWindow()).toBe(inFrame.getCurrentWindow())
    expect([inFrame.getCurrentWindow().id, inFrame.app.getAppPath()]).toEqual([2, inTab.app.getAppPath()])
    // The frame's contextBridge exposes on the frame's window, and refuses by name what the tab's refuses.
    expect(inFrame.contextBridge).not.toBe(inTab.contextBridge)
    inFrame.contextBridge.exposeInMainWorld('fromFrame', 1)
    expect([frame.global.fromFrame, tab.global.fromFrame]).toEqual([1, undefined])
    for (const contextBridge of [inTab.contextBridge, inFrame.contextBridge]) {
      expect(() => contextBridge.executeInMainWorld({ func: () => 1 }))
        .toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'contextBridge.executeInMainWorld' }))
    }
    // `require` is the page's own only where the build says its scripts call it.
    expect([typeof frame.global.require, typeof tab.global.require]).toEqual(['function', 'undefined'])
    expect((frame.global.require as (specifier: string) => unknown)('electron')).toBe(inFrame)
  })
})

describe('the calls of an app with a hidden worker window, in the order it makes them', () => {
  // Main as such an app writes it. Its relay stands where `ipcMain.emit` was: a `wk-` message from the hidden page
  // goes on to the main page, one from the main page to the hidden page, or into a queue until that page says it is
  // ready, and any other message to the emitter as before. It knows the hidden page by the title of the sender.
  const MAIN = `(() => {
    const require = ${RUNTIME_GLOBAL}.runtime.require
    require('@electron/remote/main').initialize()
    const { app, BrowserWindow, ipcMain } = require('electron')
    const windows = { main: null, hidden: null }
    const queued = []

    ipcMain.once('ipcReady', () => { app.ipcReady = true; app.emit('ipcReady') })
    ipcMain.once('ipcReadyHidden', () => {
      app.ipcReadyHidden = true
      log('main: the hidden page is ready, ' + queued.length + ' queued')
      for (const [name, args] of queued.splice(0)) windows.hidden.send(name, ...args)
    })
    const oldEmit = ipcMain.emit
    ipcMain.emit = (name, e, ...args) => {
      if (name.startsWith('wk-') && !app.isQuitting) {
        if (e.sender.getTitle() === 'Hidden Worker Window') windows.main.send(name, ...args)
        else if (app.ipcReadyHidden) windows.hidden.send(name, ...args)
        else queued.push([name, args])
        return
      }
      oldEmit.call(ipcMain, name, e, ...args)
    }
    app.once('ipcReady', () => { windows.main.send('log', 'main heard ipcReady') })

    app.whenReady().then(() => {
      const main = windows.main = new BrowserWindow({ backgroundColor: '#282828', show: false, title: 'Main', width: 500, height: 320, webPreferences: { nodeIntegration: true, contextIsolation: false, enableRemoteModule: true } })
      require('@electron/remote/main').enable(main.webContents)
      main.loadURL('file://${APP}/static/main.html')
      main.once('ready-to-show', () => { main.show() })

      const hidden = windows.hidden = new BrowserWindow({
        backgroundColor: '#1E1E1E', center: true, fullscreen: false, fullscreenable: false, height: 150, maximizable: false,
        minimizable: false, resizable: false, show: false, skipTaskbar: true, title: 'hidden-worker-window', useContentSize: true,
        webPreferences: { nodeIntegration: true, contextIsolation: false, enableBlinkFeatures: 'AudioVideoTracks', enableRemoteModule: true, backgroundThrottling: false },
        width: 150
      })
      require('@electron/remote/main').enable(hidden.webContents)
      hidden.loadURL('file://${APP}/static/worker.html')
      hidden.on('close', (e) => { log('main: the hidden window is closing'); e.preventDefault() })
      globalThis.windows = windows
    })
  })()`

  const MAIN_SCRIPT = `
    const { ipcRenderer } = ${RUNTIME_GLOBAL}.runtime.require('electron')
    ipcRenderer.on('log', (event, text) => { log('page: log, ' + text) })
    ipcRenderer.on('wk-progress', (event, progress) => { log('page: wk-progress ' + JSON.stringify(progress)) })
    ipcRenderer.on('wk-start', () => { log('page: a message that was meant for the hidden page') })
    ipcRenderer.send('ipcReady')
    ipcRenderer.send('wk-start', 'job-1', { path: '/orivon/app/a.bin' })`

  const WORKER_SCRIPT = `
    const { ipcRenderer } = require('electron')
    const remote = require('@electron/remote')
    log('hidden: evaluated in window ' + remote.getCurrentWindow().id + ', downloads is a ' + typeof remote.app.getPath('downloads'))
    const heard = (name) => (event, ...args) => {
      log('hidden: ' + name + ' ' + JSON.stringify(args))
      if (name === 'wk-start') ipcRenderer.send('wk-progress', { key: args[0], progress: 1 })
    }
    for (const name of ['wk-start', 'wk-stop', 'wk-create', 'wk-save', 'wk-poster', 'wk-audio', 'wk-server-start', 'wk-server-stop', 'wk-select', 'wk-quit']) ipcRenderer.on(name, heard(name))
    ipcRenderer.send('ipcReadyHidden')
    window.addEventListener('error', (e) => { ipcRenderer.send('wk-error', { message: e.message }) }, true)
    setInterval(() => {}, 1000)`

  const FILES = { 'orivon-electron/main.js': MAIN, 'static/main-page.js': MAIN_SCRIPT }

  it('relays between the two pages through the emit the app put in place, telling the hidden page by its title', async () => {
    const app = site(FILES)
    const { log } = app
    const tab = await openTab(app, MAIN_PAGE)
    // The main page has sent `wk-start` before the hidden page exists: main's relay keeps it.
    await until('the main page', () => log.includes('page: log, main heard ipcReady'))
    expect(said(log, 'hidden')).toEqual([])

    const frame = await loadFrame(app, tab, 2, workerPage(WORKER_SCRIPT))
    await until('the relay back', () => said(log, 'page').length === 2)
    expect(log).toEqual([
      // `ipcReady` is none of the relay's: it reached `ipcMain.once` through the emit the app kept.
      'page: log, main heard ipcReady',
      // The inline script of the hidden page's head ran in the frame, with the frame's own `require`.
      'hidden: evaluated in window 2, downloads is a string',
      'main: the hidden page is ready, 1 queued',
      'hidden: wk-start ["job-1",{"path":"/orivon/app/a.bin"}]',
      // From the hidden page, so on to the main page, and never back to the page it came from.
      'page: wk-progress {"key":"job-1","progress":1}'
    ])

    // With the hidden page ready, a message from the main page goes straight on.
    electronOf(tab).ipcRenderer.send('wk-stop', 'job-1')
    await until('the relay on', () => said(log, 'hidden').length === 3)
    expect(log.at(-1)).toBe('hidden: wk-stop ["job-1"]')

    // A page's error, as the hidden page reports one: the relay hands it to the main page as any `wk-` message.
    const errors: unknown[] = []
    electronOf(tab).ipcRenderer.on('wk-error', (_event: unknown, error: unknown) => { errors.push(error) })
    frame.view.dispatchEvent(new frame.view.ErrorEvent('error', { message: 'a job broke' }))
    await until('the error', () => errors.length === 1)
    expect(errors).toEqual([{ message: 'a job broke' }])

    const { main, hidden } = (tab.view as unknown as { windows: { main: WindowView, hidden: WindowView } }).windows
    expect([main.id, hidden.id, hidden.isVisible(), hidden.webContents.getTitle()]).toEqual([1, 2, false, 'Hidden Worker Window'])
    expect(said(log, 'main')).toEqual(['main: the hidden page is ready, 1 queued'])
  })
})
