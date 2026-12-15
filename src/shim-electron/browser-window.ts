// `BrowserWindow`, and the windows of an app.
//
// The first window an app constructs is the tab. It wraps the tab's own `webContents`, which exists from the start
// whether or not main ever constructs a window, and its load lets the tab's page go. What it answers about itself
// comes from the document: its size is the page's, its title the document's, and it is focused when the document
// is. It cannot be closed: `close` and `closed` never fire.
//
// A later window needs a page of its own, one of the pages the boot config lists hidden after the first. With no
// such page its constructor throws. With some, the window is matched to its page when it loads, by the path its
// address ends with. The page is then given a hidden frame in the tab's document (`hidden-frame.ts`), and the window
// waits for it: the frame's boot joins through `adopt`, and the window's load then runs on the frame's page as the
// first window's runs on the tab's. Such a window is never visible.
//
// A window constructed with `webPreferences.webSecurity: false` has a page without the same-origin policy, as in
// Electron: the model hands that page's realm, with the window's `webContents`, to `openToOtherOrigins`, which it is
// given beside its env, before any script of the page runs. The tab's as the first window is constructed; a later
// window's frame as it joins.
//
// A window's `webPreferences.session`, or else its `webPreferences.partition`, puts its `webContents` in that session:
// the first window's choice is the tab's.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { openHiddenFrame } from './hidden-frame.js'
import type { BrowserWindowLike, CreateWindowModel, FrameJoin, FrameSeat, PageHost, RealmGlobal } from './seams.js'
import { WebContents, chooseSession, sideOf, type WindowEnv } from './web-contents.js'
import { electronEvent, matchPage, type PageSeat, type PageWindow } from './window-load.js'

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
   * a frame's, as it joins.
   */
  readonly openToOtherOrigins?: (realm: RealmGlobal, contents: WebContents) => void
}

export interface Rectangle { x: number, y: number, width: number, height: number }

interface State {
  readonly seat: PageSeat
  /** `webPreferences.preload` as given. The build has bundled the preload, so the path loads nothing. */
  readonly preload: string | undefined
  /** `false` where the app turned the same-origin policy off for the page. */
  readonly webSecurity: boolean
  shown: boolean
}

// Under a symbol, for the reason `web-contents.ts` gives.
const STATE = Symbol('orivon.electron.browserWindow')

const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0

export const createWindowModel = ((env: WindowEnv, beside: WindowModelOptions = {}) => {
  /** The pages a later window can be given: those listed hidden after the first, which is the tab's. */
  const spare = (env.config?.pages ?? []).slice(1).filter((page) => page.hidden)
  const windows: BrowserWindow[] = []
  /** The later windows that have loaded a listed page and wait for its frame, oldest first, each with the frame's element. */
  const waiting: Array<{ readonly window: BrowserWindow, readonly path: string, readonly element: unknown, readonly join: (frame: FrameJoin) => void }> = []
  let contentsMade = 1

  const tabHost = Promise.resolve(env.page)
  const tabSeat: PageSeat = {
    foreign: false,
    realm: () => env.global,
    host: () => env.page,
    whenHost: () => tabHost,
    window: () => windows[0],
    accept: () => {}
  }
  const tab = new WebContents(env, 1, tabSeat)

  /**
   * The seat of a later window's page: empty until the frame that holds the page joins. The frame is made as the
   * window's first address is accepted, at the size of the window's options.
   */
  const frameSeat = (window: BrowserWindow, size: Pick<WindowOptions, 'width' | 'height'>): PageSeat => {
    let frame: FrameJoin | undefined
    let join = (_frame: FrameJoin): void => {}
    const joined = new Promise<PageHost>((resolve) => { join = (given) => { frame = given; resolve(given.page) } })
    return {
      foreign: true,
      realm: () => frame?.global,
      host: () => frame?.page,
      whenHost: () => joined,
      window: () => window,
      accept: (address) => {
        const page = matchPage(address, spare)
        if (page === undefined) {
          throw refuse('BrowserWindow.loadURL', 'desktop-shell',
            `window ${String(window.id)} cannot load '${address}': that is none of the pages this app lists for its later windows ` +
            `(${spare.map((listed) => listed.path).join(', ')}). The first window is the tab and has the first listed page; ` +
            'a later one runs hidden, in a listed page of its own.')
        }
        const element = openHiddenFrame(env.global, { id: window.id, path: page.path, width: size.width, height: size.height })
        waiting.push({ window, path: page.path, element, join })
        watchFrame(element, window.id, page.path, () => frame !== undefined)
      }
    }
  }

  /**
   * Reports a frame whose document has loaded with no boot in it having joined: the page is not a file of the site,
   * or is not one the build fitted. A boot joins as it is evaluated, before its document can have loaded, so a
   * document that has loaded unjoined never joins, and its window goes on waiting. The empty document a frame
   * begins with is not its page yet.
   */
  const watchFrame = (element: HTMLIFrameElement, id: number, path: string, joined: () => boolean): void => {
    let told = false
    element.addEventListener('load', () => {
      if (told || joined()) return
      try {
        if (element.contentWindow?.location.href === 'about:blank') return
      } catch {
        // A document of another origin stands where the page should be: it is not the app's, and cannot join.
      }
      told = true
      env.report(refuse('BrowserWindow.loadURL', 'desktop-shell',
        `window ${String(id)} loaded '${path}' in its hidden frame, and the page did not join the app, so the window never finishes loading. ` +
        'The page of a later window is a file of the Web3site that a build listed and fitted: it starts with the boot, which joins the app from the frame.'))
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
      const ordinal = windows.length + 1
      if (ordinal > 1 && spare.length === 0) {
        const title = typeof given.title === 'string' && given.title !== '' ? `'${given.title}'` : 'no title'
        throw refuse('BrowserWindow', 'desktop-shell',
          `window ${String(ordinal)} (${title}) cannot open: a tab is one window, and the first window of this app is it. ` +
          'A later window needs a page of its own, listed for it when the app was built, and then runs hidden; no such page is listed.')
      }
      const preload = given.webPreferences?.preload
      const webSecurity = given.webPreferences?.webSecurity !== false
      const seat = ordinal === 1 ? tabSeat : frameSeat(this, given)
      this.id = ordinal
      this.webContents = ordinal === 1 ? tab : new WebContents(env, ++contentsMade, seat)
      chooseSession(this.webContents, given.webPreferences)
      this[STATE] = { seat, preload: typeof preload === 'string' ? preload : undefined, webSecurity, shown: given.show !== false }
      windows.push(this)
      if (!webSecurity && ordinal === 1) beside.openToOtherOrigins?.(env.global, this.webContents)
      if (typeof given.backgroundColor === 'string') this.setBackgroundColor(given.backgroundColor)
      env.app.windowCreated(this)
    }

    /** `false` for a window created with `show: false` until `show()`, for a later window (it runs hidden), and while the tab is in the background. */
    isVisible (): boolean {
      const { seat, shown } = this[STATE]
      return shown && !seat.foreign && seat.realm()?.document?.visibilityState !== 'hidden'
    }

    /** Whether the document has the focus. */
    isFocused (): boolean { return this[STATE].seat.realm()?.document?.hasFocus?.() === true }

    isDestroyed (): boolean { return false }
    /** A page cannot tell: a minimized browser window reads as a hidden tab, and `isVisible()` says that. */
    isMinimized (): boolean { return false }

    /** Whether the browser window the tab is in fills the screen's available area. */
    isMaximized (): boolean {
      const { seat } = this[STATE]
      const page = seat.realm() as PageWindow | undefined
      if (seat.foreign || page?.screen === undefined || typeof page.outerWidth !== 'number' || typeof page.outerHeight !== 'number') return false
      return page.outerWidth >= page.screen.availWidth && page.outerHeight >= page.screen.availHeight
    }

    /** Whether the document shows an element full screen. */
    isFullScreen (): boolean {
      const element = this[STATE].seat.realm()?.document?.fullscreenElement
      return element !== null && element !== undefined
    }

    /** The page's inner size, at the browser window's place on the screen. A tab has no frame, so the content bounds are the same. */
    getBounds (): Rectangle {
      const page = this[STATE].seat.realm() as PageWindow | undefined
      return { x: whole(page?.screenX), y: whole(page?.screenY), width: whole(page?.innerWidth), height: whole(page?.innerHeight) }
    }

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
      if (state.shown || state.seat.foreign) return
      state.shown = true
      this.emit('show', electronEvent())
    }

    focus (): void { this.webContents.focus() }

    /** Paints the page's background while the page is held, as the option does. Once the page runs, its background is its own. */
    setBackgroundColor (backgroundColor: string): void { this[STATE].seat.host()?.paint(String(backgroundColor)) }

    // What a window forwards to its `webContents`.
    send (channel: string, ...args: unknown[]): void { this.webContents.send(channel, ...args) }
    loadURL (url: string, options?: unknown): Promise<void> { return this.webContents.loadURL(url, options) }
    loadFile (path: string, options?: unknown): Promise<void> { return this.webContents.loadFile(path, options) }
    getURL (): string { return this.webContents.getURL() }
    reload (): void { this.webContents.reload() }
    openDevTools (options?: unknown): void { this.webContents.openDevTools(options) }
    closeDevTools (): void { this.webContents.closeDevTools() }
    toggleDevTools (): void { this.webContents.toggleDevTools() }
    isDevToolsOpened (): boolean { return this.webContents.isDevToolsOpened() }

    /** A page cannot close its tab: these do nothing, and `close` and `closed` never fire. */
    close (): void {}
    destroy (): void {}
  }

  /**
   * The frame is the window's whose element it says it is in (`frameElement`). A realm that names no element is
   * matched by its page, as a window's address is: by the listed path its own address ends with, oldest first.
   */
  const adopt = (frame: FrameJoin): FrameSeat => {
    const { href, pathname } = frame.global.location ?? { href: '', pathname: '' }
    const element = frame.global.frameElement
    const at = waiting.findIndex((entry) => element == null ? matchPage(href, [entry]) !== undefined : entry.element === element)
    const entry = waiting[at]
    if (entry === undefined) {
      throw refuse('BrowserWindow', 'invalid-usage',
        `a frame at '${pathname}' asked to join the app, and no window that loaded that page is waiting for one.`)
    }
    waiting.splice(at, 1)
    if (!entry.window[STATE].webSecurity) beside.openToOtherOrigins?.(frame.global, entry.window.webContents)
    entry.join(frame)
    return { window: entry.window, ipcRenderer: sideOf(entry.window.webContents).ipcRenderer }
  }

  return { BrowserWindow, tab, ipcRenderer: sideOf(tab).ipcRenderer, all: (): readonly BrowserWindow[] => windows, adopt }
}) satisfies CreateWindowModel
