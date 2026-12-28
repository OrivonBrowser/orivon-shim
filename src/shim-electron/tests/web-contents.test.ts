// A `webContents` over a fake page: what it answers about the page, and what it does to it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppCore } from '../app.js'
import { EventEmitter } from '../emitter.js'
import type { BootConfig, IpcMainEvent, PageHost, RealmGlobal } from '../seams.js'
import { WebContents, sideOf } from '../web-contents.js'
import type { PageSeat } from '../window-load.js'
import { fakeAppCore, fakeEnv, fakeIpcBus, manualTasks } from './support/seam-fakes.js'
import { fakeWindow } from './support/fake-window.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG = { appPath: APP, pages: [{ path: 'index.html', hidden: false, require: false }] } as BootConfig

/** A page nothing holds, whose DOM is ready when the test says. */
function openPage (): { host: PageHost, domReady: () => void } {
  let domReady = (): void => {}
  const dom = new Promise<void>((resolve) => { domReady = resolve })
  const host: PageHost = {
    held: false,
    release: () => {},
    whenDomReady: async () => { await dom },
    whenPainted: async () => { await dom },
    whenLoaded: async () => { await dom },
    paint: () => {},
    showError: () => {}
  }
  return { host, domReady }
}

function make (given: { page?: PageHost, config?: BootConfig | null, accept?: () => void } = {}) {
  const tasks = manualTasks()
  const log: string[] = []
  const realm = fakeWindow()
  /** The realm's `electron` module, as the env answers it: a test gives it the members another file would add. */
  const electron: Record<string, unknown> = {}
  const env = fakeEnv(tasks, log, { global: realm, config: given.config ?? null, electron: () => electron, ...(given.page === undefined ? {} : { page: given.page }) })
  const parts = { ...env, ipc: fakeIpcBus(env), app: fakeAppCore(env) }
  const window = new EventEmitter()
  const seat: PageSeat = { foreign: false, realm: () => realm, host: () => env.page, whenHost: async () => env.page, window: () => window, accept: given.accept ?? (() => {}) }
  const contents = new WebContents(parts, 1, seat)
  const loaded = async (address = 'app://bundle/index.html'): Promise<void> => { await Promise.all([contents.loadURL(address), tasks.drain()]) }
  return { tasks, log, realm, electron, env, parts, contents, window, loaded, ipcRenderer: sideOf(contents).ipcRenderer }
}

afterEach(() => { vi.restoreAllMocks() })

describe('webContents: what it is', () => {
  it('has an id, a main frame named after it, and keeps a listener for any event name', () => {
    const { contents } = make()
    expect([contents.id, contents.mainFrame.routingId, contents.mainFrame.processId]).toEqual([1, 1, 1])
    const listener = (): void => {}
    expect(contents.on('render-process-gone', listener).once('destroyed', listener)).toBe(contents)
    expect([contents.listenerCount('render-process-gone'), contents.listenerCount('destroyed')]).toEqual([1, 1])
    expect([contents.isDestroyed(), contents.isLoading()]).toEqual([false, false])
  })

  it('is the sender of its page\'s messages, heard on its own ipc before ipcMain', async () => {
    const { tasks, parts, contents, ipcRenderer } = make()
    const heard: string[] = []
    contents.ipc.on('hello', (event: IpcMainEvent) => { heard.push(`ipc ${String(event.sender === contents)} ${String(event.senderFrame === contents.mainFrame)}`) })
    parts.ipc.ipcMain.on('hello', (event: IpcMainEvent) => { heard.push(`ipcMain ${String(event.frameId)}`) })
    ipcRenderer.send('hello')
    await tasks.drain()
    expect(heard).toEqual(['ipc true true', 'ipcMain 1'])
  })
})

describe('webContents.getURL', () => {
  it('answers nothing before a load, the address as given while the page is held, and the page\'s live hash once it runs', async () => {
    const { tasks, realm, contents } = make()
    expect(contents.getURL()).toBe('')
    realm.go('#/opened/deep')
    const done = contents.loadURL('app://bundle/index.html')
    expect(contents.getURL()).toBe('app://bundle/index.html')
    expect(contents.mainFrame.url).toBe('app://bundle/index.html')
    await tasks.drain()
    await done
    expect(contents.getURL()).toBe('app://bundle/index.html#/opened/deep')
    realm.go('#/settings')
    expect(contents.getURL()).toBe('app://bundle/index.html#/settings')
    expect(contents.mainFrame.url).toBe('app://bundle/index.html#/settings')
    realm.go('#')
    expect(contents.getURL()).toBe('app://bundle/index.html')
  })

  it('replaces the hash the address came with by the page\'s own', async () => {
    const { realm, contents, loaded } = make()
    await loaded('app://bundle/index.html?a=1#/first')
    expect(contents.getURL()).toBe('app://bundle/index.html?a=1#/first')
    realm.go('#/second')
    expect(contents.getURL()).toBe('app://bundle/index.html?a=1#/second')
  })

  it('answers the file address of loadFile, under the app path the build gave', async () => {
    const { tasks, contents } = make({ config: CONFIG })
    const done = contents.loadFile('index.html', { hash: 'start' })
    expect(contents.getURL()).toBe(`file://${APP}/index.html#start`)
    await tasks.drain()
    await done
    expect(contents.getURL()).toBe(`file://${APP}/index.html#start`)
  })

  it('resolves loadFile against app.getAppPath() where the app answers one, as Electron does', () => {
    const { parts, contents } = make({ config: CONFIG })
    Object.assign(parts.app.app, { getAppPath: () => '/orivon/app/elsewhere' })
    void contents.loadFile('views/index.html')
    expect(contents.getURL()).toBe('file:///orivon/app/elsewhere/views/index.html')
  })

  it('agrees with the app core about the app path in a page with no boot', () => {
    const tasks = manualTasks()
    const env = fakeEnv(tasks, [], { global: fakeWindow(), config: null })
    const app = createAppCore(env)
    const seat: PageSeat = { foreign: false, realm: () => env.global, host: () => env.page, whenHost: async () => env.page, window: () => undefined, accept: () => {} }
    const contents = new WebContents({ ...env, ipc: fakeIpcBus(env), app }, 1, seat)
    void contents.loadFile('index.html')
    const appPath = app.app.getAppPath()
    expect(appPath).not.toBe('')
    expect(contents.getURL()).toBe(`file://${appPath}/index.html`)
  })
})

describe('webContents: the page it shows', () => {
  it('getTitle answers the document\'s own title', () => {
    const { realm, contents } = make()
    expect(contents.getTitle()).toBe('Fake page')
    realm.page.title = 'Renamed'
    expect(contents.getTitle()).toBe('Renamed')
  })

  it('send is queued until dom-ready, then delivered in order', async () => {
    const { tasks, contents, ipcRenderer, loaded } = make()
    const heard: string[] = []
    ipcRenderer.on('note', (_event: unknown, text: string) => { heard.push(text) })
    contents.once('dom-ready', () => { heard.push('dom-ready') })
    contents.send('note', 'one')
    contents.send('note', 'two')
    await tasks.drain()
    expect(heard).toEqual([])
    await loaded()
    contents.send('note', 'three')
    await tasks.drain()
    expect(heard).toEqual(['dom-ready', 'one', 'two', 'three'])
  })

  it('postMessage reaches the page as send does, with its one message', async () => {
    const { tasks, contents, ipcRenderer, loaded } = make()
    const heard: unknown[] = []
    ipcRenderer.on('port', (_event: unknown, message: unknown) => { heard.push(message) })
    contents.postMessage('port', { kind: 'early' })
    await loaded()
    contents.postMessage('port', { kind: 'late' }, [])
    await tasks.drain()
    expect(heard).toEqual([{ kind: 'early' }, { kind: 'late' }])
  })

  it('in a page nothing holds, send is delivered once the DOM is ready, with no load asked', async () => {
    const { host, domReady } = openPage()
    const { tasks, contents, ipcRenderer } = make({ page: host })
    const heard: string[] = []
    ipcRenderer.on('note', (_event: unknown, text: string) => { heard.push(text) })
    contents.send('note', 'early')
    await tasks.drain()
    expect(heard).toEqual([])
    domReady()
    await tasks.drain()
    expect(heard).toEqual(['early'])
    expect(contents.getURL()).toBe('')
  })

  it('executeJavaScript waits for the load to stop, runs the code in the page and answers its value', async () => {
    const { tasks, realm, contents } = make()
    const answer = contents.executeJavaScript('1 + 2')
    await tasks.drain()
    expect(realm.evaluated).toEqual([])
    void contents.loadURL('app://bundle/index.html')
    await tasks.drain()
    expect(realm.evaluated).toEqual(['1 + 2'])
    await expect(answer).resolves.toBe(3)
    await expect(Promise.all([contents.executeJavaScript('Promise.resolve("later")'), tasks.drain()])).resolves.toEqual(['later', undefined])
  })

  it('executeJavaScript gives the page the names a bundled main function has for process and Buffer', async () => {
    const { host } = openPage()
    const { tasks, realm, contents } = make({ page: host })
    const own = { versions: {} }
    Object.assign(realm, { process: own, Buffer: 'the class', process3: 'the page\'s' })
    const answer = contents.executeJavaScript('1 /* process2 Buffer2 process3 */')
    await tasks.drain()
    await answer
    expect(realm as unknown as Record<string, unknown>).toMatchObject({ process2: own, Buffer2: 'the class', process3: 'the page\'s' })
  })

  it('executeJavaScript rejects with what the code throws, and never runs inside the caller', async () => {
    const { host } = openPage()
    const { tasks, realm, contents } = make({ page: host })
    const failed = contents.executeJavaScript('throw new RangeError("from the page")')
    expect(realm.evaluated).toEqual([])
    const outcome = expect(failed).rejects.toThrow('from the page')
    await tasks.drain()
    await outcome
  })

  it('executeJavaScript rejects after a first load that failed, and the contents is not loading', async () => {
    const { host } = openPage()
    const { tasks, contents } = make({ page: { ...host, held: true }, accept: () => { throw new Error('no such page') } })
    await Promise.all([expect(contents.loadURL('app://bundle/index.html')).rejects.toThrow('no such page'), tasks.drain()])
    expect(contents.isLoading()).toBe(false)
    await Promise.all([expect(contents.executeJavaScript('1 + 1')).rejects.toMatchObject({ name: 'ElectronShimError' }), tasks.drain()])
  })

  it('insertCSS adds a style the key removes again', async () => {
    const { realm, contents } = make()
    const first = await contents.insertCSS('body { color: red }')
    const second = await contents.insertCSS('p { margin: 0 }')
    expect(first).not.toBe(second)
    expect(realm.styles.map((style) => [style.tag, style.textContent, style.attached])).toEqual([['style', 'body { color: red }', true], ['style', 'p { margin: 0 }', true]])
    await contents.removeInsertedCSS(first)
    expect(realm.styles.map((style) => style.textContent)).toEqual(['p { margin: 0 }'])
    await expect(contents.removeInsertedCSS('no such key')).resolves.toBeUndefined()
  })

  it('focus and reload are the page\'s own', () => {
    const { realm, contents } = make()
    contents.focus()
    contents.reload()
    expect(realm.counts).toEqual({ focus: 1, reload: 1 })
  })

  it('has no DevTools to open', () => {
    const { contents } = make()
    expect([contents.openDevTools(), contents.closeDevTools(), contents.toggleDevTools(), contents.isDevToolsOpened()]).toEqual([undefined, undefined, undefined, false])
  })

  it('answers the page\'s user agent until the app sets one', () => {
    const { contents } = make()
    expect(contents.getUserAgent()).toBe('FakeBrowser/1.0')
    contents.setUserAgent('MyApp/2.0')
    expect(contents.getUserAgent()).toBe('MyApp/2.0')
  })

  it('isLoading is true from the call of loadURL to did-stop-loading', async () => {
    const { tasks, contents } = make()
    const done = contents.loadURL('app://bundle/index.html')
    expect(contents.isLoading()).toBe(true)
    await tasks.drain()
    await done
    expect(contents.isLoading()).toBe(false)
  })

  it('isLoadingMainFrame answers as isLoading: a page is one frame', async () => {
    const { tasks, contents } = make()
    expect(contents.isLoadingMainFrame()).toBe(false)
    const done = contents.loadURL('app://bundle/index.html')
    expect(contents.isLoadingMainFrame()).toBe(true)
    await tasks.drain()
    await done
    expect(contents.isLoadingMainFrame()).toBe(false)
  })
})

describe('webContents: the focus and the history of the page', () => {
  it('isFocused answers whether the page\'s document has the focus, as the window\'s own isFocused does', () => {
    const { realm, contents } = make()
    expect(contents.isFocused()).toBe(true)
    realm.page.focused = false
    expect(contents.isFocused()).toBe(false)
  })

  it('isFocused is false where the realm has no document to ask', () => {
    const { realm, contents } = make()
    delete (realm as { document?: unknown }).document
    expect(contents.isFocused()).toBe(false)
  })

  /** A page whose site has three entries in the tab's history, the second the current one. */
  function visited (): ReturnType<typeof make> {
    const given = make()
    given.realm.visited.splice(0, 1, 'https://app.example/a', 'https://app.example/b', 'https://app.example/c')
    given.realm.at = 1
    return given
  }

  const MOVES = [
    ['webContents', (contents: WebContents) => contents],
    ['webContents.navigationHistory', (contents: WebContents) => (contents as unknown as { navigationHistory: WebContents }).navigationHistory]
  ] as const

  describe.each(MOVES)('%s', (_name, read) => {
    it('says whether the tab\'s history has an entry of the site to go to, back, forward or by an offset', () => {
      const { contents } = visited()
      const history = read(contents)
      expect([history.canGoBack(), history.canGoForward()]).toEqual([true, true])
      expect([-2, -1, 0, 1, 2].map((offset) => history.canGoToOffset(offset))).toEqual([false, true, true, true, false])
      expect([history.canGoToOffset(0.5), history.canGoToOffset(Number.NaN), history.canGoToOffset('1' as unknown as number)]).toEqual([false, false, false])
    })

    it('goBack and goForward move the tab with history.back() and history.forward(), and do nothing where the site has no entry', () => {
      const { realm, contents } = visited()
      const history = read(contents)
      expect([history.goBack(), realm.location?.href]).toEqual([undefined, 'https://app.example/a'])
      history.goBack()
      expect(realm.historyCalls).toEqual(['back'])
      expect([history.canGoBack(), history.canGoForward()]).toEqual([false, true])
      history.goForward()
      history.goForward()
      history.goForward()
      expect(realm.historyCalls).toEqual(['back', 'forward', 'forward'])
      expect(realm.location?.href).toBe('https://app.example/c')
    })

    it('goToOffset and goToIndex move with history.go(), by the offset, and do nothing for an entry the site does not have or for the page itself', () => {
      const { realm, contents } = visited()
      const history = read(contents)
      history.goToOffset(-1)
      history.goToOffset(5)
      history.goToOffset(-3)
      history.goToOffset(0)
      history.goToOffset(0.5)
      expect(realm.historyCalls).toEqual(['go -1'])
      history.goToIndex(2)
      history.goToIndex(3)
      history.goToIndex(-1)
      history.goToIndex(2)
      expect(realm.historyCalls).toEqual(['go -1', 'go 2'])
      expect(realm.location?.href).toBe('https://app.example/c')
    })
  })

  it('navigationHistory counts the entries of the site and says which one is current', () => {
    const { contents } = visited()
    const { navigationHistory } = contents as unknown as { navigationHistory: Record<string, () => unknown> }
    expect([navigationHistory.length?.(), navigationHistory.getActiveIndex?.()]).toEqual([3, 1])
  })

  it('answers as a page with no history of its own would where the realm has no Navigation API: nothing to go to, nothing moved', () => {
    const { realm, contents } = make()
    delete (realm as { navigation?: unknown }).navigation
    const { navigationHistory } = contents as unknown as { navigationHistory: Record<string, (...args: unknown[]) => unknown> }
    expect([contents.canGoBack(), contents.canGoForward(), contents.canGoToOffset(-1), navigationHistory.length?.(), navigationHistory.getActiveIndex?.()]).toEqual([false, false, false, 1, 0])
    contents.goBack()
    contents.goForward()
    contents.goToOffset(1)
    contents.goToIndex(0)
    expect(realm.historyCalls).toEqual([])
  })

  it('answers each entry\'s address and the title it was left with, and leaves removing and clearing to the browser', () => {
    const { realm, contents } = visited()
    const { navigationHistory } = contents as unknown as { navigationHistory: Record<string, (...args: unknown[]) => unknown> }
    expect(navigationHistory.getAllEntries?.()).toEqual([
      { url: 'https://app.example/a', title: '' },
      { url: 'https://app.example/b', title: 'Fake page' },
      { url: 'https://app.example/c', title: '' }
    ])
    expect([navigationHistory.getEntryAtIndex?.(2), navigationHistory.getEntryAtIndex?.(9)]).toEqual([{ url: 'https://app.example/c', title: '' }, null])
    expect([navigationHistory.removeEntryAtIndex?.(0), navigationHistory.clear?.()]).toEqual([false, undefined])
    expect(realm.visited).toHaveLength(3)
  })

  it('restores a list by replacing the current entry, pushing the rest and going back to the one asked for', async () => {
    const { realm, contents } = visited()
    const { navigationHistory } = contents as unknown as { navigationHistory: Record<string, (...args: unknown[]) => Promise<void>> }
    const entries = ['one', 'two', 'three'].map((name) => ({ url: `https://app.example/${name}`, title: name }))
    realm.historyCalls.length = 0
    await navigationHistory.restore?.({ index: 1, entries })
    expect(realm.historyCalls).toEqual(['replace /one', 'push /two', 'push /three', 'go -1'])
    await expect(navigationHistory.restore?.({ entries: [] })).rejects.toMatchObject({ name: 'ElectronShimError' })
    await expect(navigationHistory.restore?.({ entries: [{ url: 'https://elsewhere.example/', title: '' }] })).rejects.toMatchObject({ name: 'ElectronShimError' })
  })
})

describe('webContents: zoom and session, through the realm\'s electron module where it has them', () => {
  it('zooms the document with CSS where the module has no webFrame, and while the runtime is still composing it', () => {
    const { realm, contents } = make()
    expect(contents.getZoomFactor()).toBe(1)
    contents.setZoomFactor(1.5)
    expect([realm.rootStyle.zoom, contents.getZoomFactor()]).toEqual(['1.5', 1.5])
    expect(() => { contents.setZoomFactor(0) }).toThrow(expect.objectContaining({ name: 'ElectronShimError', reason: 'invalid-usage' }))

    const tasks = manualTasks()
    const early = fakeEnv(tasks, [], { global: fakeWindow(), electron: () => { throw new Error('not composed yet') } })
    const seat: PageSeat = { foreign: false, realm: () => early.global, host: () => early.page, whenHost: async () => early.page, window: () => undefined, accept: () => {} }
    const before = new WebContents({ ...early, ipc: fakeIpcBus(early), app: fakeAppCore(early) }, 1, seat)
    before.setZoomFactor(2)
    expect(before.getZoomFactor()).toBe(2)
    expect(() => { (before.session as { clearCache: () => void }).clearCache() }).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'webContents.session.clearCache' }))
  })

  it('sets and reads a zoom level, the factor 1.2 raised to it, over the same zoom as the factor', () => {
    const { realm, contents } = make()
    expect(contents.getZoomLevel()).toBe(0)
    contents.setZoomLevel(1)
    expect([realm.rootStyle.zoom, contents.getZoomFactor(), contents.getZoomLevel()]).toEqual(['1.2', 1.2, 1])
    contents.setZoomFactor(1.44)
    expect(contents.getZoomLevel()).toBeCloseTo(2, 10)
    contents.setZoomLevel(-1)
    expect(contents.getZoomFactor()).toBeCloseTo(1 / 1.2, 10)
  })

  it('zooms through the module\'s webFrame where there is one, and falls back where that one refuses', () => {
    const { realm, electron, contents } = make()
    let factor = 1
    electron.webFrame = { setZoomFactor: (value: number) => { factor = value }, getZoomFactor: () => factor }
    contents.setZoomFactor(2)
    expect([factor, contents.getZoomFactor(), realm.rootStyle.zoom]).toEqual([2, 2, undefined])
    contents.setZoomLevel(1)
    expect([factor, contents.getZoomLevel(), realm.rootStyle.zoom]).toEqual([1.2, 1, undefined])
    const refusing = (): never => { throw Object.assign(new Error('not implemented'), { name: 'ElectronShimError' }) }
    electron.webFrame = { setZoomFactor: refusing, getZoomFactor: refusing }
    contents.setZoomFactor(0.5)
    expect([realm.rootStyle.zoom, contents.getZoomFactor()]).toEqual(['0.5', 0.5])
  })

  it('session is the module\'s default session, read at each access; where there is none, its members throw by name', () => {
    const { electron, contents } = make()
    const missing = contents.session as { setProxy: () => void }
    expect(contents.session).toBe(missing)
    expect(() => { missing.setProxy() }).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'webContents.session.setProxy' }))
    // A module whose `session` is only a stand-in answers a function for any member read off it: that is no session.
    electron.session = { defaultSession: () => {} }
    expect(contents.session).toBe(missing)
    const defaultSession = { name: 'default' }
    electron.session = { defaultSession }
    expect(contents.session).toBe(defaultSession)
  })
})

describe('webContents.setWindowOpenHandler', () => {
  type Details = Parameters<Parameters<WebContents['setWindowOpenHandler']>[0]>[0]
  const open = (realm: RealmGlobal, ...args: unknown[]): unknown => (realm.open as (...given: unknown[]) => unknown)(...args)
  const click = (anchor: object | null, given: { defaultPrevented?: boolean, button?: number } = {}) => {
    const event = { defaultPrevented: given.defaultPrevented ?? false, button: given.button ?? 0, target: { closest: () => anchor }, prevented: 0, preventDefault () { event.prevented++ } }
    return event
  }

  const linkTo = (href: string, target: string | null) => ({ href, getAttribute: (name: string) => name === 'target' ? target : null })

  it('leaves window.open alone until a handler is set', () => {
    const { realm, contents } = make()
    const own = realm.open
    expect(open(realm, 'https://example.com/')).toBe(realm.popup)
    contents.setWindowOpenHandler(() => ({ action: 'allow' }))
    expect(realm.open).not.toBe(own)
  })

  it('puts a window.open to the handler: deny opens nothing and answers null', async () => {
    const { realm, contents, loaded } = make()
    const asked: Details[] = []
    contents.setWindowOpenHandler((details) => { asked.push(details); return { action: 'deny' } })
    expect(open(realm, '/docs/page.html?x=1', 'help', 'width=400,height=300')).toBeNull()
    await loaded('app://bundle/index.html')
    expect(open(realm)).toBeNull()
    expect(realm.opened).toEqual([])
    expect(asked).toEqual([
      { url: 'https://app.example/docs/page.html?x=1', frameName: 'help', features: 'width=400,height=300', disposition: 'new-window', referrer: { url: '', policy: 'strict-origin-when-cross-origin' } },
      { url: 'about:blank', frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: 'app://bundle/index.html', policy: 'strict-origin-when-cross-origin' } }
    ])
  })

  it('allow follows the browser\'s own rule: the call goes through as it was made', () => {
    const { realm, contents } = make()
    contents.setWindowOpenHandler(() => ({ action: 'allow' }))
    expect(open(realm, 'https://example.com/', '_blank', 'noopener')).toBe(realm.popup)
    expect(realm.opened).toEqual([['https://example.com/', '_blank', 'noopener']])
  })

  it('does not ask about a window the handler itself opens, nor about one that replaces this page', () => {
    const { realm, contents } = make()
    let asked = 0
    contents.setWindowOpenHandler(({ url }) => { asked++; open(realm, url, '_blank', 'noopener,noreferrer'); return { action: 'deny' } })
    expect(open(realm, 'https://example.com/a')).toBeNull()
    expect(open(realm, 'https://example.com/b', '_self')).toBe(realm.popup)
    expect(asked).toBe(1)
    expect(realm.opened).toEqual([['https://example.com/a', '_blank', 'noopener,noreferrer'], ['https://example.com/b', '_self']])
  })

  it('denies, and says why on the console, when the handler answers no action; a handler that throws is reported and denied', () => {
    const { realm, env, contents } = make()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    contents.setWindowOpenHandler((() => undefined) as never)
    expect(open(realm, 'https://example.com/')).toBeNull()
    expect(said).toHaveBeenCalledOnce()
    expect(String(said.mock.calls[0]?.[0])).toContain("'allow' or 'deny'")
    contents.setWindowOpenHandler(() => { throw new Error('handler failed') })
    expect(open(realm, 'https://example.com/')).toBeNull()
    expect(env.reported.map(String)).toEqual(['Error: handler failed'])
    expect(realm.opened).toEqual([])
  })

  it('puts a click on a link that opens a new tab to the handler, after the page\'s own listeners', () => {
    const { realm, contents } = make()
    const asked: Details[] = []
    let action: 'allow' | 'deny' = 'deny'
    contents.setWindowOpenHandler((details) => { asked.push(details); return { action } })
    const link = linkTo('https://example.com/out', '_BLANK')

    const denied = click(link)
    realm.fire('click', denied)
    expect(denied.prevented).toBe(1)

    action = 'allow'
    const allowed = click(link)
    realm.fire('click', allowed)
    expect(allowed.prevented).toBe(0)
    expect(asked).toEqual(Array(2).fill({ url: 'https://example.com/out', frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: '', policy: 'strict-origin-when-cross-origin' } }))

    for (const quiet of [click(linkTo('https://example.com/in', null)), click(null), click(link, { defaultPrevented: true }), click(link, { button: 1 })]) {
      realm.fire('click', quiet)
      expect(quiet.prevented).toBe(0)
    }
    expect(asked).toHaveLength(2)
  })

  it('is asked about a link with a named target, a <base> target, a middle click and a modified one', () => {
    const { realm, contents } = make()
    const asked: Details[] = []
    contents.setWindowOpenHandler((details) => { asked.push(details); return { action: 'deny' } })
    const named = click(linkTo('https://example.com/named', 'other'))
    realm.fire('click', named)
    const middle = click(linkTo('https://example.com/middle', null), { button: 1 })
    realm.fire('auxclick', middle)
    const held = Object.assign(click(linkTo('https://example.com/held', '_self')), { ctrlKey: true })
    realm.fire('click', held)
    Object.assign(realm.document as object, { querySelector: (selector: string) => selector === 'base[target]' ? { getAttribute: () => '_blank' } : null })
    const based = click(linkTo('https://example.com/based', null))
    realm.fire('click', based)
    expect([named, middle, held, based].map((event) => event.prevented)).toEqual([1, 1, 1, 1])
    expect(asked.map(({ url, frameName, disposition }) => [url, frameName, disposition])).toEqual([
      ['https://example.com/named', 'other', 'foreground-tab'],
      ['https://example.com/middle', '', 'background-tab'],
      ['https://example.com/held', '', 'background-tab'],
      ['https://example.com/based', '', 'foreground-tab']
    ])
  })

  it('leaves a link and a window.open that name a frame of the page to the browser', () => {
    const { realm, contents } = make()
    let asked = 0
    contents.setWindowOpenHandler(() => { asked++; return { action: 'deny' } })
    Object.assign(realm.document as object, { querySelectorAll: () => [{ getAttribute: (name: string) => name === 'name' ? 'preview' : null }] })
    const inside = click(linkTo('https://example.com/in', 'preview'))
    realm.fire('click', inside)
    expect(open(realm, 'https://example.com/in', 'preview')).toBe(realm.popup)
    expect([asked, inside.prevented]).toEqual([0, 0])
  })

  it('is asked about a form that names another window, clicked or submitted by code, and not about one that stays', () => {
    const { realm, contents } = make()
    const asked: Details[] = []
    let sent = 0
    class Form {
      constructor (readonly attributes: Record<string, string>) {}
      getAttribute (name: string): string | null { return this.attributes[name] ?? null }
      submit (): void { sent++ }
    }
    Object.assign(realm, { HTMLFormElement: Form })
    contents.setWindowOpenHandler((details) => { asked.push(details); return { action: 'deny' } })
    const submit = (form: Form) => {
      const event = { defaultPrevented: false, target: form, prevented: 0, preventDefault () { event.prevented++ } }
      realm.fire('submit', event)
      return event.prevented
    }
    const away = new Form({ target: '_blank', method: 'post', action: 'https://example.com/post' })
    expect(submit(away)).toBe(1)
    away.submit()
    const stays = new Form({ method: 'post', action: '/here' })
    expect(submit(stays)).toBe(0)
    stays.submit()
    expect(sent).toBe(1)
    expect(asked.map(({ url }) => url)).toEqual(['https://example.com/post', 'https://example.com/post'])
  })
})
