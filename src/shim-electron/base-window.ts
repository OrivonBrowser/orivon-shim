// `BaseWindow`: what a window is and does apart from a page of its own, which `BrowserWindow` adds
// (`browser-window.ts`).
//
// The first window is the tab. A page cannot size, move, hide or close its tab, so what would is inert there, and
// what it answers is read off the document. A later window is painted inside the tab (`window-stack.ts`), and each
// member does there what it does on a desktop.

import { refuseDestroyed } from './destroyed.js'
import { EventEmitter } from './emitter.js'
import { pageFocused } from './focus-order.js'
import type { FullScreen } from './full-screen.js'
import { electronEvent, type PageSeat, type PageWindow } from './window-load.js'
import type { ViewLike, Views } from './web-contents-view.js'
import { PaintedWindow, type Rectangle, type WindowSettings } from './window-stack.js'
import type { RealmGlobal } from './seams.js'

export const STATE = Symbol('orivon.electron.browserWindow')

export interface State {
  /** The window's page; `undefined` for a `BaseWindow` after the first, which has none. */
  readonly seat: PageSeat | undefined
  /** `webPreferences.preload` as given. The build has bundled the preload, so the path loads nothing. */
  readonly preload: string | undefined
  /** `false` where the app turned the same-origin policy off for the page. */
  readonly webSecurity: boolean
  /** The options the window was constructed with, for what reads one of its own (`windowOptions`). */
  readonly options: object
  /** The window painted in the tab; `undefined` for the first window, which is the tab. */
  painted: PaintedWindow | undefined
  shown: boolean
  destroyed: boolean
  /** `backgroundColor`, or what `setBackgroundColor` was last given. */
  color: string | undefined
  /** The title `setTitle` gave, until the page changes its own. */
  title: string | undefined
  /** What was asked of `setFullScreen`, `setSimpleFullScreen` and `setKiosk`, and what carries them out: the tab's window only. */
  readonly screen: FullScreen | undefined
  simple: boolean
  kiosk: boolean
  /** The bounds last read while the window was neither maximised nor full screen. */
  normal: Rectangle | undefined
}

/** What the window model gives the windows. */
export interface BaseDeps {
  /** The tab's realm: the place of the first window that has no page of its own. */
  readonly tab: RealmGlobal
  readonly views: () => Views
  /** `true` while a painted window has the focus, so the first window does not. */
  readonly tabBlurred: () => boolean
  /** Gives the first window the focus back. */
  readonly focusTab: () => void
  readonly parentOf: (window: BaseWindow) => BaseWindow | null
  readonly childrenOf: (window: BaseWindow) => BaseWindow[]
  readonly setParentOf: (window: BaseWindow, parent: BaseWindow | null) => void
  /** The title of a window that has none of its own: the option's, else the app's name. */
  readonly defaultTitle: (options: object) => string
  /** The first window is going: called before its page does, it answers what runs once the window is out of the list. */
  readonly closingTab: (window: BaseWindow) => () => void
  /** Takes the window out of the app's list, with what waits for it. */
  readonly forget: (window: BaseWindow) => void
  /** The window was destroyed and has said so. */
  readonly closed: (window: BaseWindow) => void
}

const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
const count = (value: unknown, otherwise: number): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : otherwise
const place = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined

/** The window settings `options` give, with Electron's defaults. */
export function readSettings (given: Record<string, unknown>): WindowSettings {
  const yes = (name: string): boolean => given[name] !== false
  const centred = given.center === true
  return {
    width: count(given.width, 800),
    height: count(given.height, 600),
    x: centred ? undefined : place(given.x),
    y: centred ? undefined : place(given.y),
    minWidth: count(given.minWidth, 0),
    minHeight: count(given.minHeight, 0),
    maxWidth: count(given.maxWidth, 0),
    maxHeight: count(given.maxHeight, 0),
    resizable: yes('resizable'),
    movable: yes('movable'),
    minimizable: yes('minimizable'),
    maximizable: yes('maximizable'),
    fullScreenable: yes('fullscreenable'),
    closable: yes('closable'),
    focusable: yes('focusable'),
    enabled: true,
    alwaysOnTop: given.alwaysOnTop === true,
    modal: given.modal === true,
    shadow: yes('hasShadow'),
    opacity: typeof given.opacity === 'number' ? Math.min(Math.max(given.opacity, 0), 1) : 1,
    clickThrough: false,
    flash: false,
    aspectRatio: 0,
    color: typeof given.backgroundColor === 'string' ? given.backgroundColor : undefined,
    transparent: given.transparent === true,
  }
}

export type BaseWindow = InstanceType<ReturnType<typeof createBaseWindow>>

export function createBaseWindow (deps: BaseDeps) {
  class BaseWindow extends EventEmitter {
    /** 1 for the first window, counting up. */
    declare readonly id: number
    declare readonly [STATE]: State

    /** The realm the window's size and focus are read off where it is the tab. */
    private page (): PageWindow | undefined {
      const { seat } = this[STATE]
      return (seat === undefined ? deps.tab : seat.realm()) as PageWindow | undefined
    }

    /** `false` for a window created with `show: false` until `show()`, for a hidden one, and while the tab is in the background. */
    isVisible (): boolean {
      const { shown, painted, destroyed } = this[STATE]
      if (destroyed || !shown) return false
      if (painted !== undefined && !painted.visible) return false
      if (painted?.system !== undefined) return true
      const tab = painted === undefined ? this.page() : deps.tab as unknown as PageWindow
      return tab?.document?.visibilityState !== 'hidden'
    }

    /** Whether the window has the focus and the tab has it. */
    isFocused (): boolean {
      const { painted } = this[STATE]
      if (painted?.system !== undefined) return painted.system.focused()
      if (painted !== undefined) return painted.focused && pageFocused((deps.tab as unknown as PageWindow).document)
      return pageFocused(this.page()?.document) && !deps.tabBlurred()
    }

    isDestroyed (): boolean { return this[STATE].destroyed }
    /** A page cannot tell that its tab is minimised: `isVisible()` says it is hidden. */
    isMinimized (): boolean { return this[STATE].painted?.minimized ?? false }

    /** Whether the window fills the tab; for the first, whether the browser window fills the screen. */
    isMaximized (): boolean {
      const { painted } = this[STATE]
      if (painted !== undefined) return painted.maximized
      const page = this.page()
      if (this.id !== 1 || page?.screen === undefined || typeof page.outerWidth !== 'number' || typeof page.outerHeight !== 'number') return false
      return page.outerWidth >= page.screen.availWidth && page.outerHeight >= page.screen.availHeight
    }

    isNormal (): boolean { return !this.isMaximized() && !this.isMinimized() && !this.isFullScreen() }

    /** Whether the window shows full screen, or an element of its document does. */
    isFullScreen (): boolean {
      const { seat, painted } = this[STATE]
      if (painted?.fullScreen === true) return true
      const documents: Array<{ readonly fullscreenElement?: unknown } | undefined> = this.id === 1 && seat?.foreign === true
        ? [seat.realm()?.document, deps.tab.document as { readonly fullscreenElement?: unknown } | undefined]
        : [this.page()?.document]
      return documents.some((document) => document?.fullscreenElement !== null && document?.fullscreenElement !== undefined)
    }

    /**
     * On the screen. The first window's is the page's inner size, at the browser window's place: a tab has no frame. Made
     * with `show: false`, it has the size it was made with until it is shown, as a hidden window of Electron's has.
     */
    getBounds (): Rectangle {
      const state = this[STATE]
      if (state.painted !== undefined) return state.painted.bounds()
      const page = this.page()
      // A page with an origin of its own has no size here: it fills the tab, or its window does.
      const tab = this.id === 1 ? deps.tab as unknown as PageWindow : undefined
      const bounds = { x: whole(page?.screenX ?? tab?.screenX), y: whole(page?.screenY ?? tab?.screenY), width: whole(page?.innerWidth ?? tab?.innerWidth), height: whole(page?.innerHeight ?? tab?.innerHeight) }
      if (this.id === 1 && !state.shown) {
        const { width, height } = readSettings(state.options as Record<string, unknown>)
        return { ...bounds, width, height }
      }
      if (!this.isMaximized() && !this.isFullScreen()) state.normal = { ...bounds }
      return bounds
    }

    /** The bounds the window had before it filled the screen or the tab. */
    getNormalBounds (): Rectangle {
      const { painted } = this[STATE]
      if (painted !== undefined) return painted.normalBounds()
      const bounds = this.getBounds()
      return { ...this[STATE].normal ?? bounds }
    }

    /** The bounds: a tab has no frame, and a painted window's title bar is above them. */
    getContentBounds (): Rectangle {
      const { painted } = this[STATE]
      return painted !== undefined ? painted.contentBounds() : this.getBounds()
    }

    getSize (): number[] {
      const { width, height } = this.getBounds()
      return [width, height]
    }

    getContentSize (): number[] {
      const { width, height } = this.getContentBounds()
      return [width, height]
    }

    getPosition (): number[] {
      const { x, y } = this.getBounds()
      return [x, y]
    }

    setBounds (bounds: Partial<Rectangle>): void { this[STATE].painted?.setBounds(bounds) }
    setSize (width: number, height: number): void { this.setBounds({ width, height }) }
    setPosition (x: number, y: number): void { this.setBounds({ x, y }) }
    setContentSize (width: number, height: number): void { this.setBounds({ width, height }) }
    setContentBounds (bounds: Rectangle): void { this.setBounds(bounds) }

    center (): void { this[STATE].painted?.center() }

    getTitle (): string { return this[STATE].title ?? deps.defaultTitle(this[STATE].options) }

    setTitle (title: string): void {
      const state = this[STATE]
      state.title = String(title)
      state.painted?.change(() => {})
    }

    /** A window created with `show: false` turns visible and emits `show`. A later one is painted and takes the focus; the tab is on screen already. */
    show (): void {
      const state = this[STATE]
      if (state.painted !== undefined) {
        state.shown = true
        state.painted.show()
      } else if (!state.shown && this.id === 1) {
        state.shown = true
        this.emit('show', electronEvent())
      }
    }

    showInactive (): void {
      const state = this[STATE]
      if (state.painted === undefined) { this.show(); return }
      state.shown = true
      state.painted.show(false)
    }

    hide (): void {
      const state = this[STATE]
      if (state.painted === undefined) return
      state.shown = false
      state.painted.hide()
    }

    // The menu bar members, which `menu-host.ts` gives both classes of window where it draws the bar.
    setMenu (_menu: unknown): void {}
    removeMenu (): void {}
    setMenuBarVisibility (_visible: boolean): void {}
    isMenuBarVisible (): boolean { return false }
    setAutoHideMenuBar (_hide: boolean): void {}
    isMenuBarAutoHide (): boolean { return false }

    focus (): void {
      const { painted } = this[STATE]
      if (painted !== undefined) {
        painted.stack.focus(painted)
        return
      }
      deps.focusTab()
    }

    blur (): void {
      const { painted } = this[STATE]
      if (painted?.focused === true) painted.stack.leave(painted)
    }

    maximize (): void { this[STATE].painted?.maximize() }
    unmaximize (): void { this[STATE].painted?.unmaximize() }
    minimize (): void { this[STATE].painted?.minimize() }
    restore (): void { this[STATE].painted?.restore() }
    moveTop (): void {
      const { painted } = this[STATE]
      painted?.stack.raise(painted)
    }

    moveAbove (_mediaSourceId: string): void { this.moveTop() }
    flashFrame (flag: boolean): void { this[STATE].painted?.change((settings) => { settings.flash = Boolean(flag) }) }

    /** The tab's window shows its page full screen, at once after a click or a key and else at the next one; a later window fills the tab. */
    setFullScreen (flag: boolean): void {
      const { screen, painted } = this[STATE]
      if (painted !== undefined) painted.setFullScreen(Boolean(flag))
      else screen?.set(Boolean(flag))
    }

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

    private setting<K extends keyof WindowSettings> (name: K, value: WindowSettings[K]): void {
      this[STATE].painted?.change((settings) => { settings[name] = value })
    }

    private read<K extends keyof WindowSettings> (name: K, tab: WindowSettings[K]): WindowSettings[K] {
      const { painted } = this[STATE]
      return painted === undefined ? tab : painted.settings[name]
    }

    setMinimumSize (width: number, height: number): void {
      this.setting('minWidth', whole(width))
      this.setting('minHeight', whole(height))
      this.setBounds({})
    }

    setMaximumSize (width: number, height: number): void {
      this.setting('maxWidth', whole(width))
      this.setting('maxHeight', whole(height))
      this.setBounds({})
    }

    getMinimumSize (): number[] { return [this.read('minWidth', 0), this.read('minHeight', 0)] }
    getMaximumSize (): number[] { return [this.read('maxWidth', 0), this.read('maxHeight', 0)] }
    setResizable (flag: boolean): void { this.setting('resizable', Boolean(flag)) }
    isResizable (): boolean { return this.read('resizable', true) }
    setMovable (flag: boolean): void { this.setting('movable', Boolean(flag)) }
    isMovable (): boolean { return this.read('movable', true) }
    setMinimizable (flag: boolean): void { this.setting('minimizable', Boolean(flag)) }
    isMinimizable (): boolean { return this.read('minimizable', true) }
    setMaximizable (flag: boolean): void { this.setting('maximizable', Boolean(flag)) }
    isMaximizable (): boolean { return this.read('maximizable', true) }
    setFullScreenable (flag: boolean): void { this.setting('fullScreenable', Boolean(flag)) }
    isFullScreenable (): boolean { return this.read('fullScreenable', true) }
    setClosable (flag: boolean): void { this.setting('closable', Boolean(flag)) }
    isClosable (): boolean { return this.read('closable', true) }
    setFocusable (flag: boolean): void { this.setting('focusable', Boolean(flag)) }
    isFocusable (): boolean { return this.read('focusable', true) }
    setEnabled (flag: boolean): void { this.setting('enabled', Boolean(flag)) }
    isEnabled (): boolean { return this.read('enabled', true) }
    setAlwaysOnTop (flag: boolean): void { this[STATE].painted?.setAlwaysOnTop(Boolean(flag)) }
    isAlwaysOnTop (): boolean { return this.read('alwaysOnTop', false) }
    setAspectRatio (ratio: number): void { this.setting('aspectRatio', typeof ratio === 'number' && ratio > 0 ? ratio : 0) }
    setOpacity (opacity: number): void { this.setting('opacity', Math.min(Math.max(Number(opacity) || 0, 0), 1)) }
    getOpacity (): number { return this.read('opacity', 1) }
    setHasShadow (flag: boolean): void { this.setting('shadow', Boolean(flag)) }
    hasShadow (): boolean { return this.read('shadow', false) }
    setIgnoreMouseEvents (ignore: boolean): void { this.setting('clickThrough', Boolean(ignore)) }
    isModal (): boolean { return this[STATE].painted !== undefined && this[STATE].painted.settings.modal && this[STATE].painted.parent !== undefined }

    /** Paints the page's background while the page is held, as the option does; a later window's body too. */
    setBackgroundColor (backgroundColor: string): void {
      const state = this[STATE]
      state.color = String(backgroundColor)
      this.setting('color', state.color)
      const { seat } = state
      if (seat?.paint !== undefined) seat.paint(state.color)
      else seat?.host()?.paint(state.color)
    }

    getBackgroundColor (): string { return this[STATE].color ?? '#FFFFFF' }

    /** `close`, which a listener may prevent, then the window goes and `closed` fires. The first window's tab stays. */
    close (): void {
      if (this[STATE].destroyed) return
      const event = electronEvent()
      this.emit('close', event)
      if (!event.defaultPrevented) this.closed()
    }

    /** What a `close` that nothing refused does. The first window's children go with it here, and stay at `destroy`, as in Electron. */
    protected closed (): void {
      if (this.id === 1) for (const child of this.getChildWindows()) child.destroy()
      this.destroy()
    }

    /** As `close`, with no `close` event to prevent it. A later window's children go with it, first. */
    destroy (): void {
      if (this[STATE].destroyed) return
      if (this.id !== 1) for (const child of this.getChildWindows()) child.destroy()
      this[STATE].destroyed = true
      this[STATE].painted?.destroy()
      const closed = this.id === 1 ? deps.closingTab(this) : undefined
      deps.forget(this)
      closed?.()
      refuseDestroyed(this)
      this.emit('closed')
      deps.closed(this)
    }

    /** A `WebContentsView` whose `webContents` is the window's, where it has one; the views added to it are drawn in the window. */
    get contentView (): ViewLike { return deps.views().contentViewOf(this as never) }
    set contentView (view: ViewLike) { this.setContentView(view) }
    getContentView (): ViewLike { return this.contentView }
    setContentView (view: ViewLike): void { deps.views().setContentViewOf(this as never, view) }

    getParentWindow (): BaseWindow | null { return deps.parentOf(this) }
    getChildWindows (): BaseWindow[] { return deps.childrenOf(this) }
    setParentWindow (parent: BaseWindow | null): void { deps.setParentOf(this, parent) }
  }

  return BaseWindow
}
