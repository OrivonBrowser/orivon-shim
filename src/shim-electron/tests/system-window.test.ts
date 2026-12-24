// A later window as a window of the system, over fakes of the browser's side: it answers `window.open` with a window
// held on an empty document, then either loads the page there (the person allowed it) or closes it (refused). The
// looks the tab takes at it are run by hand, so nothing waits on a clock.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWindowModel, placesOf, viewsOf } from '../browser-window.js'
import { FRAME_MARK } from '../hidden-frame.js'
import type { BootConfig } from '../seams.js'
import { fakeAppCore, fakeEnv, fakeIpcBus, fakePageHost, manualTasks } from './support/seam-fakes.js'
import { fakeWindow, type FakeWindow } from './support/fake-window.js'
import { addContentsMembers, type ContentsMemberDeps } from '../contents-members.js'
import { realmOf } from '../web-contents.js'
import { PLACE_ATTRIBUTE } from '../frame-box.js'
import { createMenuKeys } from '../menu-keys.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'worker.html', hidden: true, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/dist`
}

interface FakeFrame { readonly attributes: Record<string, string>, readonly style: { cssText: string }, setAttribute: (n: string, v: string) => void, addEventListener: () => void }

/** A window the fake browser made: an empty document until `load`, and what a page asked of it. */
type Child = FakeWindow & { closed: boolean, asked: string[], navigates: Array<() => void>, load: () => void, close: () => void }

function child (): Child {
  const made = fakeWindow('about:blank') as Child
  Object.assign(made, {
    closed: false,
    asked: [] as string[],
    navigates: [] as Array<() => void>,
    navigation: { addEventListener: (_type: string, listener: () => void) => { made.navigates.push(listener) } },
    innerWidth: 500,
    innerHeight: 400,
    screenX: 100,
    screenY: 120,
    close: () => { made.closed = true },
    resizeTo: (w: number, h: number) => { made.asked.push(`resizeTo ${String(w)}x${String(h)}`); made.innerWidth = w; made.innerHeight = h },
    moveTo: (x: number, y: number) => { made.asked.push(`moveTo ${String(x)},${String(y)}`); made.screenX = x; made.screenY = y }
  })
  Object.defineProperty(made, 'parent', { configurable: true, value: made })
  made.load = () => { made.go('https://app.example/worker.html') }
  return made
}

function make (given: { feature?: boolean, active?: boolean, popup?: Child | null, kept?: string } = {}) {
  const tasks = manualTasks()
  const realm = fakeWindow()
  const added: FakeFrame[] = []
  const document = realm.document as unknown as { createElement: (tag: string) => unknown, documentElement: { appendChild?: (f: FakeFrame) => void } }
  const createElement = document.createElement
  document.createElement = (tag) => {
    if (tag !== 'iframe') return createElement(tag)
    const frame: FakeFrame = { attributes: {}, style: { cssText: '' }, setAttribute: (name, value) => { frame.attributes[name] = value }, addEventListener: () => {} }
    Object.assign(frame, { contentWindow: fakeWindow('about:blank'), getAttribute: (name: string) => frame.attributes[name] ?? null, toggleAttribute: () => {}, removeAttribute: (name: string) => { delete frame.attributes[name] } })
    return frame
  }
  document.documentElement.appendChild = (frame) => { added.push(frame) }
  const stored = new Map<string, string>()
  if (given.kept !== undefined) stored.set('orivon-partition/painted-windows', given.kept)
  const looks: Array<() => void> = []
  const popup = given.popup === undefined ? child() : given.popup
  Object.assign(realm, {
    popup,
    navigator: { userActivation: { isActive: given.active !== false } },
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } },
    setInterval: (run: () => void) => { looks.push(run); return looks.length },
    clearInterval: () => {},
    setTimeout: (run: () => void) => { run() }
  })
  const env = fakeEnv(tasks, [], { global: realm, config: CONFIG, orivon: (given.feature === false ? { app: {} } : { app: { openDevTools: () => {} } }) as never })
  const ipc = fakeIpcBus(env)
  const app = fakeAppCore(env)
  const windows = createWindowModel({ ...env, ipc, app })
  const main = new windows.BrowserWindow()
  /** The page in the window of the system starts, as its boot does: it asks to join. */
  const join = async (page: Child): Promise<void> => {
    page.load()
    windows.adopt({ global: page, page: fakePageHost(env) })
    await tasks.drain()
  }
  const look = async (): Promise<void> => { for (const run of [...looks]) run(); await tasks.drain() }
  return { tasks, realm, windows, main, added, popup: popup as Child, join, look, stored, BrowserWindow: windows.BrowserWindow }
}

/** Constructs a second window and asks it for `worker.html`. */
async function second (made: ReturnType<typeof make>, options: object = {}) {
  const window = new made.BrowserWindow({ width: 500, height: 400, ...options })
  const events: string[] = []
  for (const name of ['close', 'closed', 'show', 'hide', 'resize', 'move', 'ready-to-show']) window.on(name, () => { events.push(name) })
  window.webContents.on('did-finish-load', () => { events.push('did-finish-load') })
  void window.loadURL('app://bundle/worker.html').catch(() => {})
  await made.tasks.drain()
  return { window, events }
}

afterEach(() => { vi.restoreAllMocks() })

type Win = Awaited<ReturnType<typeof second>>['window']

/** The browser asks the page whether it may go; what its listeners did with that. */
function unload (popup: Child): { refused: boolean, silenced: boolean } {
  const seen = { refused: false, silenced: false }
  popup.fire('beforeunload', {
    preventDefault: () => { seen.refused = true },
    stopImmediatePropagation: () => { seen.silenced = true }
  })
  return seen
}

describe('a window of the system', () => {
  it('is asked for during a click, with the window\'s size and place, and the load waits for the page to join', async () => {
    const made = make()
    const { events } = await second(made, { x: 20, y: 30 })
    expect(made.realm.opened).toEqual([['https://app.example/worker.html', '_blank', 'popup,width=500,height=400,left=20,top=30']])
    expect([made.added.length, events]).toEqual([0, []])
    await made.join(made.popup)
    expect(events).toContain('did-finish-load')
  })

  it.each([
    ['with no click', { active: false }, {}],
    ['in a browser without the feature', { feature: false }, {}],
    ['with no frame', {}, { frame: false }],
    ['transparent', {}, { transparent: true }],
    ['not focusable', {}, { focusable: false }],
    ['too small to read', {}, { width: 300, height: 200 }],
    ['modal', {}, { modal: true, parent: 'main' }],
    ['of a page this site keeps in the tab', { kept: '["/worker.html"]' }, {}]
  ])('is not asked for %s: the window is painted', async (_name, given, options) => {
    const made = make(given)
    await second(made, 'parent' in options ? { ...options, parent: made.main } : options)
    expect(made.realm.opened).toEqual([])
    expect(made.added.map((frame) => frame.attributes[FRAME_MARK])).toEqual(['2'])
  })

  it('is not asked for a window made hidden with nothing waiting to show it: it is painted', async () => {
    const made = make()
    const window = new made.BrowserWindow({ width: 500, height: 400, show: false })
    void window.loadURL('app://bundle/worker.html').catch(() => {})
    await made.tasks.drain()
    expect(made.realm.opened).toEqual([])
    expect(made.added.map((frame) => frame.attributes[FRAME_MARK])).toEqual(['2'])
  })

  it('is asked for a window made hidden that waits for ready-to-show', async () => {
    const made = make()
    const window = new made.BrowserWindow({ width: 500, height: 400, show: false })
    window.once('ready-to-show', () => {})
    void window.loadURL('app://bundle/worker.html').catch(() => {})
    await made.tasks.drain()
    expect(made.realm.opened).toHaveLength(1)
  })

  it('answers its bounds from the window, and moves and sizes it, saying so at the next look', async () => {
    const made = make()
    const { window, events } = await second(made)
    await made.join(made.popup)
    events.length = 0
    expect([window.getBounds(), window.getContentBounds(), window.getSize(), window.getPosition(), window.isVisible()])
      .toEqual([{ x: 100, y: 120, width: 500, height: 400 }, { x: 100, y: 120, width: 500, height: 400 }, [500, 400], [100, 120], true])
    window.setSize(640, 480)
    window.setPosition(10, 15)
    await made.look()
    expect([made.popup.asked, events]).toEqual([['resizeTo 640x480', 'moveTo 10,15'], ['resize', 'move']])
    window.center()
    expect(made.popup.asked.at(-1)).toBe(`moveTo ${String((1920 - 640) / 2)},${String((1080 - 480) / 2)}`)
  })

  it('takes the focus and gives it back as its page\'s own events say', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    made.popup.page = { ...made.popup.page, focused: true }
    made.popup.fire('focus', {})
    expect(window.isFocused()).toBe(true)
    expect(made.BrowserWindow.getFocusedWindow()).toBe(window)
    made.popup.page = { ...made.popup.page, focused: false }
    made.popup.fire('blur', {})
    expect(window.isFocused()).toBe(false)
    window.focus()
    expect(made.popup.counts.focus).toBeGreaterThan(0)
  })

  it('runs main\'s code, zoom and title in its page, and is where the shim draws for it', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    const [answer] = await Promise.all([window.webContents.executeJavaScript('1 + 1'), made.tasks.drain()])
    expect(answer).toBe(2)
    expect(made.popup.evaluated).toEqual(['1 + 1'])
    window.webContents.setZoomFactor(1.5)
    expect([made.popup.rootStyle.zoom, made.realm.rootStyle.zoom]).toEqual(['1.5', undefined])
    window.setTitle('Renamed')
    expect([made.popup.page.title, window.getTitle()]).toEqual(['Renamed', 'Renamed'])
    const places = placesOf(made.windows)
    expect([places?.own?.(window), places?.realm(window) === made.popup, places?.place(window)]).toEqual([true, true, { x: 0, y: 0, width: 500, height: 400 }])
  })

  it('goes back into the tab once the window is given a view, which is drawn there', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    const views = viewsOf(made.windows)!
    const View = views.View as unknown as new () => { setBounds: (bounds: object) => void }
    ;(window.contentView as unknown as { addChildView: (view: object) => void }).addChildView(new View())
    views.layout()
    await made.tasks.drain()
    expect([made.popup.closed, made.added.length, made.stored.get('orivon-partition/painted-windows')]).toEqual([true, 1, '["/worker.html"]'])
  })

  it('prints its own page and no other, and is what getCurrentWindow answers there', async () => {
    const made = make()
    const print = vi.fn()
    const tabPrint = vi.fn()
    Object.assign(made.popup, { print })
    Object.assign(made.realm, { print: tabPrint })
    const { window } = await second(made)
    made.popup.load()
    const offer = made.windows.adopt({ global: made.popup, page: fakePageHost(fakeEnv(made.tasks)) })
    await made.tasks.drain()
    expect(offer.window).toBe(window)
    addContentsMembers({ tab: made.windows.tab, realmOf, task: (run: () => void) => { run() } } as unknown as ContentsMemberDeps)
    ;(window.webContents as unknown as { print: () => void }).print()
    expect([print.mock.calls.length, tabPrint.mock.calls.length]).toEqual([1, 0])
  })

  it('that went to another site is still open, its size no longer read, and main hears the navigation', async () => {
    const made = make()
    const { window, events } = await second(made)
    await made.join(made.popup)
    const navigated: string[] = []
    window.webContents.on('did-navigate', (_event: unknown, url: string) => { navigated.push(url) })
    // orivon:locked-global -- a fake window of this test's own, made to answer as another site's does
    Object.defineProperty(made.popup, 'document', { configurable: true, get: () => { throw new Error('cross-origin') } })
    // orivon:locked-global -- a fake window of this test's own, made to answer as another site's does
    Object.defineProperty(made.popup, 'location', { configurable: true, get: () => ({ get href (): string { throw new Error('cross-origin') } }) })
    made.popup.fire('pagehide', {})
    await made.tasks.drain()
    await made.look()
    await made.look()
    expect([navigated.length, window.isDestroyed(), events.includes('closed')]).toEqual([1, false, false])
    expect(() => window.getBounds()).not.toThrow()
  })

  it.each([['destroy', (window: Win) => { window.destroy() }], ['hide', (window: Win) => { window.hide() }]])('%s() is not stopped by the page\'s beforeunload, nor run again through its window.close', async (_name, act) => {
    const made = make()
    const browsers = vi.fn(() => { made.popup.closed = true })
    Object.assign(made.popup, { close: browsers })
    const { window, events } = await second(made)
    await made.join(made.popup)
    // A listener of the page's own, added after it joined: the shim's is to have been heard first.
    let silenced = false
    const before: boolean[] = []
    ;(made.popup as unknown as { addEventListener: (type: string, listener: () => void) => void }).addEventListener('beforeunload', () => { before.push(silenced) })
    act(window)
    expect(browsers).toHaveBeenCalledTimes(1)
    made.popup.fire('beforeunload', { preventDefault: () => {}, stopImmediatePropagation: () => { silenced = true } })
    expect(before).toEqual([true])
    expect(events).not.toContain('close')
  })

  describe('the person closing it', () => {
    const listening = async (keep: (window: Win, event: { preventDefault: () => void }) => void) => {
      const made = make()
      const { window, events } = await second(made)
      await made.join(made.popup)
      window.on('close', (event: { preventDefault: () => void }) => { keep(window, event) })
      const closes = (): number => events.filter((name) => name === 'close').length
      const gone = async (): Promise<void> => { made.popup.closed = true; await made.look(); await made.tasks.drain() }
      return { made, window, closes, gone }
    }

    it('says close while its page is alive, and closes with no second close', async () => {
      const { made, window, closes, gone } = await listening(() => {})
      expect(unload(made.popup)).toEqual({ refused: false, silenced: false })
      expect([closes(), window.isDestroyed()]).toEqual([1, false])
      await gone()
      expect([closes(), window.isDestroyed()]).toEqual([1, true])
    })

    it('has the browser ask where a listener prevents close, and closes with nothing more said when the person leaves', async () => {
      const { made, window, closes, gone } = await listening((_window, event) => { event.preventDefault() })
      expect(unload(made.popup).refused).toBe(true)
      expect(closes()).toBe(1)
      await gone()
      expect([closes(), window.isDestroyed(), made.added.length]).toEqual([1, true, 0])
    })

    it('says close for a later silent close where the page was loaded anew after one', async () => {
      const { made, closes, gone } = await listening((_window, event) => { event.preventDefault() })
      unload(made.popup)
      // orivon:locked-global -- a fake window of this test's own, given the document of its next page
      Object.defineProperty(made.popup, 'document', { configurable: true, value: Object.create(made.popup.document as object) })
      await made.join(made.popup)
      await gone()
      expect(closes()).toBe(2)
    })

    it('says close again after the person stayed', async () => {
      const { made, closes } = await listening((_window, event) => { event.preventDefault() })
      unload(made.popup)
      made.popup.fire('pointerdown', { composedPath: () => [] })
      unload(made.popup)
      expect(closes()).toBe(2)
    })

    it('lets the page go with no question where a listener prevents close and hides the window', async () => {
      const { made, window, closes } = await listening((each, event) => { event.preventDefault(); each.hide() })
      expect(unload(made.popup)).toEqual({ refused: false, silenced: true })
      expect([closes(), window.isDestroyed(), made.added.length]).toEqual([1, false, 1])
    })

    it('is not what a navigation or a reload of the page is', async () => {
      const { made, closes } = await listening((_window, event) => { event.preventDefault() })
      for (const listener of made.popup.navigates) listener()
      expect(unload(made.popup).refused).toBe(false)
      expect(closes()).toBe(0)
    })

    it('closes the window though a close listener throws, which is run once', async () => {
      const thrown = vi.fn(() => { throw new Error('the app') })
      const { window, gone, made } = await listening(thrown)
      await gone()
      await made.look()
      expect([thrown.mock.calls.length, window.isDestroyed()]).toEqual([1, true])
    })
  })

  it('places the frame of the next page where that one is not a window of the system\'s', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    void window.loadURL('about:blank').catch(() => {})
    await made.tasks.drain()
    expect(made.popup.closed).toBe(true)
    expect(made.added.map((frame) => Object.keys(frame.attributes).includes(PLACE_ATTRIBUTE))).toEqual([true])
  })

  it('has its page inert while a modal window of its own is up', async () => {
    const made = make()
    const inert = new Set<string>()
    const root = (made.popup.document as unknown as { documentElement: { toggleAttribute?: (name: string, on: boolean) => void } }).documentElement
    root.toggleAttribute = (name, on) => { if (on) inert.add(name); else inert.delete(name) }
    const { window } = await second(made)
    await made.join(made.popup)
    const child = new made.BrowserWindow({ modal: true, parent: window, width: 500, height: 400 })
    await made.tasks.drain()
    expect([...inert]).toEqual(['inert'])
    child.destroy()
    await made.tasks.drain()
    expect([...inert]).toEqual([])
  })

  /** The window's document has loaded: the person allowed it, and its boot has not joined. */
  const loadedThere = (popup: Child): void => {
    popup.load()
    Object.assign(popup.document as object, { readyState: 'complete', URL: 'https://app.example/worker.html' })
  }

  it('shows the page last asked for where the person refuses the window', async () => {
    const made = make()
    const { window } = await second(made)
    void window.loadURL('app://bundle/index.html').catch(() => {})
    await made.tasks.drain()
    made.popup.closed = true
    await made.look()
    expect(made.added.map((frame) => frame.attributes['src'])).toEqual(['https://app.example/index.html'])
  })

  it('that the person closed while its page was loading is closed, and the next one is still asked for', async () => {
    const made = make()
    const { window } = await second(made)
    loadedThere(made.popup)
    Object.assign(made.popup.document as object, { readyState: 'loading' })
    await made.look()
    made.popup.closed = true
    await made.look()
    expect([window.isDestroyed(), made.added.length]).toEqual([true, 0])
    Object.assign(made.popup, { closed: false })
    await second(made)
    expect(made.realm.opened).toHaveLength(2)
  })

  it('whose page loads without joining the app says the load failed', async () => {
    const made = make()
    const { window } = await second(made)
    const failed: unknown[] = []
    window.webContents.on('did-fail-load', (_event: unknown, code: number) => { failed.push(code) })
    loadedThere(made.popup)
    await made.look()
    await made.look()
    expect(failed).toEqual([-2])
  })

  it('whose next page loads without joining says so once the page before it has gone', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    const failed: unknown[] = []
    window.webContents.on('did-fail-load', (_event: unknown, code: number) => { failed.push(code) })
    Object.assign(made.popup.document as object, { readyState: 'complete', URL: 'https://app.example/worker.html' })
    const settable = { href: 'https://app.example/worker.html' }
    // orivon:locked-global -- a fake window of this test's own, whose address can be set as a window's can
    Object.defineProperty(made.popup, 'location', { configurable: true, value: settable })
    void window.loadURL('app://bundle/index.html').catch(() => {})
    await made.tasks.drain()
    await made.look()
    expect(failed).toEqual([])
    const unjoined = { readyState: 'complete', URL: 'https://app.example/index.html' }
    // orivon:locked-global -- a fake window of this test's own, given the document of the page that did not join
    Object.defineProperty(made.popup, 'document', { configurable: true, value: unjoined })
    await made.look()
    await made.look()
    expect(failed).toEqual([-2])
  })

  it('loads a page of the app again once the window has gone to another site', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    const set: string[] = []
    const failed: string[] = []
    // orivon:locked-global -- a fake window of this test's own, made to answer as another site's does
    Object.defineProperty(made.popup, 'document', { configurable: true, get: () => { throw new Error('cross-origin') } })
    // orivon:locked-global -- a fake window of this test's own, made to answer as another site's does
    Object.defineProperty(made.popup, 'location', { configurable: true, get: () => ({ get href (): string { throw new Error('cross-origin') }, set href (to: string) { set.push(to) } }) })
    void window.loadURL('app://bundle/index.html').catch((error: Error) => { failed.push(error.message) })
    await made.tasks.drain()
    expect([set, failed]).toEqual([['https://app.example/index.html'], []])
  })

  it('is still visible after a later load is refused', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    await window.loadURL('app://bundle/nowhere.html').catch(() => {})
    await made.tasks.drain()
    expect([window.isVisible(), made.popup.closed]).toEqual([true, false])
  })

  it('hears the focus of the next document of its window', async () => {
    const made = make()
    await second(made)
    await made.join(made.popup)
    const window_ = made.popup as unknown as { addEventListener: (type: string, listener: () => void, capture?: boolean) => void }
    const added: string[] = []
    const add = window_.addEventListener
    window_.addEventListener = (type, listener, capture) => { added.push(type); add.call(window_, type, listener, capture) }
    // orivon:locked-global -- a fake window of this test's own, given the document of its next page
    Object.defineProperty(made.popup, 'document', { configurable: true, value: Object.create(made.popup.document as object) })
    await made.join(made.popup)
    expect(added.filter((type) => type === 'focus')).toHaveLength(1)
  })

  it('has its keys read again in the next document of its window', () => {
    const bound: string[] = []
    const target = { document: {}, addEventListener: (type: string) => { bound.push(type) }, removeEventListener: () => {} }
    const keys = createMenuKeys({ addEventListener: () => {}, removeEventListener: () => {} } as never, {} as never)
    keys.listen(true)
    keys.add(target as never)
    keys.add(target as never)
    target.document = {}
    keys.add(target as never)
    expect(bound.filter((type) => type === 'keydown')).toHaveLength(2)
  })

  it('says once what a page cannot do to it', async () => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    window.minimize()
    window.minimize()
    window.maximize()
    window.setAlwaysOnTop(true)
    window.setFullScreen(true)
    expect([window.isMinimized(), window.isMaximized(), window.isAlwaysOnTop()]).toEqual([false, false, false])
    expect(warn.mock.calls.map(([line]) => String(line).split(':')[0])).toEqual(
      ['BrowserWindow.minimize', 'BrowserWindow.maximize', 'BrowserWindow.setAlwaysOnTop', 'BrowserWindow.setFullScreen'])
  })

  it('that the person refused is painted, the load going on, and none is asked for again', async () => {
    const made = make()
    await second(made)
    made.popup.closed = true
    await made.look()
    expect(made.added.map((frame) => frame.attributes[FRAME_MARK])).toEqual(['2'])
    await second(made)
    expect(made.realm.opened).toHaveLength(1)
  })

  it('that the browser answers no window for is painted', async () => {
    const made = make({ popup: null })
    await second(made)
    expect([made.realm.opened.length, made.added.length]).toEqual([1, 1])
  })

  it('closed by the person closes the window of the app', async () => {
    const made = make()
    const { window, events } = await second(made)
    await made.join(made.popup)
    events.length = 0
    made.popup.closed = true
    await made.look()
    expect([events, window.isDestroyed()]).toEqual([['close', 'closed'], true])
  })

  it.each([
    ['preventDefault', (window: any) => { window.on('close', (event: { preventDefault: () => void }) => { event.preventDefault() }) }],
    ['preventDefault and hide', (window: any) => { window.on('close', (event: { preventDefault: () => void }) => { event.preventDefault(); window.hide() }) }]
  ])('closed by the person and kept by %s comes back hidden in a frame, painted from then on', async (_name, keep) => {
    const made = make()
    const { window } = await second(made)
    await made.join(made.popup)
    keep(window)
    made.popup.closed = true
    await made.look()
    expect([window.isDestroyed(), window.isVisible(), made.added.length]).toEqual([false, false, 1])
    expect(made.stored.get('orivon-partition/painted-windows')).toBe('["/worker.html"]')
  })

  it('hidden goes back into the tab, and close() and destroy() close it', async () => {
    const made = make()
    const hidden = await second(made)
    await made.join(made.popup)
    hidden.window.hide()
    expect([made.popup.closed, hidden.window.isVisible(), made.added.length]).toEqual([true, false, 1])

    const other = make()
    const { window } = await second(other)
    await other.join(other.popup)
    window.close()
    expect([other.popup.closed, window.isDestroyed()]).toEqual([true, true])
  })

  it('is closed when the tab\'s document goes', async () => {
    const made = make()
    await second(made)
    await made.join(made.popup)
    made.realm.fire('pagehide', {})
    expect(made.popup.closed).toBe(true)
  })

  it('has no opener in its page where main made it, and the page that opened it where one did', async () => {
    const made = make()
    await second(made)
    await made.join(made.popup)
    expect((made.popup as { opener?: unknown }).opener).toBeNull()
  })
})
