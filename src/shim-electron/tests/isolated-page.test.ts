// What the tab takes from a page that is not the app's own (`isolated-page.ts`): each command is written here on the
// page's port by hand, as a page can that took the port from its agent, and does no more than a page of another site may.
// That such a document reaches nothing by itself is the browser's to keep.

import { MessagePort as NodePort } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardMessages } from '../apart-messages.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { openOutside } from '../window-open.js'
import { openPage, until, type HeldPage } from './support/held-page.js'
import { electronOf, openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames, type IsolatedFrames } from './support/isolated-frame.js'

const { postMessage } = NodePort.prototype
const opened: HeldPage[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const each of opened.splice(0)) await each.close() })

const html = (text: string): Response => new Response(text, { headers: { 'content-type': 'text/html' } })

interface Shown {
  readonly tab: HeldPage
  readonly log: string[]
  readonly frames: IsolatedFrames
  /** What the tab's own `window.open` was called with. */
  readonly opens: unknown[][]
  /** Writes `message` on the port of the page shown last. */
  readonly say: (message: unknown) => Promise<void>
  readonly window: InstanceType<ReturnType<typeof electronOf>['BrowserWindow']>
}

/** An app whose window, made with `preferences`, shows `address`; every `http` address is one its handler makes. */
async function show (address: string, preferences: object = {}): Promise<Shown> {
  const ports: NodePort[] = []
  vi.spyOn(NodePort.prototype, 'postMessage').mockImplementation(function (this: NodePort, value: { say?: string } | null, ...rest) {
    if (value?.say === 'dom') ports.push(this)
    postMessage.call(this, value, ...rest)
  })
  const code = `(() => {
    const { app, BrowserWindow, ipcMain, protocol } = ${RUNTIME_GLOBAL}.runtime.require('electron')
    app.whenReady().then(async () => {
      protocol.handle('http', (request) => answerOf(request))
      ipcMain.on('word', (_event, word) => log('main heard ' + word))
      for (const type of ['message', 'messageerror']) for (const early of [true, false]) addEventListener(type, ({ data }) => log('the tab heard ' + data), early)
      onmessage = ({ data }) => log('the tab heard ' + data)
      const win = window.win = new BrowserWindow({ webPreferences: ${JSON.stringify(preferences)} })
      for (const name of ['did-navigate', 'did-fail-load', 'will-navigate']) win.webContents.on(name, (event, ...rest) => log(name + ' ' + rest[0]))
      await win.loadURL(first)
      log('ready')
    })
  })()`
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': code }, log: [], pages: opened }
  const opens: unknown[][] = []
  let frames: IsolatedFrames | undefined
  const tab = await openTab(site, '<!doctype html><html><head></head><body></body></html>', (held) => {
    Object.assign(held.view, { first: address, answerOf: () => html('<title>made</title>'), open: (...args: unknown[]) => { opens.push(args); return held.view } })
    frames = openIsolatedFrames(held, opened)
  })
  await until('main', () => site.log.includes('ready'))
  return {
    tab,
    log: site.log,
    frames: frames as IsolatedFrames,
    opens,
    say: async (message) => { postMessage.call(ports.at(-1) as NodePort, message); await new Promise((resolve) => { setTimeout(resolve, 60) }) },
    window: (tab.view as unknown as { win: Shown['window'] }).win
  }
}
const DATA = 'data:text/html,<title>one</title>'

describe('a window an isolated page asks for', () => {
  it('is a tab of the browser\'s at an address of the web, with no way back, whatever target and features the page names', async () => {
    const { say, opens } = await show(DATA)
    for (const [url, name] of [['http://other.test/a', ''], ['https://other.test/b', 'main'], ['mailto:a@other.test', '_blank'], ['http://other.test/c', '_unfencedTop']]) await say({ say: 'open', url, name, features: 'opener' })
    expect(opens).toEqual([['http://other.test/a', '_blank', 'noopener'], ['https://other.test/b', '_blank', 'noopener'], ['mailto:a@other.test', '_blank', 'noopener'], ['http://other.test/c', '_blank', 'noopener']])
  })

  it.each(['blob:http://site.test/1', 'javascript:void 0', 'data:text/html,x', 'about:blank', 'about:srcdoc', 'file:///orivon/app/x', 'filesystem:http://site.test/x', '', 'nothing'])('%s: opened by nobody', async (url) => {
    const { say, opens } = await show(DATA)
    for (const name of ['', '_blank', '_self', 'main']) await say({ say: 'open', url, name, features: '' })
    expect(opens).toEqual([])
  })

  it.each(['_self', '_top', '_parent', '_SELF'])('target %s: the page\'s own window goes there, and the tab stays', async (name) => {
    const { say, opens, log } = await show(DATA)
    await say({ say: 'open', url: 'http://made.test/next', name, features: '' })
    await until('the next page', () => log.includes('did-navigate http://made.test/next'))
    expect(opens).toEqual([])
  })

  it('openOutside answers null, and calls the browser with nothing it cannot read as an address', () => {
    const open = vi.fn()
    for (const address of [undefined, null, {}, 'x', 'blob:null/1', 'https://a.test/']) expect(openOutside({ open }, address)).toBe(null)
    expect(open.mock.calls).toEqual([['https://a.test/', '_blank', 'noopener']])
  })
})

describe('what an isolated page says of itself', () => {
  it('a hash ends its address and changes nothing before it, and a message that is no command is not heard', async () => {
    const { say, window } = await show('http://made.test', { nodeIntegration: true, contextIsolation: false })
    await say({ say: 'hash', hash: '.other.test/' })
    expect(window.webContents.getURL()).toBe('http://made.test/')
    await say({ say: 'hash', hash: '#there' })
    expect(window.webContents.getURL()).toBe('http://made.test/#there')
    // None of them turns into a text: an error here would be one of the app's own.
    const odd = { toString: null, valueOf: null }
    const written = { url: odd, name: odd, features: odd, title: odd, hash: odd, channel: odd, args: odd, script: odd, id: odd, error: odd, posted: { fields: [odd, 1, [odd, odd]], kind: odd } }
    for (const command of ['open', 'go', 'title', 'hash', 'ask', 'send', 'post', 'invoke', 'stop', 'answer', 'reloaded']) await say({ ...written, say: command })
    for (const message of [null, 'go', 1, [], {}]) await say(message)
    await expect(window.webContents.executeJavaScript('1 + 1')).resolves.toBe(2)
  })

  it('its document has no address of the tab\'s: relative addresses lead nowhere, and only a base it wrote whole is kept', async () => {
    const at = async (markup: string): Promise<string | null | undefined> => (await show(`data:text/html,${encodeURIComponent(markup)}`)).frames.opened[0]?.document.querySelector('base')?.getAttribute('href')
    expect(await at('<img src="x.png">')).toBe('about:blank')
    expect(await at('<base href="folder/">')).toBe('about:blank')
    expect(await at('<base href="https://other.test/folder/">')).toBe('https://other.test/folder/')
  })
})

describe('a pointer pressed in an isolated page', () => {
  it('raises its window as a press on any window does, and a page that says so without the keyboard raises nothing', async () => {
    const { say, tab, window } = await show(DATA)
    const { BrowserWindow } = electronOf(tab)
    const two = new BrowserWindow()
    await two.loadURL('data:text/html,<title>two</title>')
    await until('the second has the focus', () => BrowserWindow.getFocusedWindow() === two)
    const heard = vi.fn()
    two.on('focus', heard)
    const tabFocus = (): unknown => tab.document.activeElement
    ;(tab.document.activeElement as HTMLElement | null)?.blur()
    window.focus()
    await say({ say: 'pressed' })
    await new Promise((resolve) => { setTimeout(resolve, 150) })
    expect([heard.mock.calls.length, BrowserWindow.getFocusedWindow() === two]).toEqual([0, false])
    const frame = [...tab.document.querySelectorAll('iframe')].at(-1) as HTMLElement
    // orivon:locked-global -- a test DOM's document
    Object.defineProperty(tab.document, 'activeElement', { configurable: true, get: () => frame })
    await say({ say: 'pressed' })
    expect([tabFocus() === frame, BrowserWindow.getFocusedWindow() === two, heard.mock.calls.length]).toEqual([true, true, 1])

    // The tab may name another frame as the one with the keyboard: then a press somewhere, with the pointer over this frame, is one in it.
    // orivon:locked-global -- a test DOM's document
    Object.defineProperty(tab.document, 'activeElement', { configurable: true, get: () => null })
    window.focus()
    let [isActive, over] = [true, false]
    // orivon:locked-global -- a test DOM's navigator
    Object.defineProperty(tab.view.navigator, 'userActivation', { configurable: true, get: () => ({ isActive }) })
    Object.defineProperty(frame, 'matches', { value: (selector: string) => selector === ':hover' && over })
    await say({ say: 'pressed' })
    ;[isActive, over] = [false, true]
    await new Promise((resolve) => { setTimeout(resolve, 600) })
    expect(heard).toHaveBeenCalledTimes(1)
    isActive = true
    await say({ say: 'pressed' })
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('where an isolated page takes its window', () => {
  const PRIV = `data:text/html,${encodeURIComponent('<script>require("electron").ipcRenderer.send("word", "from the page")</script>')}`

  it.each([PRIV, 'about:blank', 'about:srcdoc', 'file:///orivon/app/index.html', 'blob:http://site.test/1', 'filesystem:http://site.test/x', 'javascript:void 0', 'chrome-extension://abc/page.html', 'nothing', ''])('never %s: that is main\'s alone to load, and main hears nothing', async (url) => {
    const { say, log, tab, window } = await show('http://made.test/page', { nodeIntegration: true, contextIsolation: false })
    const before = tab.document.querySelector('iframe')
    const { length } = log
    await say({ say: 'go', url })
    await say({ say: 'open', url, name: '_self', features: '' })
    expect(log.slice(length)).toEqual([])
    expect(tab.document.querySelector('iframe')).toBe(before)
    expect(window.webContents.getURL()).toBe('http://made.test/page')
  })

  it('asks will-navigate first, and stays where a listener stops it', async () => {
    const { say, log, window } = await show(DATA)
    const stop = (event: { preventDefault: () => void }): void => { event.preventDefault() }
    window.webContents.on('will-navigate', stop)
    await say({ say: 'go', url: 'http://made.test/next' })
    expect(log.slice(-1)).toEqual(['will-navigate http://made.test/next'])
    window.webContents.removeListener('will-navigate', stop)
    await say({ say: 'go', url: 'http://made.test/next' })
    await until('the next page', () => log.includes('did-navigate http://made.test/next'))
  })
})

describe('what an isolated page asks of the app\'s own handler', () => {
  it('a request no form could send is asked about first, and one that is not allowed never reaches it', async () => {
    const { say, tab } = await show(DATA)
    const asked: unknown[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ method, url, headers }) => {
      asked.push([method, url, headers.get('origin'), headers.get('access-control-request-method')])
      return new Response('', { headers: { 'access-control-allow-origin': '*', ...(url.endsWith('/open') ? { 'access-control-allow-methods': 'DELETE' } : {}) } })
    }
    const request = { method: 'DELETE', headers: [], mode: 'cors', credentials: 'same-origin', redirect: 'follow' }
    await say({ say: 'ask', id: 1, request: { ...request, url: 'http://made.test/closed' } })
    expect(asked).toEqual([['OPTIONS', 'http://made.test/closed', 'null', 'DELETE']])
    await say({ say: 'ask', id: 2, request: { ...request, url: 'http://made.test/open' } })
    expect(asked.slice(1).map((each) => (each as unknown[])[0])).toEqual(['OPTIONS', 'DELETE'])
    await say({ say: 'ask', id: 3, request: { ...request, method: 'GET', mode: 'same-origin', url: 'http://made.test/own' } })
    expect(asked).toHaveLength(3)
  })
})

describe('what an isolated page posts to the windows in its reach', () => {
  /** The browser's part of `target.postMessage(data)` of the page in `source`. */
  const post = (target: HeldPage['view'], source: object | null, data: unknown, origin = 'null', type = 'message'): void => {
    target.dispatchEvent(Object.assign(new target.Event(type), { data, source, origin, ports: [] }))
  }

  it('no listener of the tab\'s hears it, its frames\' neither, and the app\'s own messages are heard', async () => {
    const { tab, log } = await show(DATA)
    const source = tab.document.querySelector('iframe')?.contentWindow as object
    const inner = { parent: { parent: source } }
    for (const type of ['message', 'messageerror']) for (const from of [source, inner]) post(tab.view, from, 'their word', 'http://site.test', type)
    post(tab.view, null, 'the word of a frame that has gone')
    post(tab.view, { parent: null }, 'the word of a frame that has gone')
    expect(log.filter((line) => line.startsWith('the tab heard'))).toEqual([])
    const own = { parent: tab.view }
    post(tab.view, tab.view, 'mine', 'http://site.test')
    post(tab.view, own, 'mine', 'null')
    expect(log.filter((line) => line === 'the tab heard mine')).toHaveLength(6)
  })

  it('nor does a page of the app\'s that has frames of its own, one that writes itself anew, or one a frame of it holds', async () => {
    const { tab } = await show(DATA)
    const source = tab.document.querySelector('iframe')?.contentWindow as object
    const heard: unknown[] = []
    const listen = (view: HeldPage['view']): void => { view.addEventListener('message', ({ data }) => { heard.push(data) }) }
    const page = await openPage({ html: '<iframe></iframe>', url: 'http://site.test/two.html' })
    opened.push(page)
    guardMessages(page.view)
    const frame = page.document.querySelector('iframe')?.contentWindow as unknown as HeldPage['view']
    await until('the frame is watched', () => frame !== null)
    listen(page.view)
    listen(frame)
    for (const view of [page.view, frame]) { post(view, source, 'their word'); post(view, view, 'mine', 'http://site.test') }
    expect(heard).toEqual(['mine', 'mine'])
  })
})
