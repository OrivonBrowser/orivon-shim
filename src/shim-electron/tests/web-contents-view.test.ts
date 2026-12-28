// `WebContentsView` and `View`: a page of its own beside the tab's, in a frame of the tab's document, and the
// `contentView` of a window that draws it. The tab is a happy-dom document whose frames have realms of their own, and
// the runtime is the one a page with no boot starts, over the package's own parts (`factories.ts`).
//
// What this DOM cannot show, and only a browser can: that the site's policy lets the tab frame `about:blank` and its
// own pages, what a frame laid out and never painted is given (animation frames, timers), and how a shown frame looks.

import { afterEach, vi, describe, expect, it } from 'vitest'
import { REAL_FACTORIES, createPageHost } from '../factories.js'
import { startPageRuntime, type ElectronModule } from '../runtime.js'
import { VIEW_MARK } from '../view-frame.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { openIsolatedFrames, startFittedRuntime, type IsolatedFrames } from './support/isolated-frame.js'
import { pageOrivon } from './support/real-page.js'
import { guestElement, type GuestElement } from './support/guest-element.js'
import { nodeLayerFor, proxyOn } from './support/proxied-session.js'

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

interface Tab {
  readonly held: HeldPage
  readonly electron: ElectronModule
  readonly reported: unknown[]
}

/** A page with no boot at `http://site.test`, whose runtime is composed over the package's own parts. */
async function tab (): Promise<Tab> {
  const held = await openPage({ html: '<!doctype html><html><head><title>Tab</title></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  const reported: unknown[] = []
  Object.assign(held.global, { orivon: pageOrivon(), reportError: (error: unknown) => { reported.push(error) } })
  const runtime = startPageRuntime(REAL_FACTORIES, createPageHost, held.global)
  return { held, electron: runtime.require('electron') as ElectronModule, reported }
}

/** A page a build fitted, whose runtime knows the script an isolated page starts with. */
async function fitted (): Promise<Tab & { readonly frames: IsolatedFrames }> {
  const held = await openPage({ html: '<!doctype html><html><head><title>Tab</title></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  const reported: unknown[] = []
  Object.assign(held.global, { orivon: pageOrivon(), reportError: (error: unknown) => { reported.push(error) } })
  const frames = openIsolatedFrames(held, pages)
  return { held, frames, reported, electron: startFittedRuntime(held).require('electron') as ElectronModule }
}

/** The frame of the view whose `webContents` has `id`, or `null`. */
const frameOf = (held: HeldPage, id: number): HTMLIFrameElement | null => held.document.querySelector(`iframe[${VIEW_MARK}="${String(id)}"]`)

/** What a test compares of a frame's place: left, top, width, height, whether it is painted and takes the pointer. */
function placeOf (frame: HTMLIFrameElement | null): [string, string, string, string, string, string] | undefined {
  if (frame === null) return undefined
  const read = (name: string): string => frame.style.getPropertyValue(name)
  return [read('left'), read('top'), read('width'), read('height'), read('visibility'), read('pointer-events')]
}

const BLANK_PAGE = 'data:text/html,<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>'

describe('WebContentsView', () => {
  it('is a View with a webContents of its own, in the session its webPreferences name, among every webContents of the app', async () => {
    const { electron } = await tab()
    const created: unknown[] = []
    electron.app.on('web-contents-created', (_event: unknown, contents: unknown) => { created.push(contents) })
    const window = new electron.BrowserWindow()
    const view = new electron.WebContentsView()
    expect(view).toBeInstanceOf(electron.View)
    expect(view.webContents.id).toBeGreaterThan(window.webContents.id)
    expect(view.webContents).not.toBe(window.webContents)
    expect(view.webContents.session).toBe(electron.session.defaultSession)
    expect(created.at(-1)).toBe(view.webContents)

    const potoken = electron.session.fromPartition('potoken', { cache: false })
    expect(new electron.WebContentsView({ webPreferences: { session: potoken } }).webContents.session).toBe(potoken)
    expect(new electron.WebContentsView({ webPreferences: { partition: 'potoken' } }).webContents.session).toBe(potoken)

    expect(electron.webContents.getAllWebContents()).toContain(view.webContents)
    expect(electron.webContents.fromId(view.webContents.id)).toBe(view.webContents)
    expect(view.webContents.isDestroyed()).toBe(false)
    expect(view.children).toEqual([])
    expect([view.getBounds(), view.getVisible()]).toEqual([{ x: 0, y: 0, width: 0, height: 0 }, true])
  })

  it('loads about:blank in a frame of its own, fires the load events in order, and runs code there in the frame\'s realm, which has no Node', async () => {
    const { held, electron } = await tab()
    const view = new electron.WebContentsView()
    const { webContents } = view
    const events: string[] = []
    for (const name of ['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading']) {
      webContents.on(name, () => { events.push(name) })
    }
    await webContents.loadURL('about:blank')
    expect(events).toEqual(['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading'])
    expect(webContents.getURL()).toBe('about:blank')

    const frame = frameOf(held, webContents.id)
    expect(frame?.parentNode).toBe(held.document.documentElement)
    // Unattached: laid out at its bounds, never painted, out of reach.
    expect(placeOf(frame)?.slice(4)).toEqual(['hidden', 'none'])
    expect([frame?.getAttribute('aria-hidden'), frame?.getAttribute('tabindex')]).toEqual(['true', '-1'])

    const answer = await webContents.executeJavaScript('document.title = "worker"; window.ran = 1; [typeof require, typeof process, window === top]')
    expect(answer).toEqual(['undefined', 'undefined', false])
    expect((frame?.contentWindow as unknown as { ran?: number }).ran).toBe(1)
    expect((held.global as { ran?: number }).ran).toBeUndefined()
    expect(webContents.getTitle()).toBe('worker')
    await expect(webContents.executeJavaScript('Promise.resolve(6 * 7)')).resolves.toBe(42)
    await expect(webContents.executeJavaScript('Promise.reject(new Error("no"))')).rejects.toThrow('no')
  })

  it('shows a data: address of HTML in a frame that shares no origin with the app, with the baseURLForDataURL it was loaded with as the document\'s base', async () => {
    const { held, electron, frames } = await fitted()
    const view = new electron.WebContentsView()
    await view.webContents.loadURL(BLANK_PAGE, { baseURLForDataURL: 'https://www.example.com/' })
    expect(view.webContents.getURL()).toBe(BLANK_PAGE)
    await expect(view.webContents.executeJavaScript('[document.documentElement.lang, document.baseURI, new URL("api/x", document.baseURI).href]'))
      .resolves.toEqual(['en', 'https://www.example.com/', 'https://www.example.com/api/x'])
    const frame = frameOf(held, view.webContents.id)
    expect(frame?.getAttribute('sandbox')).toMatch(/allow-scripts/)
    expect(frame?.getAttribute('sandbox')).not.toMatch(/allow-same-origin|allow-popups|allow-top-navigation/)
    expect([frame?.getAttribute('aria-hidden'), placeOf(frame)?.slice(4)]).toEqual(['true', ['hidden', 'none']])
    await expect(view.webContents.executeJavaScript('Promise.reject(new TypeError("no"))')).rejects.toThrow('no')

    const encoded = new electron.WebContentsView()
    await encoded.webContents.loadURL(`data:text/html;base64,${Buffer.from('<p id="said">héllo</p>').toString('base64')}`)
    await expect(encoded.webContents.executeJavaScript('document.getElementById("said").textContent')).resolves.toBe('héllo')
    view.webContents.close()
    expect(frameOf(held, view.webContents.id)).toBe(null)
  })

  it('runs the scripts of a data: page in their order, tells its title, and refuses by name to run code in one no build fitted', async () => {
    const { electron, frames } = await fitted()
    const view = new electron.WebContentsView()
    const titles: string[] = []
    view.webContents.on('page-title-updated', (_event: unknown, title: string) => { titles.push(title) })
    await view.webContents.loadURL(`data:text/html,${encodeURIComponent('<title>one</title><script>window.said = ["first"]; var kept = 1</script><body><script>said.push("second " + kept); document.title = "two"</script></body>')}`)
    expect(frames.errors).toEqual([])
    await expect(view.webContents.executeJavaScript('window.said')).resolves.toEqual(['first', 'second 1'])
    expect([view.webContents.getTitle(), titles.at(-1)]).toEqual(['two', 'two'])

    const bare = await tab()
    openIsolatedFrames(bare.held, pages)
    const apart = new bare.electron.WebContentsView()
    await apart.webContents.loadURL(BLANK_PAGE)
    await expect(apart.webContents.executeJavaScript('1')).rejects.toThrow('only a page a build gave the Electron runtime')
  })

  it('refuses by name a page of another site, a data: address that is not HTML, and an address that is none of the pages the app lists', async () => {
    const { held, electron } = await tab()
    const refused = async (address: string, keeps = ''): Promise<Record<string, unknown>> => {
      const view = new electron.WebContentsView()
      const error = await view.webContents.loadURL(address).catch((thrown: unknown) => thrown) as Record<string, unknown>
      expect(frameOf(held, view.webContents.id)).toBeNull()
      expect(view.webContents.getURL()).toBe(keeps)
      return error
    }
    // Another site is refused once the grants are read, so the address asked for is the one it answers.
    const other = await refused('https://www.example.com/watch', 'https://www.example.com/watch')
    expect(other).toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'webContents.loadURL' })
    expect(String(other.message)).toContain('another site')
    expect(String((await refused('data:image/png;base64,iVBORw0KGgo=')).message)).toContain('a data: address of HTML')
    expect(String((await refused('file:///orivon/app/static/other.html')).message)).toContain('none of the pages this app lists')
  })

  it('is drawn over the tab\'s page at its bounds while it is in the first window\'s contentView and visible, and hidden otherwise', async () => {
    const { held, electron } = await tab()
    const window = new electron.BrowserWindow()
    const { contentView } = window
    expect(contentView).toBeInstanceOf(electron.WebContentsView)
    expect(contentView.webContents).toBe(window.webContents)
    expect(window.getContentView()).toBe(contentView)

    const view = new electron.WebContentsView()
    view.setBounds({ x: 10, y: 20, width: 300, height: 200 })
    await view.webContents.loadURL('about:blank')
    const frame = frameOf(held, view.webContents.id)
    expect(placeOf(frame)).toEqual(['10px', '20px', '300px', '200px', 'hidden', 'none'])

    contentView.addChildView(view)
    expect(contentView.children).toEqual([view])
    expect(placeOf(frame)).toEqual(['10px', '20px', '300px', '200px', 'visible', 'auto'])
    expect(frame?.hasAttribute('aria-hidden')).toBe(false)

    view.setVisible(false)
    expect([view.getVisible(), placeOf(frame)?.[4]]).toEqual([false, 'hidden'])
    view.setVisible(true)
    view.setBounds({ x: 0, y: 0, width: 640, height: 480 })
    expect(placeOf(frame)).toEqual(['0px', '0px', '640px', '480px', 'visible', 'auto'])

    // A view inside a view sits at its parent's place plus its own, and is shown only while the parent is.
    const panel = new electron.View()
    panel.setBounds({ x: 5, y: 7, width: 800, height: 600 })
    panel.addChildView(view)
    expect(contentView.children).toEqual([])
    contentView.addChildView(panel)
    expect(placeOf(frame)).toEqual(['5px', '7px', '640px', '480px', 'visible', 'auto'])
    panel.setVisible(false)
    expect(placeOf(frame)?.[4]).toBe('hidden')
    panel.setVisible(true)

    // Stacked as Electron stacks them: a later child over an earlier one, and one added again goes to the top.
    const other = new electron.WebContentsView()
    await other.webContents.loadURL('about:blank')
    panel.addChildView(other)
    const z = (shown: HTMLIFrameElement | null): number => Number(shown?.style.getPropertyValue('z-index'))
    const otherFrame = frameOf(held, other.webContents.id)
    expect(z(otherFrame)).toBeGreaterThan(z(frame))
    panel.addChildView(view)
    expect(panel.children).toEqual([other, view])
    expect(z(frame)).toBeGreaterThan(z(otherFrame))
    expect(() => { view.addChildView(panel) }).toThrow('cannot be added to itself or to a view it holds')

    panel.removeChildView(view)
    expect(placeOf(frame)?.[4]).toBe('hidden')
    panel.removeChildView(view)
    expect(contentView.getBounds()).toEqual({ x: 0, y: 0, width: window.getContentSize()[0], height: window.getContentSize()[1] })
  })

  it('puts the windows its page asks for to its own window-open handler', async () => {
    const { electron } = await tab()
    const view = new electron.WebContentsView()
    const asked: unknown[] = []
    view.webContents.setWindowOpenHandler((details: unknown) => { asked.push(details); return { action: 'deny' } })
    await view.webContents.loadURL('about:blank')
    await expect(view.webContents.executeJavaScript('window.open("https://www.example.com/", "_blank")')).resolves.toBeNull()
    expect(asked).toMatchObject([{ url: 'https://www.example.com/', frameName: '', disposition: 'foreground-tab' }])
  })

  it('close() takes the frame away and destroys the webContents; the tab\'s does nothing', async () => {
    const { held, electron } = await tab()
    const window = new electron.BrowserWindow()
    const view = new electron.WebContentsView()
    window.contentView.addChildView(view)
    await view.webContents.loadURL('about:blank')
    const { webContents } = view
    let destroyed = 0
    webContents.on('destroyed', () => { destroyed++ })
    webContents.close({ waitForBeforeUnload: false })
    webContents.close()
    expect([frameOf(held, webContents.id), destroyed, webContents.isDestroyed()]).toEqual([null, 1, true])
    expect(() => webContents.executeJavaScript('1')).toThrow(new TypeError('Object has been destroyed'))
    expect(() => webContents.loadURL('about:blank')).toThrow(new TypeError('Object has been destroyed'))
    expect(electron.webContents.getAllWebContents()).not.toContain(webContents)

    window.webContents.close()
    expect(window.webContents.isDestroyed()).toBe(false)
  })

  it('a later load puts another page in the view, and one it cannot show leaves the page there', async () => {
    const { electron } = await tab()
    const { webContents } = new electron.WebContentsView()
    await webContents.loadURL('about:blank')
    await webContents.loadURL(BLANK_PAGE)
    expect(webContents.getURL()).toBe(BLANK_PAGE)
    await webContents.loadURL('about:blank')
    await expect(webContents.loadURL('app://nowhere/x.html')).rejects.toMatchObject({ name: 'ElectronShimError', api: 'webContents.loadURL' })
    expect(await webContents.executeJavaScript('1 + 1')).toBe(2)
  })

  it('closed while it loads: the load rejects as Electron\'s does, and no event of it follows', async () => {
    const { electron } = await tab()
    const { webContents } = new electron.WebContentsView()
    const heard: string[] = []
    for (const name of ['did-start-loading', 'did-fail-load', 'did-stop-loading']) webContents.on(name, () => { heard.push(name) })
    const load = webContents.loadURL(BLANK_PAGE)
    webContents.close()
    await expect(load).rejects.toMatchObject({ code: 'ERR_FAILED', errno: -2 })
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    expect(heard).toEqual([])
  })
})

describe('electron.View', () => {
  it('holds views and keeps its bounds, which setBounds announces in a later task', async () => {
    const { electron } = await tab()
    const view = new electron.View()
    const heard: unknown[] = []
    view.on('bounds-changed', () => { heard.push(view.getBounds()) })
    view.setBounds({ x: 1.4, y: 2, width: 30, height: 'tall' })
    expect(view.getBounds()).toEqual({ x: 1, y: 2, width: 30, height: 0 })
    expect(heard).toEqual([])
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
    expect(heard).toEqual([{ x: 1, y: 2, width: 30, height: 0 }])
    expect(() => { view.setBounds(null) }).toThrow(TypeError)
    expect(() => { view.addChildView({}) }).toThrow(TypeError)
  })
})

describe('a view of a session with a proxy, sent to another site', () => {
  let session: () => any
  async function sent (proxied: boolean, first?: (electron: any) => void): Promise<{ made: GuestElement[], load: Promise<unknown> }> {
    const { held, electron } = await tab()
    session = () => { nodeLayerFor(held.global); return electron.session.defaultSession }
    const made: GuestElement[] = []
    guestElement(held, made)
    const { app: own } = held.global.orivon as unknown as { app: { manifest: () => Promise<Record<string, unknown>> } }
    const { manifest } = own
    own.manifest = async () => ({ ...await manifest(), capabilities: { web: { embed: { origins: ['https://other.test'] } } } })
    if (proxied) proxyOn(electron.session.defaultSession)
    first?.(electron)
    const view = new electron.WebContentsView()
    return { made, load: view.webContents.loadURL('https://other.test/a') }
  }

  it('has no <webview> of the browser\'s made for it, and says the proxy failed', async () => {
    const { made, load } = await sent(true)
    await expect(load).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect(made.length).toBe(0)
  })

  it('takes down one shown before the proxy is set, as setProxy resolves', async () => {
    const { made, load } = await sent(false)
    await new Promise<void>((resolve) => { const look = (): void => { if (made.length > 0) resolve(); else setTimeout(look, 1) }; look() })
    made[0]!.ready()
    const failed = expect(load).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    await session().setProxy({ proxyRules: '127.0.0.1:9' })
    await failed
    expect(made[0]!.isConnected).toBe(false)
  })

  it('says so where the app handles the scheme itself, whose handler a view does not ask', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { made, load } = await sent(false, (electron) => { electron.protocol.handle('https', () => new Response('mine')) })
    void load.catch(() => {})
    await new Promise<void>((resolve) => { const look = (): void => { if (made.length > 0) resolve(); else setTimeout(look, 1) }; look() })
    expect(warned.mock.calls.map(([message]) => String(message))).toEqual([expect.stringContaining('handler for it is not asked')])
    warned.mockRestore()
  })

  it('with no proxy is shown in one, as before', async () => {
    const { made, load } = await sent(false)
    void load.catch(() => {})
    await new Promise<void>((resolve) => { const look = (): void => { if (made.length > 0) resolve(); else setTimeout(look, 1) }; look() })
    expect(made[0]?.getAttribute('src')).toBe('https://other.test/a')
  })
})
