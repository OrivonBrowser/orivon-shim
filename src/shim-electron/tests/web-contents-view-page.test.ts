// A view that loads a page the build lists: the page starts in a frame of the tab with its boot, joins the app as a
// later window's page does, and has its own runtime and modules. Main and the page exchange messages through the view's
// `webContents`. `support/hidden-page.ts` is the app tab and the browser's part in a frame.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { crossingOf } from '../realm-crossing.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { VIEW_MARK } from '../view-frame.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, frameOf, loadFrame, openTab, type Site } from './support/hidden-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'static/main.html', hidden: false, require: false }, { path: 'static/panel.html', hidden: true, require: true }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const MAIN_PAGE = '<!doctype html><html><head><title>Main page</title></head><body></body></html>'

const PANEL_PAGE = (script: string): string => `<!doctype html>
<html>
<head>
  <title>Panel</title>
  <script type="orivon/held" data-orivon-type="classic">${script}</script>
</head>
<body></body>
</html>`

const MAIN = `(() => {
  const require = ${RUNTIME_GLOBAL}.runtime.require
  const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron')
  ipcMain.on('panel-ready', (event, said) => {
    log('main: panel-ready from webContents ' + event.sender.id + ', ' + JSON.stringify(said))
    event.reply('job', 21)
  })
  ipcMain.on('panel-done', (event, n) => { log('main: panel-done ' + n) })
  app.whenReady().then(() => {
    const window = new BrowserWindow()
    window.loadURL('file://${APP}/static/main.html')
    const panel = new WebContentsView({ webPreferences: { preload: 'preload.js' } })
    window.contentView.addChildView(panel)
    panel.setBounds({ x: 0, y: 40, width: 320, height: 200 })
    panel.webContents.once('did-finish-load', () => { log('main: the panel finished loading, titled ' + panel.webContents.getTitle()) })
    panel.webContents.loadFile('static/panel.html')
    globalThis.views = { window, panel }
  })
})()`

const PANEL_SCRIPT = `
  const { ipcRenderer } = require('electron')
  const remote = require('@electron/remote')
  log('panel: webContents ' + remote.getCurrentWebContents().id + ', process ' + process.type + ', own process ' + (process !== parent.process))
  ipcRenderer.on('job', (event, n) => { ipcRenderer.send('panel-done', n * 2) })
  ipcRenderer.send('panel-ready', { from: document.title })`

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a view that loads a page the build lists', () => {
  it('starts the page in a frame of its own, with its own runtime, and the page and main talk through the view\'s webContents', async () => {
    const app: Site = { config: CONFIG, files: { 'orivon-electron/main.js': MAIN }, log: [], pages }
    const tab = await openTab(app, MAIN_PAGE)
    const id = 2
    const frame = await loadFrame(app, tab, id, PANEL_PAGE(PANEL_SCRIPT), VIEW_MARK)
    await until('the job', () => app.log.some((line) => line.startsWith('main: panel-done')) && app.log.some((line) => line.startsWith('main: the panel finished')))

    const element = frameOf(tab, id, VIEW_MARK) as HTMLIFrameElement
    expect(element.getAttribute('src')).toBe('http://site.test/static/panel.html')
    // Added to the tab's content view: drawn over the page at its bounds.
    const read = (name: string): string => element.style.getPropertyValue(name)
    expect([read('left'), read('top'), read('width'), read('height'), read('visibility')]).toEqual(['0px', '40px', '320px', '200px', 'visible'])

    expect(app.log.filter((line) => line.startsWith('panel: '))).toEqual([`panel: webContents ${String(id)}, process renderer, own process true`])
    // The page's load and its messages are two orders of their own: what each says, whichever comes first.
    expect(app.log.filter((line) => line.startsWith('main: ')).sort()).toEqual([
      `main: panel-ready from webContents ${String(id)}, {"from":"Panel"}`,
      'main: the panel finished loading, titled Panel',
      'main: panel-done 42'
    ].sort())

    const { panel } = (tab.view as unknown as { views: { panel: { webContents: { id: number, getURL: () => string } } } }).views
    expect(panel.webContents.getURL()).toBe(`file://${APP}/static/panel.html`)
    const { there } = crossingOf(frame.global, tab.global)
    expect(there(electronOf(frame).getCurrentWebContents())).toBe(panel.webContents)
  })
})

describe('a view asked for an address whose path ends like a listed page\'s', () => {
  const ASKED = 'https://docs.example.com/help/static/panel.html'
  /** Loads the address in a view, the app answering `https` itself or not, and says how it went and which frame it got. */
  async function load (handled: boolean): Promise<{ said: string, framed: string | null | undefined }> {
    const main = `(() => {
      const { app, BrowserWindow, WebContentsView, protocol } = ${RUNTIME_GLOBAL}.runtime.require('electron')
      app.whenReady().then(async () => {
        ${handled ? "protocol.handle('https', () => new Response('<p></p>', { headers: { 'content-type': 'text/html' } }))" : ''}
        const window = new BrowserWindow()
        window.loadURL('file://${APP}/static/main.html')
        const view = new WebContentsView()
        view.webContents.loadURL('${ASKED}').then(() => log('loaded'), (error) => log('refused ' + error.message))
        log('asked ' + view.webContents.id)
      })
    })()`
    const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': main }, log: [], pages }
    const tab = await openTab(site, MAIN_PAGE)
    await until('main', () => site.log.some((line) => line.startsWith('asked')))
    const id = Number(site.log.find((line) => line.startsWith('asked'))!.slice('asked '.length))
    if (!handled) await until('the answer', () => site.log.some((line) => line.startsWith('refused') || line === 'loaded'))
    return { said: site.log.find((line) => line.startsWith('refused')) ?? '', framed: frameOf(tab, id, VIEW_MARK)?.getAttribute('src') }
  }

  it('takes it for the other site\'s it is', async () => {
    const { said, framed } = await load(false)
    expect(said).toContain('another site')
    expect(framed).toBeUndefined()
  })

  it('shows the app\'s page where the app answers that address itself', async () => {
    expect((await load(true)).framed).toContain('/static/panel.html')
  })
})
