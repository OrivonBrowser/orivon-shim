// `BrowserWindow`, and the windows of an app.
//
// The first window an app constructs is the tab. It wraps the tab's own `webContents`, which exists from the start
// whether or not main ever constructs a window, and its load lets the tab's page go. What it answers about itself
// comes from the document: its size is the page's, its title the document's, and it is focused when the document
// is. It cannot be closed: `close` and `closed` never fire.
//
// A later window needs a page of its own, one of the pages listed after the first in the boot config. With no such
// page its constructor throws. With some, the window is matched to its page when it loads, by the path its address
// ends with, and waits for the hidden frame that holds that page: the frame's boot joins through `adopt`, and the
// window's load then runs on the frame's page as the first window's runs on the tab's. Such a window is never
// visible.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import type { BrowserWindowLike, CreateWindowModel, FrameJoin, FrameSeat, PageHost } from './seams.js'
import { WebContents, sideOf, type WindowEnv } from './web-contents.js'
import { electronEvent, matchPage, type PageSeat, type PageWindow } from './window-load.js'

/** The options a window reads. Every other one is accepted and has no effect: there is no window to shape. */
interface WindowOptions {
  /** Painted while the page is held. */
  readonly backgroundColor?: unknown
  /** `false`: `isVisible()` answers `false` until `show()`. */
  readonly show?: unknown
  /** Named in the error of a window that cannot open. The title shown is the document's. */
  readonly title?: unknown
  readonly webPreferences?: { readonly preload?: unknown } | null
}

export interface Rectangle { x: number, y: number, width: number, height: number }

interface State {
  readonly seat: PageSeat
  /** `webPreferences.preload` as given. The build has bundled the preload, so the path loads nothing. */
  readonly preload: string | undefined
  shown: boolean
}

// Under a symbol, for the reason `web-contents.ts` gives.
const STATE = Symbol('orivon.electron.browserWindow')

const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0

export const createWindowModel = ((env: WindowEnv) => {
  /** The pages a later window can be given: every listed page but the first, which is the tab's. */
  const spare = (env.config?.pages ?? []).slice(1)
  const windows: BrowserWindow[] = []
  /** The later windows that have loaded a listed page and wait for its frame, oldest first. */
  const waiting: Array<{ readonly window: BrowserWindow, readonly path: string, readonly join: (frame: FrameJoin) => void }> = []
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

  /** The seat of a later window's page: empty until the frame that holds the page joins. */
  const frameSeat = (window: BrowserWindow): PageSeat => {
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
        waiting.push({ window, path: page.path, join })
      }
    }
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
      const seat = ordinal === 1 ? tabSeat : frameSeat(this)
      this.id = ordinal
      this.webContents = ordinal === 1 ? tab : new WebContents(env, ++contentsMade, seat)
      this[STATE] = { seat, preload: typeof preload === 'string' ? preload : undefined, shown: given.show !== false }
      windows.push(this)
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

  /** The frame's page is matched as a window's address is: by the listed path its own address ends with. */
  const adopt = (frame: FrameJoin): FrameSeat => {
    const { href, pathname } = frame.global.location ?? { href: '', pathname: '' }
    const at = waiting.findIndex((entry) => matchPage(href, [entry]) !== undefined)
    const entry = waiting[at]
    if (entry === undefined) {
      throw refuse('BrowserWindow', 'invalid-usage',
        `a frame at '${pathname}' asked to join the app, and no window that loaded that page is waiting for one.`)
    }
    waiting.splice(at, 1)
    entry.join(frame)
    return { window: entry.window, ipcRenderer: sideOf(entry.window.webContents).ipcRenderer }
  }

  return { BrowserWindow, tab, ipcRenderer: sideOf(tab).ipcRenderer, all: (): readonly BrowserWindow[] => windows, adopt }
}) satisfies CreateWindowModel
