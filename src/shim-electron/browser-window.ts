// `BrowserWindow`, and the windows of an app.
//
// The first window an app constructs is the tab. It wraps the tab's own `webContents`, which exists from the start
// whether or not main ever constructs a window, and its load lets the tab's page go. What it answers about itself
// comes from the document: its size is the page's, its title the document's, and it is focused when the document
// is. Closing it gives `close` and `closed` as Electron does, and quits the app where nothing listens for
// `window-all-closed` (`app-quit.ts`); the tab stays, under a screen that says so.
//
// The first window's page is the tab's own unless the app has more pages than one: the build lists more than one that is
// not hidden, or the first load asks for another page than the tab's, for `about:blank` or a `data:` address, or for
// another site's. It is then a frame over the tab (`tab-page.ts`), which every later load and every navigation of the
// page's own replaces, and the tab's own page stays held, main running behind it.
//
// A later window needs a page of its own, one of the pages the boot config lists hidden after the first. With no
// such page its constructor throws. With some, the window is matched to its page when it loads, by the path its
// address ends with. The page is then given a hidden frame in the tab's document, and the window waits for it: the
// frame's boot joins through `adopt`, and the window's load then runs on the frame's page. Such a window is never
// visible.
//
// A window constructed with `webPreferences.webSecurity: false` has a page without the same-origin policy, as in
// Electron: the model hands that page's realm, with the window's `webContents`, to `openToOtherOrigins`, which it is
// given beside its env, before any script of the page runs. The tab's as the first window is constructed; a later
// window's frame as it joins.
//
// A window's `webPreferences.session`, or else its `webPreferences.partition`, puts its `webContents` in that session:
// the first window's choice is the tab's.
//
// The views of the app (`View`, `WebContentsView`) are the model's too (`web-contents-view.ts`): a window's
// `contentView` holds them, a view's `webContents` counts on from the windows' ids, and a view that loads a page the
// build lists joins through `adopt` as a later window's page does. `viewsOf` answers them for the `electron` module.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { createFullScreen, type FullScreen } from './full-screen.js'
import { addStyle } from './insert-css.js'
import { siteUrl } from './page-hold.js'
import { createReplaceableSeat } from './page-seat.js'
import type { ServedPages } from './served-page.js'
import type { BrowserWindowLike, CreateWindowModel, FrameJoin, FrameSeat, PageHost, RealmGlobal, WindowModel } from './seams.js'
import type { SchemeTable } from './protocol.js'
import { createFramedSeat, listedPage, otherSite, written, type FramedSeatOptions } from './tab-page.js'
import { WebContents, chooseSession, sideOf, type WindowEnv } from './web-contents.js'
import { createViews, type ViewLike, type Views } from './web-contents-view.js'
import { electronEvent, failedLoad, matchPage, type PageSeat, type PageWindow } from './window-load.js'

/** The options a window reads. Every other one is accepted and has no effect: there is no window to shape. */
interface WindowOptions {
  /** Painted while the page is held. */
  readonly backgroundColor?: unknown
  /** `false`: `isVisible()` answers `false` until `show()`. */
  readonly show?: unknown
  /** Named in the error of a window that cannot open. The title shown is the document's. */
  readonly title?: unknown
  /** The size of a later window's hidden frame. The first window's size is the tab's. */
  readonly width?: unknown
  readonly height?: unknown
  /**
   * `webSecurity: false` takes the same-origin policy off the window's page; any other value keeps it. `session`, or
   * else the partition `partition` names, is the window's session.
   */
  readonly webPreferences?: { readonly preload?: unknown, readonly webSecurity?: unknown, readonly session?: unknown, readonly partition?: unknown } | null
}

/** What the window model is given beside its env. */
export interface WindowModelOptions {
  /**
   * Called once with the realm of the page of each window constructed with `webPreferences.webSecurity: false`, and
   * that window's `webContents`, before any script of that page runs: the tab's, as the first window is constructed;
   * a frame's, as it joins. Called too with the page of a view that no boot holds (`about:blank`, a `data:` address),
   * before any of it runs, and `page`: the origin that page has in Electron, whether it keeps web security, and whether
   * it runs apart from the app, `realm` being what the tab holds of it (`isolated-page.ts`).
   */
  readonly openToOtherOrigins?: (realm: RealmGlobal, contents: WebContents, page?: { readonly origin: string, readonly cors: boolean, readonly apart?: boolean }) => void
  /** A window's page has a realm: the first window's, or a later window's or view's once it joins. */
  readonly pageRealm?: (realm: RealmGlobal, contents: WebContents) => void
  /** The schemes the app's `protocol` serves. */
  readonly schemes?: () => SchemeTable | undefined
  /** Puts a document a handler of `protocol` serves in a frame. */
  readonly served?: ServedPages
}

/** The views of each window model, for the `electron` module. */
const VIEWS = new WeakMap<object, Views>()

/** `View` and `WebContentsView` of the window model `model`, its windows' content views, and every view's `webContents`. */
export function viewsOf (model: WindowModel): Views | undefined { return VIEWS.get(model) }

export interface Rectangle { x: number, y: number, width: number, height: number }

interface State {
  readonly seat: PageSeat
  /** `webPreferences.preload` as given. The build has bundled the preload, so the path loads nothing. */
  readonly preload: string | undefined
  /** `false` where the app turned the same-origin policy off for the page. */
  readonly webSecurity: boolean
  /** The options the window was constructed with, for what reads one of its own (`windowOptions`). */
  readonly options: object
  shown: boolean
  destroyed: boolean
  /** `backgroundColor`, or what `setBackgroundColor` was last given. */
  color: string | undefined
  /** What was asked of `setFullScreen`, `setSimpleFullScreen` and `setKiosk`, and what carries them out: the tab's window only. */
  readonly screen: FullScreen | undefined
  simple: boolean
  kiosk: boolean
  /** The bounds last read while the window was neither maximised nor full screen. */
  normal: Rectangle | undefined
}

// Under a symbol, for the reason `web-contents.ts` gives.
const STATE = Symbol('orivon.electron.browserWindow')

/** The options `window` was constructed with; `undefined` for what is no window of a model here. */
export function windowOptions (window: unknown): object | undefined {
  return (window as { [STATE]?: State } | null | undefined)?.[STATE]?.options
}

const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0

export const createWindowModel = ((env: WindowEnv, beside: WindowModelOptions = {}) => {
  const listed = env.config?.pages ?? []
  /** `true` for a build whose first window has more than one page. */
  const manyPages = env.config?.pageFrames ?? listed.filter((page) => !page.hidden).length > 1
  /** The pages a later window can be given: those listed hidden after the first, which is the tab's; every page where the first window's run in frames. */
  const spare = manyPages ? listed : listed.slice(1).filter((page) => page.hidden)
  const windows: BrowserWindow[] = []
  let windowsMade = 0
  /** The frames of windows, by their element: each document that joins from one is that window's page. */
  const frames = new Map<object, {
    readonly owner: BrowserWindowLike
    readonly contents: WebContents
    readonly webSecurity: boolean
    readonly path: () => string | undefined
    readonly join: (frame: FrameJoin) => void
  }>()
  /**
   * The pages of later windows and views that have loaded a listed page and wait for its frame, oldest first, each
   * with the frame's element: `owner` is what `getCurrentWindow()` answers in the page.
   */
  const waiting: Array<{
    readonly owner: BrowserWindowLike
    readonly contents: WebContents
    readonly webSecurity: boolean
    readonly path: string
    readonly element: unknown
    readonly join: (frame: FrameJoin) => void
  }> = []
  let contentsMade = 1

  const tabHost = Promise.resolve(env.page)
  /** The first window's frame, once it has one. */
  let tabFrame: PageSeat | undefined
  // The first window's page, which `replace` can move to another seat.
  const tabSeat = createReplaceableSeat({
    foreign: false,
    realm: () => env.global,
    host: () => env.page,
    whenHost: () => tabHost,
    window: () => windows[0],
    accept: (address, options) => {
      if (!framesFirst(address)) return
      const window = windows[0] as BrowserWindow
      const seat = framedSeat(window, true, {}, listed)
      tabFrame = seat
      tabSeat.replace(seat)
      // The tab's own page never runs from here on: main runs behind the frame.
      env.page.discard?.()
      addStyle(env.global, 'html > body { display: none !important }')
      const { color } = window[STATE]
      if (color !== undefined) seat.paint?.(color)
      seat.accept(address, options)
    }
  })
  const tab = new WebContents(env, 1, tabSeat)

  /** Whether the first window's page runs in a frame of the tab, for its first load of `address`. */
  const framesFirst = (address: string): boolean => {
    if (env.config === null || env.page.held !== true || env.global.document === undefined) return false
    if (written(address) || otherSite(env.global, address)) return true
    let at: URL | undefined
    try { at = new URL(address) } catch {}
    const served = at !== undefined && beside.schemes?.()?.handles(at) === true
    const page = listedPage(address, listed, served)
    if (served && page === undefined) return true
    return page !== undefined && (manyPages || page !== listed[0])
  }

  /** The script a page that is not the app's own starts with. */
  const runtimeAddress = env.config === null ? undefined : siteUrl(env.global, env.config.runtime)

  /** The seat of a window's page in a frame: empty until the window's first address is accepted. */
  const framedSeat = (window: BrowserWindow, full: boolean, size: Pick<WindowOptions, 'width' | 'height'>, pages: FramedSeatOptions['pages']): PageSeat => createFramedSeat({
    tab: env.global,
    orivon: env.orivon,
    id: window.id,
    full,
    size,
    pages,
    window: () => window,
    schemes: beside.schemes,
    served: beside.served,
    runtime: runtimeAddress,
    network: (page, origin) => { beside.openToOtherOrigins?.(page, window.webContents, { origin, cors: window[STATE].webSecurity, apart: true }) },
    register: (element, path, join) => {
      frames.set(element, { owner: window, contents: window.webContents, webSecurity: window[STATE].webSecurity, path, join })
      return () => { frames.delete(element) }
    },
    closed: () => { window.destroy() },
    failed: (address) => { failedLoad(window.webContents, address, window.webContents.mainFrame, env.report) },
    moved: full ? () => { if (tabFrame !== undefined) tabSeat.replace(tabFrame) } : undefined,
    report: env.report
  })

  /**
   * Reports a frame whose document has loaded with no boot in it having joined: the page is not a file of the site,
   * or is not one the build fitted. A boot joins as it is evaluated, before its document can have loaded, so a
   * document that has loaded unjoined never joins, and its window or view goes on waiting. The empty document a frame
   * begins with is not its page yet.
   */
  const watchFrame = (element: HTMLIFrameElement, who: string, path: string, joined: () => boolean, failed: () => void): void => {
    let told = false
    element.addEventListener('load', () => {
      if (told || joined()) return
      try {
        if (element.contentWindow?.location.href === 'about:blank') return
      } catch {
        // A document of another origin stands where the page should be: it is not the app's, and cannot join.
      }
      told = true
      failed()
      env.report(refuse('BrowserWindow.loadURL', 'desktop-shell',
        `${who} loaded '${path}' in its frame, and the page did not join the app, so it never finishes loading. ` +
        'The page of a later window is a file of the Web3site that a build listed and fitted, as is a view\'s: it starts with the boot, which joins the app from the frame.'))
    })
  }

  class BrowserWindow extends EventEmitter implements BrowserWindowLike {
    /** Every window constructed, in order. */
    static getAllWindows (): BrowserWindow[] { return [...windows] }
    /** The window whose document has the focus, or `null`. */
    static getFocusedWindow (): BrowserWindow | null { return windows.find((window) => window.isFocused()) ?? null }
    static fromWebContents (contents: unknown): BrowserWindow | null { return windows.find((window) => window.webContents === contents) ?? null }
    static fromId (id: number): BrowserWindow | null { return windows.find((window) => window.id === id) ?? null }

    /** 1 for the first window, counting up. */
    readonly id: number
    readonly webContents: WebContents
    readonly [STATE]: State

    constructor (options: object | null = {}) {
      super()
      const given = (options ?? {}) as WindowOptions
      const ordinal = windowsMade + 1
      if (ordinal > 1 && spare.length === 0) {
        const title = typeof given.title === 'string' && given.title !== '' ? `'${given.title}'` : 'no title'
        throw refuse('BrowserWindow', 'desktop-shell',
          `window ${String(ordinal)} (${title}) cannot open: a tab is one window, and the first window of this app is it. ` +
          'A later window needs a page of its own, listed for it when the app was built, and then runs hidden; no such page is listed.')
      }
      const preload = given.webPreferences?.preload
      const webSecurity = given.webPreferences?.webSecurity !== false
      this.id = ordinal
      windowsMade = ordinal
      const seat = ordinal === 1 ? tabSeat : framedSeat(this, false, given, spare)
      this.webContents = ordinal === 1 ? tab : new WebContents(env, ++contentsMade, seat)
      chooseSession(this.webContents, given.webPreferences)
      this[STATE] = {
        seat,
        preload: typeof preload === 'string' ? preload : undefined,
        webSecurity,
        options: given,
        shown: given.show !== false,
        destroyed: false,
        color: undefined,
        screen: ordinal === 1 ? createFullScreen(() => seat.foreign ? env.global : seat.realm(), () => seat.realm()) : undefined,
        simple: false,
        kiosk: false,
        normal: undefined
      }
      windows.push(this)
      // The page's own `window.close()` closes its window, as in Electron; a browser refuses it for a tab.
      if (ordinal === 1 && env.global.document !== undefined) (env.global as { close?: () => void }).close = () => { this.close() }
      if (!webSecurity && ordinal === 1) beside.openToOtherOrigins?.(env.global, this.webContents)
      if (ordinal === 1) beside.pageRealm?.(env.global, this.webContents)
      if (typeof given.backgroundColor === 'string') this.setBackgroundColor(given.backgroundColor)
      env.app.windowCreated(this)
    }

    /** `false` for a window created with `show: false` until `show()`, for a later window (it runs hidden), and while the tab is in the background. */
    isVisible (): boolean {
      const { seat, shown } = this[STATE]
      return shown && this.id === 1 && seat.realm()?.document?.visibilityState !== 'hidden'
    }

    /** Whether the document has the focus. */
    isFocused (): boolean { return this[STATE].seat.realm()?.document?.hasFocus?.() === true }

    isDestroyed (): boolean { return this[STATE].destroyed }
    /** A page cannot tell: a minimized browser window reads as a hidden tab, and `isVisible()` says that. */
    isMinimized (): boolean { return false }

    /** Whether the browser window the tab is in fills the screen's available area. */
    isMaximized (): boolean {
      const { seat } = this[STATE]
      const page = seat.realm() as PageWindow | undefined
      if (this.id !== 1 || page?.screen === undefined || typeof page.outerWidth !== 'number' || typeof page.outerHeight !== 'number') return false
      return page.outerWidth >= page.screen.availWidth && page.outerHeight >= page.screen.availHeight
    }

    /** Whether the document shows an element full screen, or the tab's own shows the page's frame so. */
    isFullScreen (): boolean {
      const { seat } = this[STATE]
      const documents = this.id === 1 && seat.foreign ? [seat.realm()?.document, env.global.document] : [seat.realm()?.document]
      return documents.some((document) => document?.fullscreenElement !== null && document?.fullscreenElement !== undefined)
    }

    /** The page's inner size, at the browser window's place on the screen. A tab has no frame, so the content bounds are the same. */
    getBounds (): Rectangle {
      const state = this[STATE]
      const page = state.seat.realm() as PageWindow | undefined
      const bounds = { x: whole(page?.screenX), y: whole(page?.screenY), width: whole(page?.innerWidth), height: whole(page?.innerHeight) }
      if (!this.isMaximized() && !this.isFullScreen()) state.normal = { ...bounds }
      return bounds
    }

    /** The bounds the window had before it filled the screen, as last read; the current ones where it never was smaller. */
    getNormalBounds (): Rectangle {
      const bounds = this.getBounds()
      return { ...this[STATE].normal ?? bounds }
    }

    /** The tab's window shows its page full screen, at once after a click or a key and else at the next one. A later window does nothing. */
    setFullScreen (flag: boolean): void { this[STATE].screen?.set(Boolean(flag)) }
    setSimpleFullScreen (flag: boolean): void {
      this[STATE].simple = Boolean(flag)
      this.setFullScreen(flag)
    }

    isSimpleFullScreen (): boolean { return this[STATE].simple }
    setKiosk (flag: boolean): void {
      this[STATE].kiosk = Boolean(flag)
      this.setFullScreen(flag)
    }

    isKiosk (): boolean { return this[STATE].kiosk }

    getContentBounds (): Rectangle { return this.getBounds() }

    getSize (): number[] {
      const { width, height } = this.getBounds()
      return [width, height]
    }

    /** The page's inner size, as `getSize`: a tab has no frame. */
    getContentSize (): number[] { return this.getSize() }

    getPosition (): number[] {
      const { x, y } = this.getBounds()
      return [x, y]
    }

    /** The document's title. */
    getTitle (): string { return this.webContents.getTitle() }

    setTitle (title: string): void {
      const document = this[STATE].seat.realm()?.document
      if (document !== undefined) document.title = String(title)
    }

    /** Nothing appears: the tab is already on screen. A window created with `show: false` turns visible and emits `show`; a later window stays hidden. */
    show (): void {
      const state = this[STATE]
      if (state.shown || this.id !== 1) return
      state.shown = true
      this.emit('show', electronEvent())
    }

    focus (): void { this.webContents.focus() }

    /** Paints the page's background while the page is held, as the option does. Once the page runs, its background is its own. */
    setBackgroundColor (backgroundColor: string): void {
      const state = this[STATE]
      state.color = String(backgroundColor)
      if (state.seat.paint !== undefined) state.seat.paint(state.color)
      else state.seat.host()?.paint(state.color)
    }

    // What a window forwards to its `webContents`.
    send (channel: string, ...args: unknown[]): void { this.webContents.send(channel, ...args) }
    loadURL (url: string, options?: unknown): Promise<void> { return this.webContents.loadURL(url, options) }
    loadFile (path: string, options?: unknown): Promise<void> { return this.webContents.loadFile(path, options) }
    getURL (): string { return this.webContents.getURL() }
    reload (): void { this.webContents.reload() }
    reloadIgnoringCache (): void { this.webContents.reload() }
    openDevTools (options?: unknown): void { this.webContents.openDevTools(options) }
    closeDevTools (): void { this.webContents.closeDevTools() }
    toggleDevTools (): void { this.webContents.toggleDevTools() }
    isDevToolsOpened (): boolean { return this.webContents.isDevToolsOpened() }

    /** `close`, which a listener may prevent, then the window goes and `closed` fires. */
    close (): void {
      if (this[STATE].destroyed) return
      const event = electronEvent()
      this.emit('close', event)
      if (!event.defaultPrevented) this.destroy()
    }

    /** As `close`, with no `close` event to prevent it. */
    destroy (): void {
      const state = this[STATE]
      if (state.destroyed) return
      state.destroyed = true
      windows.splice(windows.indexOf(this), 1)
      for (let at = waiting.length - 1; at >= 0; at--) if (waiting[at]?.owner === this) waiting.splice(at, 1)
      this.webContents.close()
      this.emit('closed')
      env.app.windowClosed(this)
    }

    /** A `WebContentsView` whose `webContents` is the window's: the views added to it are drawn over the tab's page where the window is the tab. */
    get contentView (): ViewLike { return views.contentViewOf(this) }
    getContentView (): ViewLike { return this.contentView }
  }

  const views = createViews({
    tab: env.global,
    listed: spare,
    contents: (seat, preferences) => {
      const contents = new WebContents(env, ++contentsMade, seat)
      chooseSession(contents, preferences)
      return contents
    },
    join: async ({ element, path, contents, owner, webSecurity }) => await new Promise<FrameJoin>((resolve) => {
      waiting.push({ owner, contents, webSecurity, path, element, join: resolve })
      watchFrame(element, `the view of webContents ${String(contents.id)}`, path, () => !waiting.some((entry) => entry.element === element),
        () => { failedLoad(contents, contents.getURL(), contents.mainFrame, env.report) })
    }),
    openPage: beside.openToOtherOrigins === undefined ? undefined : (realm, contents, page) => { beside.openToOtherOrigins?.(realm, contents, page) },
    runtime: runtimeAddress,
    schemes: beside.schemes,
    first: () => windows[0],
    sizeOf: (window) => {
      const [width = 0, height = 0] = (window as BrowserWindow).getContentSize()
      return { width, height }
    },
    task: env.task,
    report: env.report,
    created: (contents) => { try { env.app.app.emit('web-contents-created', electronEvent(), contents) } catch (error) { env.report(error) } }
  })

  /**
   * The frame is the window's whose element it says it is in (`frameElement`). A realm that names no element is
   * matched by its page, as a window's address is: by the listed path its own address ends with, oldest first.
   */
  const adopt = (frame: FrameJoin): FrameSeat => {
    const { href, pathname } = frame.global.location ?? { href: '', pathname: '' }
    const element = frame.global.frameElement
    let entry = element == null ? undefined : frames.get(element)
    if (entry === undefined) {
      const at = waiting.findIndex((waited) => element == null ? matchPage(href, [waited]) !== undefined : waited.element === element)
      const waited = waiting[at]
      if (waited !== undefined) waiting.splice(at, 1)
      entry = waited === undefined ? undefined : { ...waited, path: () => waited.path }
    }
    if (entry === undefined && element == null) {
      entry = [...frames.values()].find((each) => { const path = each.path(); return path !== undefined && matchPage(href, [{ path }]) !== undefined })
    }
    if (entry === undefined) {
      throw refuse('BrowserWindow', 'invalid-usage',
        `a frame at '${pathname}' asked to join the app, and no window that loaded that page is waiting for one.`)
    }
    if (!entry.webSecurity) beside.openToOtherOrigins?.(frame.global, entry.contents)
    // What the page's own `window.close()` closes is its window, as in Electron.
    const owner = entry.owner as BrowserWindowLike & { close?: () => void }
    if (owner.close !== undefined) (frame.global as { close?: () => void }).close = () => { owner.close?.() }
    beside.pageRealm?.(frame.global, entry.contents)
    entry.join(frame)
    return { window: entry.owner, ipcRenderer: sideOf(entry.contents).ipcRenderer }
  }

  const model = { BrowserWindow, tab, ipcRenderer: sideOf(tab).ipcRenderer, all: (): readonly BrowserWindow[] => windows, adopt }
  VIEWS.set(model, views)
  return model
}) satisfies CreateWindowModel
