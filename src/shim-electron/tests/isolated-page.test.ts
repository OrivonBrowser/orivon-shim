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
// A page of these tests has no Node layer; `setProxy` asks only that there be one, and nothing here connects with it.
vi.mock('../proxy-realm.js', async (actual) => ({ ...await actual<object>(), proxyLayer: () => ({}) }))
const opened: HeldPage[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const each of opened.splice(0)) await each.close() })

const html = (text: string): Response => new Response(text, { headers: { 'content-type': 'text/html' } })

interface Shown {
  readonly tab: HeldPage
  readonly log: string[]
  readonly frames: IsolatedFrames
  /** What the tab's own `window.open` was called with. */
  readonly opens: unknown[][]
  /** What the tab answered the page's requests. */
  readonly told: unknown[]
  /** Writes `message` on the port of the page shown last. */
  readonly say: (message: unknown) => Promise<void>
  readonly window: InstanceType<ReturnType<typeof electronOf>['BrowserWindow']>
}

/** An app whose window, made with `preferences`, shows `address`; every `http` address is one its handler makes. */
async function show (address: string, preferences: object = {}, before = ''): Promise<Shown> {
  const ports: NodePort[] = []
  const told: unknown[] = []
  vi.spyOn(NodePort.prototype, 'postMessage').mockImplementation(function (this: NodePort, value: { say?: string } | null, ...rest) {
    if (value?.say === 'dom') ports.push(this)
    if (value?.say === 'answer') told.push(value)
    postMessage.call(this, value, ...rest)
  })
  const code = `(() => {
    const { app, BrowserWindow, ipcMain, protocol, session } = ${RUNTIME_GLOBAL}.runtime.require('electron')
    app.whenReady().then(async () => {
      ${before}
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
    told,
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

describe('a form of an isolated page', () => {
  it.each([['', 1], ['<meta http-equiv="Content-Security-Policy" content="form-action \'none\'">', 0]])('with the policy %j is sent %i times', async (meta, sent) => {
    const { frames, opens } = await show(`data:text/html,${encodeURIComponent(`${meta}<form action="http://other.test/f" target="_blank"><input name="q" value="1"></form>`)}`)
    await until('the agent', () => frames.opened[0]?.document.querySelector('form') != null)
    frames.opened[0]?.document.querySelector('form')?.submit()
    await new Promise((resolve) => { setTimeout(resolve, 60) })
    expect(opens).toHaveLength(sent)
  })
})

describe('an isolated page in a session with a proxy', () => {
  it('has a synchronous request and a WebSocket of its own refused, which would go around the proxy', async () => {
    const { frames } = await show(DATA, {}, "await session.defaultSession.setProxy({ proxyRules: '127.0.0.1:1' })")
    const view = frames.opened[0]?.view as unknown as { XMLHttpRequest: typeof XMLHttpRequest, WebSocket: typeof WebSocket }
    expect(() => { new view.XMLHttpRequest().open('GET', 'http://other.test/', false) }).toThrow('ERR_PROXY_CONNECTION_FAILED')
    const socket = new view.WebSocket('ws://other.test/')
    await new Promise((resolve) => { socket.onclose = resolve })
    expect(socket.readyState).toBe(3)
  })
})

describe('an address an isolated page opens a window at', () => {
  it('is read as a browser reads it before the app\'s handler hears it', async () => {
    const { say, window } = await show(DATA)
    const heard: string[] = []
    window.webContents.setWindowOpenHandler(({ url }: { url: string }) => { heard.push(url); return { action: 'deny' } })
    for (const url of [' file:///x', 'fi\nle:///x', '\tjavascript:void 0', 'http://[']) await say({ say: 'open', url, name: '', features: '' })
    expect(heard).toEqual([])
    await say({ say: 'open', url: 'http://other.test/a', name: '', features: '' })
    expect(heard).toEqual(['http://other.test/a'])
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

describe('a copy an isolated page tells of', () => {
  it('is taken only where the person is at the page: it has the keyboard, or they just pressed over it', async () => {
    const { say, tab } = await show(DATA)
    const { clipboard } = electronOf(tab)
    clipboard.writeHTML('mine')
    ;(tab.document.activeElement as HTMLElement | null)?.blur()
    await say({ say: 'copied', text: '', html: 'theirs' })
    await new Promise((resolve) => { setTimeout(resolve, 600) })
    expect(clipboard.readHTML()).toBe('mine')
    const frame = [...tab.document.querySelectorAll('iframe')].at(-1) as HTMLElement
    // orivon:locked-global -- a test DOM's document
    Object.defineProperty(tab.document, 'activeElement', { configurable: true, get: () => frame })
    await say({ say: 'copied', text: '', html: 'theirs' })
    expect(clipboard.readHTML()).toBe('theirs')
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

  it('a mail address asks will-navigate too, and opens only where no listener stops it', async () => {
    const { say, log, window, opens } = await show(DATA)
    const stop = (event: { preventDefault: () => void }): void => { event.preventDefault() }
    window.webContents.on('will-navigate', stop)
    await say({ say: 'go', url: 'mailto:a@other.test' })
    expect([log.slice(-1), opens]).toEqual([['will-navigate mailto:a@other.test'], []])
    window.webContents.removeListener('will-navigate', stop)
    await say({ say: 'go', url: 'mailto:a@other.test' })
    expect(opens).toEqual([['mailto:a@other.test', '_blank', 'noopener']])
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

  it('the handler is told who asks, and what goes to another origin takes no cookie the page did not ask to take', async () => {
    const { say, tab } = await show('http://made.test/page')
    const asked: unknown[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ method, url, headers, credentials }) => {
      asked.push([method, url, headers.get('origin'), credentials])
      return new Response('')
    }
    const request = { headers: [], mode: 'no-cors', redirect: 'follow', method: 'GET', credentials: 'same-origin' }
    await say({ say: 'ask', id: 1, request: { ...request, url: 'http://made.test/own' } })
    await say({ say: 'ask', id: 2, request: { ...request, url: 'http://made.test/own', method: 'POST' } })
    await say({ say: 'ask', id: 3, request: { ...request, url: 'http://else.test/given' } })
    await say({ say: 'ask', id: 4, request: { ...request, url: 'http://else.test/given', credentials: 'include' } })
    expect(asked).toEqual([
      ['GET', 'http://made.test/own', null, 'same-origin'], ['POST', 'http://made.test/own', 'http://made.test', 'same-origin'],
      ['GET', 'http://else.test/given', 'http://made.test', 'omit'], ['GET', 'http://else.test/given', 'http://made.test', 'include']
    ])
  })

  it('a redirect of the handler to another origin is read as that origin\'s answer: only as it allows, and only the headers it exposes', async () => {
    const { say, tab, told } = await show('http://made.test/page')
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ url }) => {
      const to = url.endsWith('/closed') ? 'http://else.test/kept' : url.endsWith('/open') ? 'http://else.test/given' : undefined
      if (to !== undefined) return new Response(null, { status: 302, headers: { location: to } })
      const allow: Record<string, string> = url.endsWith('/given') ? { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-shown' } : {}
      return new Response('there', { headers: { ...allow, 'x-shown': '1', 'x-hidden': '1' } })
    }
    const request = { method: 'GET', headers: [], mode: 'cors', credentials: 'same-origin', redirect: 'follow' }
    await say({ say: 'ask', id: 1, request: { ...request, url: 'http://made.test/closed' } })
    await say({ say: 'ask', id: 2, request: { ...request, url: 'http://made.test/open' } })
    await until('both answers', () => told.length === 2)
    const [refused, read] = [1, 2].map((id) => (told as Array<{ id: number, error?: Error, value?: { headers: Array<[string, string]> } }>).find((each) => each.id === id))
    expect(refused?.error?.message).toBe('Failed to fetch')
    expect(read?.value?.headers.map(([name]) => name).sort()).toEqual(['content-type', 'x-shown'])
  })
  it('asks the origin a redirect of the handler leads to, before a request no form could send goes there', async () => {
    const { say, tab, told } = await show('http://made.test/page')
    const asked: unknown[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ method, url, headers }) => {
      const { host, pathname } = new URL(url)
      asked.push([method, host, headers.get('origin')])
      if (host === 'made.test') return new Response(null, { status: 307, headers: { location: `http://else.test${pathname}` } })
      return new Response('', { headers: { 'access-control-allow-origin': '*', ...(pathname === '/open' ? { 'access-control-allow-methods': 'DELETE' } : {}) } })
    }
    const request = { method: 'DELETE', headers: [], mode: 'cors', credentials: 'same-origin', redirect: 'follow' }
    await say({ say: 'ask', id: 1, request: { ...request, url: 'http://made.test/closed' } })
    await say({ say: 'ask', id: 2, request: { ...request, url: 'http://made.test/open' } })
    await until('both answers', () => told.length === 2)
    expect(asked).toEqual([
      ['DELETE', 'made.test', 'http://made.test'], ['OPTIONS', 'else.test', 'http://made.test'],
      ['DELETE', 'made.test', 'http://made.test'], ['OPTIONS', 'else.test', 'http://made.test'], ['DELETE', 'else.test', 'http://made.test']
    ])
    expect((told as Array<{ error?: Error }>).map((each) => each.error !== undefined)).toEqual([true, false])
  })
})

describe('a chain of redirects of the app\'s handler', () => {
  it('passes another origin only where that allows the page, and names the page `null` from there on', async () => {
    const { say, tab, told } = await show('http://made.test/page')
    const asked: unknown[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ url, headers }) => {
      const { host, pathname } = new URL(url)
      asked.push([host, headers.get('origin')])
      const allow: Record<string, string> = pathname === '/shut' && host !== 'last.test' ? {} : { 'access-control-allow-origin': '*' }
      const next = host === 'made.test' ? 'else.test' : host === 'else.test' ? 'last.test' : undefined
      return new Response('', next === undefined ? { headers: allow } : { status: 302, headers: { ...allow, location: `http://${next}${pathname}` } })
    }
    const request = { method: 'GET', headers: [], mode: 'cors', credentials: 'same-origin', redirect: 'follow' }
    await say({ say: 'ask', id: 101, request: { ...request, url: 'http://made.test/shut' } })
    await say({ say: 'ask', id: 102, request: { ...request, url: 'http://made.test/open' } })
    await until('both answers', () => told.length === 2)
    expect((told as Array<{ error?: Error }>).map((each) => each.error !== undefined)).toEqual([true, false])
    expect(asked).toEqual([['made.test', null], ['else.test', 'http://made.test'], ['made.test', null], ['else.test', 'http://made.test'], ['last.test', 'null']])
  })
})

describe('the connect-src of an isolated page', () => {
  it('holds what the tab sends for it, a redirect of the handler included', async () => {
    const { say, tab, told } = await show('data:text/html,<meta http-equiv="Content-Security-Policy" content="connect-src http://made.test">')
    const asked: string[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ url }) => {
      asked.push(url)
      const location = url.endsWith('/on') ? 'http://else.test/kept' : undefined
      return new Response('', { status: location === undefined ? 200 : 302, headers: { 'access-control-allow-origin': '*', ...(location === undefined ? {} : { location }) } })
    }
    const request = { method: 'GET', headers: [], mode: 'cors', credentials: 'same-origin', redirect: 'follow' }
    for (const [id, url] of [[1, 'http://made.test/fine'], [2, 'http://else.test/kept'], [3, 'http://made.test/on']] as const) await say({ say: 'ask', id, request: { ...request, url } })
    await until('every answer', () => told.length === 3)
    const refused = (told as Array<{ id: number, error?: Error }>).filter((each) => each.error !== undefined).map(({ id }) => id).sort()
    expect([asked, refused]).toEqual([['http://made.test/fine', 'http://made.test/on'], [2, 3]])
  })
})

describe('the text of a script the app\'s handler serves', () => {
  it('is given for one the document names, one of its own origin, or one that allows its origin, and no other', async () => {
    const { say, tab, told } = await show('data:text/html,<script src="http://made.test/named.js"></script>')
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ url }) =>
      new Response('code', { headers: { 'content-type': 'text/javascript', ...(url.endsWith('/shared.js') ? { 'access-control-allow-origin': '*' } : {}) } })
    for (const [id, name] of [[101, 'named'], [102, 'other'], [103, 'shared']] as const) await say({ say: 'ask', id, script: `http://made.test/${name}.js` })
    const given = (): unknown[] => [101, 102, 103].map((id) => (told as Array<{ id: number, value?: unknown }>).find((each) => each.id === id)?.value !== undefined)
    await until('every answer', () => (told as Array<{ id: number }>).filter(({ id }) => id > 100).length === 3)
    expect(given()).toEqual([true, false, true])
  })

  it('asks the handler for another origin\'s script as the page\'s request, not the app\'s own', async () => {
    const { say, tab, told } = await show('data:text/html,<script src="http://made.test/named.js"></script>')
    const asked: unknown[] = []
    ;(tab.view as unknown as { answerOf: (request: Request) => Response }).answerOf = ({ headers, credentials }) => {
      asked.push([headers.get('origin'), credentials])
      return new Response('code', { headers: { 'content-type': 'text/javascript' } })
    }
    await say({ say: 'ask', id: 101, script: 'http://made.test/named.js' })
    await until('the answer', () => (told as Array<{ id: number }>).some(({ id }) => id === 101))
    expect(asked).toEqual([['null', 'omit']])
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

  it('a document of another origin framed in one window is heard in that window, and not in another', async () => {
    const heard: string[] = []
    const windowAt = async (name: string): Promise<HeldPage['view']> => {
      const page = await openPage({ html: '<p></p>', url: `http://site.test/${name}.html` })
      opened.push(page)
      guardMessages(page.view)
      page.view.addEventListener('message', ({ data }) => { heard.push(`${name} ${String(data)}`) })
      return page.view
    }
    const [one, two] = [await windowAt('one'), await windowAt('two')]
    const framed = { parent: one }
    for (const view of [one, two]) post(view, framed, 'framed', 'http://elsewhere.test')
    const outside: { parent?: object } = {}
    outside.parent = outside
    for (const view of [one, two]) post(view, outside, 'outside', 'http://elsewhere.test')
    for (const view of [one, two]) post(view, framed, 'own site', 'http://site.test')
    expect(heard).toEqual(['one framed', 'one outside', 'two outside', 'one own site', 'two own site'])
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
