// The `<webview>` of a page the shim shows in a frame, where the browser gives none: the page's element has Electron's
// members and events, main has the guest's `webContents`, and the guest is laid over the element in the tab.
// `support/hidden-page.ts` is the browser's part in a frame; the element the browser gives the tab is `guestElement`.
// That the guest is painted there and answers in a browser is measured in one.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { GUEST_MARK } from '../webview-guests.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, frameOf, loadFrame, openTab, type Site } from './support/hidden-page.js'
import { guestElement, type GuestElement } from './support/guest-element.js'
import { openIsolatedFrames, type IsolatedFrames } from './support/isolated-frame.js'
import { proxyOn } from './support/proxied-session.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  preloads: { 'src/guest.js': { url: 'orivon-electron/guest.js', format: 'iife' } },
  pages: [{ path: 'main.html', hidden: false, require: false }, { path: 'guest.html', hidden: true, require: false }],
  pageFrames: true,
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const main = (preferences: string, more = ''): string => `(() => {
  const { app, BrowserWindow, ipcMain } = ${RUNTIME_GLOBAL}.runtime.require('electron')
  app.on('web-contents-created', (event, contents) => { log('created ' + contents.id + ' ' + contents.getType()) })
  app.whenReady().then(() => {
    const window = globalThis.win = new BrowserWindow({ webPreferences: { ${preferences} } })
    window.webContents.on('will-attach-webview', (event, preferences, params) => { globalThis.asked = { preferences, params }; log('will-attach ' + params.src); globalThis.onAsked?.(event, preferences, params) })
    window.webContents.on('did-attach-webview', (event, guest) => {
      globalThis.guest = guest
      log('did-attach ' + guest.id)
      for (const name of ['did-start-loading', 'did-navigate', 'did-finish-load', 'did-fail-load', 'destroyed']) guest.on(name, (event, ...rest) => log('main ' + name + ' ' + (name === 'did-fail-load' ? rest[1] : rest[0] ?? '')))
    })
    ${more}
    window.loadFile('main.html')
  })
})()`

const page = (body: string, script = ''): string => `<!doctype html><html><head><title>Host</title>
<script type="orivon/held" data-orivon-type="classic">${script}</script></head><body>${body}</body></html>`

const pages: HeldPage[] = []
afterEach(async () => { for (const opened of pages.splice(0)) await opened.close() })

interface Opened { readonly app: Site, readonly tab: HeldPage, readonly frame: HeldPage, readonly log: string[], readonly made: GuestElement[] }

/** The app whose window shows `html` in a frame, allowed to show `https://other.test`, its elements 200 by 100 at 10, 20 unless `place` says otherwise. */
async function open (html: string, given: { preferences?: string, more?: string, files?: Record<string, string>, before?: (tab: HeldPage) => void } = {}): Promise<Opened> {
  const app: Site = {
    config: CONFIG, log: [], pages,
    files: { 'orivon-electron/main.js': main(given.preferences ?? 'webviewTag: true', given.more), 'orivon-electron/preload.js': 'log("window preload " + location.pathname)', ...given.files }
  }
  const made: GuestElement[] = []
  const tab = await openTab(app, page(''), (held) => {
    guestElement(held, made)
    const { app: own } = held.global.orivon as unknown as { app: { manifest: () => Promise<Record<string, unknown>> } }
    const { manifest } = own
    own.manifest = async () => ({ ...await manifest(), capabilities: { web: { embed: { origins: ['https://other.test'] } } } })
    given.before?.(held)
  })
  const frame = await loadFrame(app, tab, 1, html)
  return { app, tab, frame, log: app.log, made }
}

/** Gives every `<webview>` of `frame` a box, which the test DOM lays out none of. */
function place (frame: HeldPage, box: { x: number, y: number, width: number, height: number }): void {
  const tag = frame.document.querySelector('webview') as HTMLElement
  tag.getBoundingClientRect = () => ({ ...box, left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, toJSON: () => {} })
}

/** What the page of a guest has in Electron only where its element asks for Node. */
const NODES = ['orivon', 'process', 'Buffer', 'global', 'setImmediate', 'clearImmediate', 'require', 'module']

const LISTEN = `
  const tag = document.createElement('webview')
  tag.id = 'made'
  for (const name of ['did-attach', 'did-start-loading', 'dom-ready', 'did-navigate', 'page-title-updated', 'did-finish-load', 'did-fail-load', 'ipc-message', 'destroyed']) {
    tag.addEventListener(name, (event) => log('page ' + name + ' ' + (event.url ?? event.title ?? event.errorDescription ?? event.channel ?? '')))
  }
  window.tag = tag`

describe('the <webview> of a framed page', () => {
  it('of another site: the browser\'s own element is laid over the page\'s, which has its members and says its events', async () => {
    const { tab, frame, log, made } = await open(page('<div></div>', `${LISTEN}
      tag.src = 'https://other.test/a'
      try { tag.getURL() } catch (error) { log('page ' + (error instanceof Error) + ' ' + error.message.slice(0, 31)) }`))
    const view = frame.view as any
    await until('the page', () => log.includes('page true The WebView must be attached to'))
    frame.document.body.appendChild(view.tag)
    place(frame, { x: 10, y: 20, width: 200, height: 100 })
    await until('the element', () => made.length === 1)
    const [shown] = made as [GuestElement]
    await until('its place', () => shown.style.getPropertyValue('visibility') === 'visible')
    const read = (name: string): string => shown.style.getPropertyValue(name)
    expect([shown.getAttribute('src'), read('left'), read('top'), read('width'), read('height'), read('z-index'), read('pointer-events')])
      .toEqual(['https://other.test/a', '10px', '20px', '200px', '100px', '2147483000', 'auto'])

    shown.says('did-start-loading')
    shown.says('did-navigate', { url: 'https://other.test/a' })
    shown.ready()
    shown.says('page-title-updated', { title: 'Theirs', explicitSet: true })
    shown.says('did-finish-load')
    await until('the load', () => log.includes('main did-finish-load '))
    const guest = (tab.view as any).guest
    expect(log.filter((line) => /^(created 2|will|did|page (?!true))/.test(line))).toEqual([
      'will-attach https://other.test/a', 'created 2 webview', 'did-attach 2', 'page did-attach ', 'page did-start-loading ',
      'page did-navigate https://other.test/a', 'page dom-ready ', 'page page-title-updated Theirs', 'page did-finish-load '
    ])
    expect(view.tag.getWebContentsId()).toBe(2)
    expect((electronOf(tab) as any).webContents.fromId(2)).toBe(guest)
    expect([guest.hostWebContents.id, guest.getType(), view.tag.getURL(), view.tag.getTitle()]).toEqual([1, 'webview', 'https://other.test/a', 'theirs'])
    // What only the browser's element can do is done by it, for the page as for main.
    const answer = view.tag.executeJavaScript('1 + 1')
    expect(answer).toBeInstanceOf(view.Promise)
    expect(await answer).toBe('ran 1 + 1')
    expect([view.tag.canGoBack(), guest.canGoBack()]).toEqual([true, true])
    view.tag.goBack()
    view.tag.src = 'https://other.test/b'
    await until('the second address', () => shown.asked.includes('loadURL https://other.test/b'))
    expect(shown.asked).toEqual(['canGoBack', 'canGoBack', 'goBack', 'loadURL https://other.test/b'])
  })

  it('follows its box, is hidden with it, gives way to what the page draws over it, and goes with the element', async () => {
    const { frame, log, made } = await open(page('<div id="over"></div><webview src="https://other.test/a"></webview>'))
    place(frame, { x: 0, y: 0, width: 100, height: 100 })
    await until('the element', () => made.length === 1)
    const [shown] = made as [GuestElement]
    const read = (name: string): string => shown.style.getPropertyValue(name)
    await until('its place', () => read('width') === '100px')
    place(frame, { x: 5, y: 40, width: 300, height: 100 })
    await until('the move', () => read('left') === '5px')
    expect([read('top'), read('width'), read('clip-path')]).toEqual(['40px', '300px', ''])

    const tag = frame.document.querySelector('webview') as HTMLElement
    const over = frame.document.getElementById('over') as HTMLElement
    over.getBoundingClientRect = () => ({ left: 5, top: 40, width: 50, height: 20 }) as DOMRect
    // In the tab's own page a guest is in the page's document, over what covers its element.
    const ours = frame.document.createElement('iframe')
    ours.setAttribute(GUEST_MARK, '9')
    ;(frame.document as any).elementsFromPoint = (x: number, y: number) => x < 55 && y < 60 ? [ours, over, tag] : [ours, tag]
    await until('the cover', () => read('clip-path') !== '')
    expect(read('clip-path')).toBe('path(evenodd, "M0 0h300v100h-300zM0 0h50v20h-50z")')

    tag.style.display = 'none'
    await until('it hides', () => read('visibility') === 'hidden')
    tag.style.display = ''
    await until('it shows', () => read('visibility') === 'visible')
    tag.remove()
    await until('it goes', () => !shown.isConnected)
    expect(log).toContain('main destroyed ')
    // Put back, the element gets a guest anew.
    frame.document.body.appendChild(tag)
    await until('the next guest', () => made.length === 2)
  })

  it('of a site the app may not show: the load fails, naming the grant', async () => {
    const { log, made } = await open(page('', `${LISTEN}
      tag.src = 'https://unlisted.test/'
      document.body.appendChild(tag)`))
    await until('the failure', () => log.some((line) => line.startsWith('page did-fail-load')))
    expect(made).toEqual([])
    expect(log.filter((line) => line.startsWith('page did-'))).toEqual(['page did-attach ', 'page did-start-loading ', 'page did-fail-load ERR_FAILED'])
  })

  it('is asked of main first, which may change what the guest gets or refuse it, and leaves the element empty then', async () => {
    const { tab, log, made } = await open(page('<webview src="https://other.test/a" partition="persist:one" allowpopups preload="src/guest.js"></webview>'), {
      preferences: 'webviewTag: true, nodeIntegration: false',
      more: "globalThis.onAsked = (event, preferences, params) => { if (params.src.endsWith('/a')) params.src = 'https://other.test/changed'; else event.preventDefault() }"
    })
    await until('the element', () => made.length === 1)
    expect(made[0]?.getAttribute('src')).toBe('https://other.test/changed')
    const { asked, guest } = tab.view as any
    expect(asked.params).toEqual({
      src: 'https://other.test/changed', nodeintegration: false, nodeintegrationinsubframes: false, plugins: false, disablewebsecurity: false, allowpopups: true,
      partition: 'persist:one', preload: 'file:///orivon/app/.orivon/install/app/src/guest.js'
    })
    expect(asked.preferences).toMatchObject({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, disablePopups: false, partition: 'persist:one' })
    expect(guest.session).toBe((electronOf(tab) as any).session.fromPartition('persist:one'))

    const frame = pages.at(-1) as HeldPage
    const second = frame.document.createElement('webview') as any
    second.src = 'https://other.test/refused'
    frame.document.body.appendChild(second)
    await until('the question', () => log.includes('will-attach https://other.test/refused'))
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([made.length, second.isConnected, log.filter((line) => line.startsWith('did-attach')).length]).toEqual([1, true, 1])
    expect(() => second.getURL()).toThrow('The WebView must be attached to the DOM')
  })

  it('lets its page open windows only where the element says allowpopups, and then asks main', async () => {
    const more = "globalThis.onAsked = () => { setTimeout(() => { guest.setWindowOpenHandler(({ url }) => { log('asked ' + url); return { action: 'deny' } }) }, 0) }"
    for (const [flag, asked] of [['', []], ['allowpopups', ['asked https://other.test/popup']]] as const) {
      const { log, made } = await open(page(`<webview src="https://other.test/a" ${flag}></webview>`), { more })
      await until('the element', () => made.length === 1)
      made[0]?.ready()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
      made[0]?.says('orivon-popup', { detail: { url: 'https://other.test/popup', frameName: '' } })
      expect(log.filter((line) => line.startsWith('asked'))).toEqual(asked)
    }
  })

  it('does nothing without webviewTag: true', async () => {
    const { frame, log, made } = await open(page('<webview src="https://other.test/a"></webview>'), { preferences: '' })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect([made.length, (frame.document.querySelector('webview') as any).getURL, log.filter((line) => line.startsWith('will'))]).toEqual([0, undefined, []])
  })
})


describe('a guest that is a page of the app\'s own', () => {
  it('is a listed page in a frame over the element, with its own preload, that talks to its host and to main', async () => {
    const preload = `(() => {
      const { ipcRenderer } = ${RUNTIME_GLOBAL}.runtime.require('electron')
      log('guest preload ' + location.pathname + ' ' + [typeof orivon, typeof process].join())
      ipcRenderer.on('to-guest', (event, value) => { log('guest heard ' + JSON.stringify(value)); ipcRenderer.sendToHost('to-host', { back: value }, 2) })
    })()`
    const { app, tab, frame, log } = await open(page('', `${LISTEN}
      tag.setAttribute('preload', 'src/guest.js')
      tag.src = 'guest.html'
      tag.addEventListener('ipc-message', (event) => { window.heard = event.args })
      document.body.appendChild(tag)`), { files: { 'orivon-electron/guest.js': preload } })
    const view = frame.view as any
    await until('the guest', () => log.includes('did-attach 2'))
    place(frame, { x: 10, y: 20, width: 200, height: 100 })
    expect((tab.view as any).asked.preferences.preload).toBe(`${APP}/src/guest.js`)
    const guest = await loadFrame(app, tab, 2, '<!doctype html><html><head><title>Guest</title></head><body></body></html>', GUEST_MARK)
    await until('its load', () => log.includes('page did-finish-load '))
    expect(log.filter((line) => /preload/.test(line))).toEqual(['window preload /main.html', 'guest preload /guest.html object,object'])
    expect(NODES.map((name) => (guest.global as any)[name])).toEqual(NODES.map(() => undefined))
    expect((frame.view as any).process).toBeDefined()
    expect([view.tag.getURL(), view.tag.getTitle(), await view.tag.executeJavaScript('1 + 1')]).toEqual([`file://${APP}/guest.html`, 'Guest', 2])
    const element = frameOf(tab, 2, GUEST_MARK) as HTMLElement
    await until('its place', () => element.style.getPropertyValue('width') === '200px')
    await view.tag.send('to-guest', { n: 1 })
    await until('the answer', () => log.includes('page ipc-message to-host'))
    expect([log.filter((line) => line.startsWith('guest heard')), view.heard]).toEqual([['guest heard {"n":1}'], [{ back: { n: 1 } }, 2]])
    expect(guest.document.title).toBe('Guest')
    view.tag.remove()
    await until('it goes', () => frameOf(tab, 2, GUEST_MARK) === null && log.includes('main destroyed '))
  })

  it('at a data: address has a document apart, with nothing of the app or of Orivon in it', async () => {
    const frames: IsolatedFrames[] = []
    const { tab, frame, log } = await open(page('', `${LISTEN}
      tag.src = 'data:text/html,<title>Apart</title><p>x</p>'
      document.body.appendChild(tag)`), { before: (held) => { frames.push(openIsolatedFrames(held, pages)) } })
    await until('its load', () => log.includes('page did-finish-load '))
    const [guest] = frames[0]?.opened as [HeldPage]
    // An origin of its own: the browser then keeps the tab's document and the site's storage from it.
    const sandbox = tab.document.querySelector('iframe[sandbox]')?.getAttribute('sandbox')?.split(' ')
    expect([sandbox?.includes('allow-scripts'), sandbox?.includes('allow-same-origin')]).toEqual([true, false])
    const has = (name: string): boolean => (guest.view as any)[name] !== undefined
    expect([(frame.view as any).tag.getTitle(), has('orivon'), has('require'), has('process'), has(RUNTIME_GLOBAL)]).toEqual(['Apart', false, false, false, false])
    expect((tab.view as any).guest.getURL()).toBe('data:text/html,<title>Apart</title><p>x</p>')
    expect(log.filter((line) => line.startsWith('window preload'))).toEqual(['window preload /main.html'])
  })
})

describe('a <webview> of a page in a frame, in a session with a proxy', () => {
  const add = (frame: HeldPage, src: string): HTMLElement => {
    const tag = frame.document.createElement('webview')
    tag.setAttribute('src', src)
    frame.document.body.appendChild(tag)
    return tag
  }

  it('of another site is not loaded: no element of the browser is made, and the page\'s element says why', async () => {
    const { tab, frame, log, made } = await open(page(''))
    proxyOn((electronOf(tab) as any).session.defaultSession)
    const tag = frame.document.createElement('webview')
    const failed: unknown[] = []
    tag.addEventListener('did-fail-load', (event) => { failed.push((event as unknown as { errorCode: number }).errorCode) })
    tag.setAttribute('src', 'https://other.test/a')
    frame.document.body.appendChild(tag)
    await until('the failure', () => failed.length > 0)
    expect([failed, made.length, log.filter((line) => line.startsWith('did-attach'))]).toEqual([[-130], 0, []])
  })

  it('of a page of the app\'s own is not sent to another site by loadURL', async () => {
    const { app, tab, frame, log, made } = await open(page(''))
    proxyOn((electronOf(tab) as any).session.defaultSession)
    const tag = add(frame, 'guest.html') as HTMLElement & { loadURL: (url: string) => Promise<void> }
    await loadFrame(app, tab, 2, '<!doctype html><html><head><title>Guest</title></head><body></body></html>', GUEST_MARK)
    await until('the guest', () => log.includes('did-attach 2'))
    await expect(tag.loadURL('https://other.test/b')).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect(made.length).toBe(0)
  })
})

describe('a <webview> in a shadow tree', () => {
  it('is taken as one in the document is, in an open tree and a closed one, and goes with its host', async () => {
    const { frame, log, made } = await open(page('<div id="open"></div><div id="closed"></div>', "log('page ran')"))
    await until('the page', () => log.includes('page ran'))
    const view = frame.view as any
    const opened = frame.document.getElementById('open') as HTMLElement
    opened.attachShadow({ mode: 'open' }).innerHTML = '<webview src="https://other.test/a"></webview>'
    frame.document.getElementById('closed')!.attachShadow({ mode: 'closed' }).innerHTML = '<webview src="https://other.test/b"></webview>'
    await until('the guests', () => made.length === 2)
    expect(log.filter((line) => line.startsWith('will-attach')).sort()).toEqual(['will-attach https://other.test/a', 'will-attach https://other.test/b'])
    opened.remove()
    await until('one gone', () => log.includes('main destroyed '))
    expect(view).toBeDefined()
  })

  it('is asked of main where its host was built before it came into the document', async () => {
    const { frame, log, made } = await open(page('<div></div>', "log('page ran')"))
    await until('the page', () => log.includes('page ran'))
    const host = frame.document.createElement('section')
    host.attachShadow({ mode: 'open' }).innerHTML = '<webview src="https://other.test/c"></webview>'
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(made).toHaveLength(0)
    frame.document.body.appendChild(host)
    await until('the guest', () => log.includes('will-attach https://other.test/c') && made.length === 1)
  })
})
