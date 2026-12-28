// The first window of an app with more than one page: its pages run in a frame over the tab, started by the boot and
// joined to the tab's runtime, in a document of the test DOM per page. What only a browser shows (that the frame
// loads its address, layout, focus, the history) is measured in one, not here.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { frameOf, joinFrame, loadFrame, openTab, type Site } from './support/hidden-page.js'
import { guestElement, type GuestElement } from './support/guest-element.js'
import { nodeLayerFor, proxyOn } from './support/proxied-session.js'
import { createFramedSeat } from '../tab-page.js'
import { openPage } from './support/held-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'static/main.html', hidden: false, require: true }, { path: 'static/login.html', hidden: false, require: true }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const page = (name: string): string => `<!doctype html><html><head><title>${name}</title><script type="orivon/held" data-orivon-type="classic">
  const { ipcRenderer } = require('electron')
  ipcRenderer.on('note', (event, text) => log('${name}: note ' + text))
  ipcRenderer.send('hello', '${name}')
</script></head><body></body></html>`

const MAIN = `(() => {
  const require = ${RUNTIME_GLOBAL}.runtime.require
  const { app, BrowserWindow, ipcMain } = require('electron')
  ipcMain.on('hello', (event, name) => log('main: hello ' + name + ' at ' + event.senderFrame.url))
  app.whenReady().then(async () => {
    const win = window.win = new BrowserWindow()
    for (const name of ['did-start-loading', 'dom-ready', 'did-finish-load']) win.webContents.on(name, () => log('main: ' + name))
    win.on('ready-to-show', () => log('main: ready-to-show'))
    await win.loadFile('static/main.html')
    log('main: loaded')
  })
})()`

const opened: HeldPage[] = []
afterEach(async () => { for (const each of opened.splice(0)) await each.close() })

interface Win { loadFile: (path: string) => Promise<void>, webContents: { getURL: () => string, send: (channel: string, value: string) => void } }

const hellos = (log: readonly string[]): string[] => log.filter((line) => line.startsWith('main: hello'))
const events = (log: readonly string[]): string[] => log.filter((line) => !line.startsWith('main: hello'))

/** The frame's next document, as a browser gives it after a navigation of the same element. */
const nextDocument = async (site: Site, tab: HeldPage, path: string, html: string): Promise<HeldPage> =>
  await joinFrame(site, tab, frameOf(tab, 1) as Element, `http://site.test/${path}`, html)

describe('the first window of an app with two pages', () => {
  it('runs each page in a frame over the tab, and follows a load and a navigation of the page\'s own', async () => {
    const app: Site = { config: CONFIG, files: { 'orivon-electron/main.js': MAIN }, log: [], pages: opened }
    const { log } = app
    const tab = await openTab(app, '<!doctype html><html><head><title>shell</title></head><body></body></html>')
    await loadFrame(app, tab, 1, page('main'))
    await until('the first load', () => log.includes('main: loaded'))
    const element = frameOf(tab, 1) as HTMLIFrameElement
    expect(element.getAttribute('src')).toBe('http://site.test/static/main.html')
    expect(element.style.getPropertyValue('width')).toBe('100%')
    expect(element.getAttribute('allow')).toContain('camera')
    // The events of the load in their order; the page's message is its own task, before or after `dom-ready`.
    expect(events(log)).toEqual(['main: did-start-loading', 'main: dom-ready', 'main: ready-to-show', 'main: did-finish-load', 'main: loaded'])
    expect(hellos(log)).toEqual([`main: hello main at file://${APP}/static/main.html`])

    log.length = 0
    const win = (tab.view as unknown as { win: Win }).win
    const second = win.loadFile('static/login.html')
    await until('the new load', () => log.includes('main: did-start-loading'))
    const login = await nextDocument(app, tab, 'static/login.html', page('login'))
    await second
    expect(win.webContents.getURL()).toBe(`file://${APP}/static/login.html`)
    // `ready-to-show` is a window's once; the second page's messages name the new address.
    expect(events(log)).toEqual(['main: did-start-loading', 'main: dom-ready', 'main: did-finish-load'])
    await until('the login page\'s message', () => hellos(log).length > 0)
    expect(hellos(log)).toEqual([`main: hello login at file://${APP}/static/login.html`])

    log.length = 0
    login.fire(login.view, new login.view.Event('pagehide'))
    await until('the leaving', () => log.includes('main: did-start-loading'))
    await nextDocument(app, tab, 'static/main.html', page('main'))
    await until('the page\'s own navigation', () => log.includes('main: did-finish-load'))
    await until('the page\'s message', () => hellos(log).length > 0)
    expect(win.webContents.getURL()).toBe(`file://${APP}/static/main.html`)

    // What the gone page listened with is gone with it.
    log.length = 0
    win.webContents.send('note', 'once')
    await until('the note', () => log.length > 0)
    expect(log).toEqual(['main: note once'])
  })
})

describe('a window of a session with a proxy, sent to another site', () => {
  const listing = (held: HeldPage): void => {
    const { app: own } = held.global.orivon as unknown as { app: { manifest: () => Promise<Record<string, unknown>> } }
    const { manifest } = own
    own.manifest = async () => ({ ...await manifest(), capabilities: { web: { embed: { origins: ['https://other.test'] } } } })
  }
  const started = async (made: GuestElement[]): Promise<{ tab: HeldPage, win: Win & { loadURL: (url: string) => Promise<void> } }> => {
    const app: Site = { config: CONFIG, files: { 'orivon-electron/main.js': MAIN }, log: [], pages: opened }
    const tab = await openTab(app, '<!doctype html><html><head></head><body></body></html>', (held) => { guestElement(held, made); listing(held) })
    await loadFrame(app, tab, 1, page('main'))
    await until('the first load', () => app.log.includes('main: loaded'))
    return { tab, win: (tab.view as any).win }
  }

  it('has no <webview> of the browser\'s made for it, and says the proxy failed', async () => {
    const made: GuestElement[] = []
    const { tab, win } = await started(made)
    proxyOn((tab.global as any).__orivonElectron.runtime.require('electron').session.defaultSession)
    await expect(win.loadURL('https://other.test/a')).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect(made.length).toBe(0)
  })

  it('with no proxy is shown in one, as before', async () => {
    const made: GuestElement[] = []
    const { win } = await started(made)
    void win.loadURL('https://other.test/a').catch(() => {})
    await until('the element', () => made.length === 1)
    expect(made[0]?.getAttribute('src')).toBe('https://other.test/a')
  })

  /** The window sent to another site with no proxy set, its element answering; `load` is the load that sent it. */
  const shownAlready = async (made: GuestElement[]): Promise<{ contents: any, load: Promise<unknown>, failed: unknown[][] }> => {
    const { tab, win } = await started(made)
    nodeLayerFor(tab.global)
    const contents = (win as unknown as { webContents: any }).webContents
    const failed: unknown[][] = []
    contents.on('did-fail-load', (_event: unknown, code: number, description: string, url: string) => { failed.push([code, description, url]) })
    const load = win.loadURL('https://other.test/a')
    load.catch(() => {})
    await until('the element', () => made.length === 1)
    made[0]!.ready()
    return { contents, load, failed }
  }
  const REFUSED = [-130, 'ERR_PROXY_CONNECTION_FAILED']

  it('takes down one shown before a proxy is set that covers it, as setProxy resolves', async () => {
    const made: GuestElement[] = []
    const { contents, load, failed } = await shownAlready(made)
    made[0]!.says('did-finish-load')
    made[0]!.says('did-stop-loading')
    await load
    await contents.session.setProxy({ proxyRules: '127.0.0.1:9' })
    expect([made[0]!.isConnected, failed.map((each) => each.slice(0, 3))]).toEqual([false, [[...REFUSED, 'https://other.test/a']]])
    await contents.session.setProxy({ proxyRules: '127.0.0.1:9' })
    expect(failed).toHaveLength(1)
  })

  it('fails the load of one still loading', async () => {
    const made: GuestElement[] = []
    const { contents, load } = await shownAlready(made)
    await contents.session.setProxy({ proxyRules: '127.0.0.1:9' })
    await expect(load).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect(made[0]!.isConnected).toBe(false)
  })

  it.each(['will-navigate', 'did-redirect-navigation', 'did-navigate'])('leaves one the rules bypass, and takes it down on %s to where the proxy takes it', async (name) => {
    const made: GuestElement[] = []
    const { contents, load, failed } = await shownAlready(made)
    made[0]!.says('did-finish-load')
    made[0]!.says('did-stop-loading')
    await load
    await contents.session.setProxy({ proxyRules: '127.0.0.1:9', proxyBypassRules: 'other.test' })
    made[0]!.says(name, { url: 'https://other.test/b' })
    expect([made[0]!.isConnected, failed]).toEqual([true, []])
    made[0]!.says(name, { url: 'https://far.test/c' })
    expect([made[0]!.isConnected, failed.map((each) => each.slice(0, 3))]).toEqual([false, [[...REFUSED, 'https://far.test/c']]])
  })

  it.each([[true, 0], [false, 1]])('takes the session of a page with no window, a guest\'s, from beside it: proxy %s', async (proxied, shown) => {
    const tab = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'http://site.test/index.html' })
    opened.push(tab)
    tab.parsed()
    const made: GuestElement[] = []
    guestElement(tab, made)
    const session = {}
    if (proxied) proxyOn(session)
    const seat = createFramedSeat({
      tab: tab.global,
      orivon: { app: { manifest: async () => ({ capabilities: { web: { embed: { origins: ['https://other.test'] } } } }) } } as never,
      id: 2,
      full: false,
      pages: [],
      window: () => undefined,
      session: () => session,
      register: () => () => {},
      report: () => {}
    })
    const failed: string[] = []
    seat.accept('https://other.test/a')
    void seat.whenHost?.().catch((error: Error) => { failed.push(error.message) })
    await until('the answer', () => failed.length > 0 || made.length > 0)
    expect([made.length, failed.filter((message) => message.includes('ERR_PROXY_CONNECTION_FAILED')).length]).toEqual([shown, 1 - shown])
  })
})

describe('a load that a newer one replaced', () => {
  it('does not fail the newer one when it is refused afterwards', async () => {
    const tab = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'https://app.example/index.html' })
    opened.push(tab)
    tab.parsed()
    const made: GuestElement[] = []
    guestElement(tab, made)
    const asked: Array<(origins: string[]) => void> = []
    const seat = createFramedSeat({
      tab: tab.global,
      orivon: { app: { manifest: async () => await new Promise((resolve) => { asked.push((origins) => { resolve({ capabilities: { web: { embed: { origins } } } }) }) }) } } as never,
      id: 2,
      full: false,
      pages: [],
      window: () => undefined,
      session: () => ({}),
      register: () => () => {},
      report: () => {}
    })
    seat.accept('https://unlisted.test/')
    seat.accept('https://other.test/b')
    const failed: string[] = []
    void seat.whenHost?.().catch((error: Error) => { failed.push(error.message) })
    await until('both asked', () => asked.length === 2)
    asked[0]!([])
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(failed).toEqual([])
    asked[1]!(['https://other.test'])
    await until('the second page', () => made.length === 1)
    expect(failed).toEqual([])
  })
})
