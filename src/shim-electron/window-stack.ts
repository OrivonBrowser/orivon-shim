// The painted windows of an app: where each stands in the tab, what covers what, which has the focus, and what a
// pointer does to them. A window after the first is painted inside the tab while it is shown: its chrome
// (`window-frame.ts`) and, over it, the frame of its page. One not shown is not painted at all.
//
// A window's bounds are its own, without the title bar, which stands above them as a window manager's does. Positions
// are read as a place on the screen, the tab's own place plus where the window is in the tab, so that an app placing
// one window beside another is placed right. A window that would not fit the tab is fitted to it while it is
// shown, as a window manager fits one to a small screen; one placed wholly off the screen is left off it.

import { inFocusOrder, pageFocused } from './focus-order.js'
import { layFrame, PLACE_ATTRIBUTE, SIZE_ATTRIBUTE_NAME } from './frame-box.js'
import { electronEvent } from './window-load.js'
import { createWindowChrome, CHROME_MARK, TITLE_HEIGHT, type ChromeButton, type ResizeEdge, type WindowChrome } from './window-frame.js'
import { isLayer, type LayerTheme } from './page-layer.js'
import type { SystemPlace } from './window-system.js'
import type { RealmGlobal } from './seams.js'

export interface Rectangle { x: number, y: number, width: number, height: number }

/** The z-index of the lowest window, above the first window's views (`view-frame.ts`); each window has a band of them. */
const BASE_Z = 2147483100
const BAND = 32
const MINIMIZED_WIDTH = 220

/** What the window model hands the stack of one later window. */
export interface PaintedSource {
  readonly id: number
  /** The `BrowserWindow` or `BaseWindow`, whose events the stack fires. */
  readonly window: { emit: (event: string, ...args: unknown[]) => unknown }
  /** The title shown: the one set, else the page's, else the option's, else the app's name. */
  readonly title: () => string
  /** The icon shown, if any, as an address an `img` loads. */
  readonly icon: () => string | undefined
  /** `true` for a window the app gave no size and no place, which may fill a tab left empty. */
  readonly unplaced: boolean
  /** `close()`, as the close button asks. */
  readonly close: () => void
  /** `true` for a window with no title bar (`frame: false`, `titleBarStyle`). */
  readonly frameless: boolean
  /** Brings a window of the system back into the tab, to be painted from then on. */
  readonly home?: (() => void) | undefined
  /** The page's document, for a window of the system, which the tab's own layout does not reach. */
  readonly document?: (() => Document | undefined) | undefined
}

export interface WindowSettings {
  width: number
  height: number
  x: number | undefined
  y: number | undefined
  minWidth: number
  minHeight: number
  /** 0: no limit. */
  maxWidth: number
  maxHeight: number
  resizable: boolean
  movable: boolean
  minimizable: boolean
  maximizable: boolean
  fullScreenable: boolean
  closable: boolean
  focusable: boolean
  enabled: boolean
  alwaysOnTop: boolean
  modal: boolean
  shadow: boolean
  opacity: number
  clickThrough: boolean
  flash: boolean
  aspectRatio: number
  color: string | undefined
  transparent: boolean
}

export interface StackDeps {
  readonly tab: RealmGlobal
  readonly theme: () => LayerTheme | undefined
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  /** `browser-window-focus` and `browser-window-blur` of `app`. */
  readonly appEvent: (name: string, window: object) => void
  /** Called after every change of place, order or visibility, for the views to follow. */
  readonly changed: () => void
  /** The first window may have lost the focus to a painted one, or have it back. */
  readonly tabFocus?: () => void
  /** The elements of the first window a modal child of it makes inert. */
  readonly tabElements: () => ReadonlyArray<Element | null | undefined>
}

export interface Area extends Rectangle {
  /** Drawn and taking the pointer. */
  readonly shown: boolean
  /** The z-index of the page; views stand above it. */
  readonly z: number
  readonly opacity: number
  readonly inert: boolean
}

interface View {
  readonly innerWidth?: number
  readonly innerHeight?: number
  readonly screenX?: number
  readonly screenY?: number
  readonly screen?: { readonly width?: number, readonly height?: number, readonly availWidth?: number, readonly availHeight?: number }
  addEventListener?: (type: string, listener: (event: Event) => void, capture?: boolean) => void
}

const PLAIN_THEME: LayerTheme = { shouldUseDarkColors: false, on: () => undefined, removeListener: () => undefined }
const finite = (value: unknown, otherwise: number): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : otherwise

export class PaintedWindow {
  readonly settings: WindowSettings
  parent: PaintedWindow | 'tab' | undefined
  readonly children: PaintedWindow[] = []
  shown: boolean
  minimized = false
  maximized = false
  fullScreen = false
  destroyed = false
  /** `true` once a first load was refused: nothing is painted until one is taken. */
  refused = false
  raised = 0
  minimizedAt = 0
  /** `true` from a turn after the window was first on screen: the person has been looking at it. */
  seen = false
  /** `true` once the app has given the window a size or a place. */
  private placed: boolean
  /** Maximised by `fill`, which a size or a place the app gives undoes. */
  private filled = false
  frame: HTMLElement | undefined
  /** The window of the system the page is in; the window is not painted while it has one. */
  system: SystemPlace | undefined
  /** What the app was last told cannot be done to a window of the system. */
  private readonly warned = new Set<string>()
  private chrome: WindowChrome | undefined
  /** What the last paint placed, for `resize` and `move`. */
  private last: Rectangle | undefined

  constructor (readonly stack: WindowStack, readonly source: PaintedSource, settings: WindowSettings, shown: boolean, parent: PaintedWindow | 'tab' | undefined) {
    this.settings = settings
    this.placed = !source.unplaced
    this.shown = shown
    this.parent = parent
    if (parent instanceof PaintedWindow) parent.children.push(this)
  }

  /** `true` while the window stands painted in the tab. */
  get visible (): boolean {
    if (!this.shown || this.destroyed || this.refused) return false
    if (this.system !== undefined) return true
    for (let at = this.parent; at instanceof PaintedWindow; at = at.parent) if (at.minimized) return false
    return true
  }

  get focused (): boolean { return this.stack.active === this }

  /** The bounds in the tab's viewport: stored for a window that is not painted, fitted to the tab for one that is. */
  local (): Rectangle {
    const real = this.system?.bounds()
    if (real !== undefined) {
      const origin = this.stack.origin()
      return { ...real, x: real.x - origin.x, y: real.y - origin.y }
    }
    const { width: vw, height: vh } = this.stack.viewport()
    const title = this.titleHeight()
    if (this.fullScreen) return { x: 0, y: 0, width: vw, height: vh }
    if (this.maximized) return { x: 0, y: title, width: vw, height: Math.max(0, vh - title) }
    const { settings } = this
    const at = this.position()
    const stored = { ...at, width: settings.width, height: settings.height }
    if (!this.visible || vw === 0 || !this.stack.onScreen(stored)) return stored
    const width = Math.min(stored.width, vw)
    const height = Math.min(stored.height, Math.max(0, vh - title))
    return { x: Math.min(Math.max(stored.x, 0), vw - width), y: Math.min(Math.max(stored.y, title), Math.max(title, vh - height)), width, height }
  }

  /** The bounds as Electron answers them: on the screen. */
  bounds (): Rectangle {
    const origin = this.stack.origin()
    const box = this.local()
    return { x: box.x + origin.x, y: box.y + origin.y, width: box.width, height: box.height }
  }

  /** The page's box, which is the window's: its title bar is above the bounds, and nothing takes room inside them. */
  contentBounds (): Rectangle {
    return this.bounds()
  }

  normalBounds (): Rectangle {
    const origin = this.stack.origin()
    const at = this.position()
    return { x: at.x + origin.x, y: at.y + origin.y, width: this.settings.width, height: this.settings.height }
  }

  titleHeight (): number { return this.source.frameless || this.fullScreen ? 0 : TITLE_HEIGHT }

  /** Where the window stands, centred on its parent or the tab where no position was given. */
  private position (): { x: number, y: number } {
    const { settings } = this
    if (settings.x === undefined || settings.y === undefined) {
      const viewport = this.stack.viewport()
      const over = this.parent instanceof PaintedWindow ? this.parent.local() : { x: 0, y: 0, ...viewport }
      settings.x ??= Math.round(over.x + (over.width - settings.width) / 2)
      settings.y ??= Math.round(over.y + (over.height - settings.height) / 2)
      // A title bar above the top of the tab could never be reached again.
      if (settings.y >= 0 || settings.y > -this.titleHeight()) settings.y = Math.max(settings.y, this.titleHeight())
    }
    return { x: settings.x, y: settings.y }
  }

  // ---- What an app and a person do

  private emit (event: string, ...args: unknown[]): boolean {
    const made = electronEvent()
    try { this.source.window.emit(event, made, ...args) } catch (error) { this.stack.report(error) }
    return !made.defaultPrevented
  }

  private moved (before: Rectangle): void {
    const after = this.local()
    if (after.width !== before.width || after.height !== before.height) this.emit('resize')
    if (after.x !== before.x || after.y !== before.y) this.emit('move')
  }

  /** Changes what the window is and paints it, firing `resize` and `move` for what moved. */
  change (run: (settings: WindowSettings) => void): void {
    const before = this.local()
    run(this.settings)
    this.stack.paint()
    this.moved(before)
  }

  /** Bounds as an app gives them: on the screen, and unchanged where left out. */
  setBounds (given: Partial<Rectangle>): void {
    const origin = this.stack.origin()
    if (Object.values(given).some((value) => value !== undefined)) this.place()
    // The browser moves a window of the system when it will, and `resize` and `move` come once it has (`looked`).
    this.system?.move({
      x: given.x, y: given.y,
      width: given.width === undefined ? undefined : this.limit(finite(given.width, this.settings.width), this.settings.minWidth, this.settings.maxWidth),
      height: given.height === undefined ? undefined : this.limit(finite(given.height, this.settings.height), this.settings.minHeight, this.settings.maxHeight)
    })
    this.change((settings) => {
      const at = this.position()
      settings.x = given.x === undefined ? at.x : finite(given.x - origin.x, at.x)
      settings.y = given.y === undefined ? at.y : finite(given.y - origin.y, at.y)
      settings.width = this.limit(finite(given.width, settings.width), settings.minWidth, settings.maxWidth)
      settings.height = this.limit(finite(given.height, settings.height), settings.minHeight, settings.maxHeight)
    })
  }

  private limit (value: number, min: number, max: number): number {
    return Math.max(0, max > 0 ? Math.min(Math.max(value, min), Math.max(max, min)) : Math.max(value, min))
  }

  private place (): void {
    this.placed = true
    if (!this.filled) return
    this.filled = false
    this.maximized = false
  }

  /**
   * Fills the tab as a maximised window does, without showing a hidden one: for the window that is left on an empty
   * tab, where the app said nothing of its size or place and allows it any size.
   */
  fill (): void {
    const { settings } = this
    if (this.system !== undefined || this.placed || this.maximized || this.fullScreen || this.parent !== undefined || settings.modal ||
      !settings.maximizable || !settings.resizable || settings.maxWidth > 0 || settings.maxHeight > 0) return
    const before = this.local()
    this.maximized = true
    this.filled = true
    this.stack.paint()
    this.moved(before)
    this.emit('maximize')
  }

  /** Says what a window of the system cannot do, once. */
  private cannot (member: string): boolean {
    if (this.system === undefined) return false
    if (!this.warned.has(member)) console.warn(`BrowserWindow.${member}: a page cannot do this to a window of the system.`)
    this.warned.add(member)
    return true
  }

  /** Reads where a window of the system is now, and says `resize` and `move` for what changed since the last look. */
  looked (): void {
    if (this.system?.bounds() === undefined) return
    const after = this.local()
    const before = this.last
    this.last = after
    if (before === undefined) return
    if (after.width !== before.width || after.height !== before.height) this.emit('resize')
    if (after.x !== before.x || after.y !== before.y) this.emit('move')
  }

  center (): void {
    this.place()
    const real = this.system?.bounds()
    if (real !== undefined) {
      const screen = (this.stack.tab as unknown as View).screen
      this.system?.move({ x: Math.round(((screen?.availWidth ?? real.width) - real.width) / 2), y: Math.round(((screen?.availHeight ?? real.height) - real.height) / 2) })
      return
    }
    this.change((settings) => {
      settings.x = undefined
      settings.y = undefined
    })
  }

  show (focus = true): void {
    const was = this.shown
    this.shown = true
    if (this.minimized) this.restore()
    this.stack.paint()
    if (!was) this.emit('show')
    if (focus) this.stack.focus(this)
  }

  hide (): void {
    if (!this.shown) return
    this.shown = false
    this.stack.leave(this)
    // A page cannot hide a window of the system: its page goes back to a frame, painted when it is shown again.
    if (this.system !== undefined) this.source.home?.()
    this.stack.paint()
    this.emit('hide')
  }

  minimize (): void {
    if (this.cannot('minimize') || this.minimized || !this.settings.minimizable) return
    this.minimized = true
    this.minimizedAt = this.stack.stamp()
    this.stack.leave(this)
    this.stack.paint()
    this.emit('minimize')
  }

  restore (): void {
    if (this.minimized) {
      this.minimized = false
      this.stack.paint()
      this.emit('restore')
      this.stack.focus(this)
    } else if (this.maximized) this.unmaximize()
  }

  maximize (): void {
    if (this.cannot('maximize') || this.maximized || !this.settings.maximizable) return
    const before = this.local()
    this.maximized = true
    this.minimized = false
    this.shown = true
    this.stack.paint()
    this.moved(before)
    this.emit('maximize')
    this.stack.focus(this)
  }

  unmaximize (): void {
    if (!this.maximized) return
    const before = this.local()
    this.maximized = false
    this.filled = false
    this.stack.paint()
    this.moved(before)
    this.emit('unmaximize')
  }

  setFullScreen (on: boolean): void {
    if ((on && this.cannot('setFullScreen')) || this.fullScreen === on || (on && !this.settings.fullScreenable)) return
    const before = this.local()
    this.fullScreen = on
    this.stack.paint()
    this.moved(before)
    this.emit(on ? 'enter-full-screen' : 'leave-full-screen')
  }

  setAlwaysOnTop (on: boolean): void {
    if ((on && this.cannot('setAlwaysOnTop')) || this.settings.alwaysOnTop === on) return
    this.settings.alwaysOnTop = on
    this.stack.paint()
    this.emit('always-on-top-changed', on)
  }

  setParent (parent: PaintedWindow | 'tab' | undefined): void {
    if (this.parent instanceof PaintedWindow) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = parent
    if (parent instanceof PaintedWindow) parent.children.push(this)
    this.stack.paint()
  }

  /** The page's frame, which every load that makes a new one hands over. */
  attach (frame: HTMLElement | undefined): void {
    this.frame = frame
    // A frame of the tab's is where the page is now: the window of the system it had is closed (`tab-page.ts`).
    if (frame !== undefined) this.system = undefined
    this.refused = false
    this.stack.paint()
  }

  destroy (): void {
    this.destroyed = true
    if (this.parent instanceof PaintedWindow) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = undefined
    this.chrome?.remove()
    this.chrome = undefined
    this.system = undefined
    this.stack.remove(this)
  }

  private ownChrome (): WindowChrome | undefined {
    this.chrome ??= createWindowChrome(this.stack.tab, this.source.id, this.stack.theme(), {
      pointer: (event, what) => { this.drag(event, what) },
      press: () => { this.stack.focus(this) },
      button: (button) => { this.press(button) },
      doubled: () => { if (this.maximized) this.unmaximize(); else this.maximize() }
    })
    return this.chrome
  }

  /** Where the page stands, for its views. */
  area (z: number): Area {
    const box = this.local()
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      shown: this.visible && !this.minimized,
      z: z + 1,
      opacity: this.settings.opacity,
      inert: !this.settings.enabled || this.stack.blocked(this)
    }
  }

  /** Puts the chrome and the page's frame where they are now. `index` counts the windows from the lowest. */
  draw (index: number): void {
    if (this.system !== undefined) {
      this.chrome?.hide()
      // A modal window of its own holds it, as it holds a painted one.
      this.source.document?.()?.documentElement?.toggleAttribute?.('inert', !this.settings.enabled || this.stack.blocked(this))
      return
    }
    const z = BASE_Z + index * BAND
    const painted = this.visible
    if (painted && !this.seen) this.stack.later(() => { if (this.visible) this.seen = true })
    const area = this.area(z)
    if (this.frame !== undefined && typeof this.frame.getAttribute === 'function') {
      if (painted && !this.minimized) {
        const { x, y, width, height, opacity, inert } = area
        this.frame.setAttribute(PLACE_ATTRIBUTE, [x, y, width, height, z + 1, opacity, this.settings.clickThrough ? 1 : 0].join(','))
        this.frame.toggleAttribute?.('inert', inert)
        this.frame.removeAttribute('aria-hidden')
        this.frame.removeAttribute('tabindex')
      } else {
        this.frame.removeAttribute(PLACE_ATTRIBUTE)
        this.frame.setAttribute(SIZE_ATTRIBUTE_NAME, `${String(Math.max(1, this.settings.width))}x${String(Math.max(1, this.settings.height))}`)
        this.frame.setAttribute('aria-hidden', 'true')
        this.frame.setAttribute('tabindex', '-1')
      }
      layFrame(this.frame)
    }
    if (!painted) {
      this.chrome?.hide()
      return
    }
    const chrome = this.ownChrome()
    if (chrome === undefined) return
    const { settings } = this
    const box = this.local()
    const title = this.titleHeight()
    let outer: Rectangle = { x: box.x, y: box.y - title, width: box.width, height: box.height + title }
    if (this.minimized) {
      const viewport = this.stack.viewport()
      const at = this.stack.strip(this)
      const columns = Math.max(1, Math.floor(viewport.width / (MINIMIZED_WIDTH + 4)))
      outer = { x: (at % columns) * (MINIMIZED_WIDTH + 4), y: viewport.height - TITLE_HEIGHT * (Math.floor(at / columns) + 1), width: MINIMIZED_WIDTH, height: TITLE_HEIGHT }
    }
    chrome.draw({
      title: this.source.title(),
      icon: this.source.icon(),
      color: settings.transparent ? 'transparent' : settings.color ?? '#ffffff',
      titled: this.minimized || title > 0,
      buttons: { minimize: settings.minimizable, maximize: settings.maximizable || this.minimized, close: settings.closable },
      maximized: this.maximized,
      minimized: this.minimized,
      focused: this.focused,
      resizable: settings.resizable && !this.fullScreen,
      shadow: settings.shadow && !this.fullScreen && !settings.transparent,
      flash: settings.flash,
      enabled: settings.enabled && !this.stack.blocked(this)
    })
    chrome.place(outer, z, settings.opacity, settings.clickThrough)
  }

  private press (button: ChromeButton): void {
    if (!this.settings.enabled || this.stack.blocked(this)) return
    if (button === 'close') this.source.close()
    else if (button === 'minimize') {
      if (this.minimized) this.restore()
      else this.minimize()
    } else if (this.minimized) this.restore()
    else if (this.maximized) this.unmaximize()
    else this.maximize()
  }

  /** Follows a pointer pressed on the title bar, a drag region or an edge until it is let go. */
  drag (event: PointerEvent, what: 'move' | ResizeEdge): void {
    if (event.button !== 0 || this.minimized || this.fullScreen) return
    this.stack.focus(this)
    if (!this.settings.enabled || this.stack.blocked(this) || (what === 'move' ? !this.settings.movable : !this.settings.resizable || this.maximized)) return
    const target = (what === 'move' ? event.composedPath()[0] : event.currentTarget) as Element
    event.preventDefault()
    const from = { x: event.screenX, y: event.screenY }
    let start = this.local()
    const edge = what === 'move' ? '' : what
    let changed = false
    const move = (next: Event): void => {
      const pointer = next as PointerEvent
      const dx = pointer.screenX - from.x
      const dy = pointer.screenY - from.y
      if (dx === 0 && dy === 0) return
      // A maximised window dragged by its bar comes back to its size under the pointer.
      if (this.maximized) {
        const share = start.width > 0 ? (from.x - this.stack.origin().x) / start.width : 0.5
        this.unmaximize()
        const normal = this.local()
        start = { x: Math.round(pointer.clientX - normal.width * Math.min(Math.max(share, 0.1), 0.9)), y: start.y, width: normal.width, height: normal.height }
        this.settings.x = start.x
        this.settings.y = start.y
        from.x = pointer.screenX
        from.y = pointer.screenY
        this.stack.paint()
        return
      }
      const wanted = what === 'move' ? { ...start, x: start.x + dx, y: start.y + dy } : this.resized(start, edge, dx, dy)
      const origin = this.stack.origin()
      const screen = { x: wanted.x + origin.x, y: wanted.y + origin.y, width: wanted.width, height: wanted.height }
      if (!(what === 'move' ? this.emit('will-move', screen) : this.emit('will-resize', screen, { edge: edgeName(edge) }))) return
      changed = true
      this.change((settings) => {
        settings.x = wanted.x
        settings.y = Math.max(wanted.y, this.titleHeight())
        settings.width = wanted.width
        settings.height = wanted.height
      })
    }
    const end = (): void => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
      target.removeEventListener('lostpointercapture', end)
      if (changed) this.emit(what === 'move' ? 'moved' : 'resized')
    }
    target.setPointerCapture?.(event.pointerId)
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
    target.addEventListener('lostpointercapture', end)
  }

  private resized (start: Rectangle, edge: string, dx: number, dy: number): Rectangle {
    const { settings } = this
    let width = this.limit(start.width + (edge.includes('e') ? dx : edge.includes('w') ? -dx : 0), Math.max(settings.minWidth, 120), settings.maxWidth)
    let height = this.limit(start.height + (edge.includes('s') ? dy : edge.includes('n') ? -dy : 0), Math.max(settings.minHeight, 40), settings.maxHeight)
    if (settings.aspectRatio > 0) {
      if (edge === 'n' || edge === 's') width = Math.round(height * settings.aspectRatio)
      else height = Math.round(width / settings.aspectRatio)
    }
    return { x: edge.includes('w') ? start.x + start.width - width : start.x, y: edge.includes('n') ? start.y + start.height - height : start.y, width, height }
  }

  /** The blur and focus of a change of the active window. */
  announce (event: 'focus' | 'blur'): void {
    inFocusOrder(this.stack.tab, event, () => {
      this.emit(event)
      this.stack.appEvent(`browser-window-${event}`, this.source.window)
    })
  }
}

const edgeName = (edge: string): string => ({ n: 'top', s: 'bottom', e: 'right', w: 'left', ne: 'top-right', nw: 'top-left', se: 'bottom-right', sw: 'bottom-left' })[edge] ?? ''

export class WindowStack {
  private readonly windows: PaintedWindow[] = []
  /** The painted window with the focus; `null` while the first window has it. */
  active: PaintedWindow | null = null
  private count = 0
  private watching = false
  /** The first window has closed: the focus stays among the painted ones, and the tab's page takes none. */
  private tabClosed = false
  /** Whether the tab had the keyboard when it last changed. */
  private held = false

  constructor (private readonly deps: StackDeps) {}

  get tab (): RealmGlobal { return this.deps.tab }
  report (error: unknown): void { this.deps.report(error) }
  appEvent (name: string, window: object): void { this.deps.appEvent(name, window) }
  theme (): LayerTheme {
    try { return this.deps.theme() ?? PLAIN_THEME } catch { return PLAIN_THEME }
  }

  stamp (): number { return ++this.count }
  later (run: () => void): void { this.deps.task(run) }

  /** The highest window that can hold the focus, other than `not`. */
  private top (not?: PaintedWindow): PaintedWindow | undefined {
    // A window of the system takes the focus by its own events, not by being left on top.
    return this.order().reverse().find((each) => each !== not && each.system === undefined && each.visible && !each.minimized && each.settings.focusable && !each.destroyed)
  }

  /**
   * The first window is gone: its children stand on their own, the highest window takes the focus it had, and a window
   * the person has not seen yet may fill the tab. `splash` says the closed window was a splash screen, over which even a
   * window already shown gives way.
   */
  closeTab (splash: boolean): void {
    this.tabClosed = true
    for (const window of this.windows) if (window.parent === 'tab') window.parent = undefined
    for (const window of this.windows) if (splash || !window.seen) window.fill()
    if (this.active === null) this.focus(null)
    this.paint()
  }

  create (source: PaintedSource, settings: WindowSettings, shown: boolean, parent: PaintedWindow | 'tab' | undefined): PaintedWindow {
    const window = new PaintedWindow(this, source, settings, shown, parent)
    window.raised = this.stamp()
    this.windows.push(window)
    this.watch()
    this.paint()
    return window
  }

  viewport (): { width: number, height: number } {
    const view = this.deps.tab as unknown as View
    return { width: finite(view.innerWidth, 0), height: finite(view.innerHeight, 0) }
  }

  /** The tab's place on the screen. */
  origin (): { x: number, y: number } {
    const view = this.deps.tab as unknown as View
    return { x: finite(view.screenX, 0), y: finite(view.screenY, 0) }
  }

  /** Whether `box`, a place in the tab, is on the screen at all. */
  onScreen (box: Rectangle): boolean {
    const view = this.deps.tab as unknown as View
    const viewport = this.viewport()
    const origin = this.origin()
    const width = Math.max(finite(view.screen?.width, 0), origin.x + viewport.width)
    const height = Math.max(finite(view.screen?.height, 0), origin.y + viewport.height)
    return box.x + origin.x < width && box.x + origin.x + box.width > 0 && box.y + origin.y < height && box.y + origin.y + box.height > 0
  }

  /** The windows from the lowest: by `alwaysOnTop` and the last raised, each child over its parent. */
  private order (): PaintedWindow[] {
    const top = (window: PaintedWindow): number => Number(window.settings.alwaysOnTop || window.children.some((child) => child.visible && top(child) === 1))
    const lift = (window: PaintedWindow): number => Math.max(window.raised, ...window.children.map(lift))
    const sorted = (windows: PaintedWindow[]): PaintedWindow[] => [...windows].sort((a, b) => top(a) - top(b) || lift(a) - lift(b))
    const out: PaintedWindow[] = []
    const add = (window: PaintedWindow): void => {
      out.push(window)
      for (const child of sorted(window.children)) add(child)
    }
    for (const window of sorted(this.windows.filter((each) => !(each.parent instanceof PaintedWindow)))) add(window)
    return out
  }

  /** The area of `window`'s page, for its views. */
  area (window: PaintedWindow): Area {
    return window.area(BASE_Z + Math.max(0, this.order().indexOf(window)) * BAND)
  }

  /** The place of a minimised window among the minimised, in the order they were. */
  strip (window: PaintedWindow): number {
    return this.windows.filter((each) => each.visible && each.minimized && each.minimizedAt < window.minimizedAt).length
  }

  /** The shown modal child of `window`, the first window for `'tab'`. */
  private modalOf (window: PaintedWindow | 'tab'): PaintedWindow | undefined {
    return this.windows.find((each) => each.parent === window && each.settings.modal && each.visible)
  }

  blocked (window: PaintedWindow | 'tab'): boolean { return this.modalOf(window) !== undefined }

  /** Draws every window and tells the views. */
  paint (): void {
    this.order().forEach((window, index) => {
      try { window.draw(index) } catch (error) { this.report(error) }
    })
    // A closed first window's page stays as `first-window.ts` left it.
    if (!this.tabClosed) {
      const blocked = this.blocked('tab')
      for (const element of this.deps.tabElements()) element?.toggleAttribute?.('inert', blocked)
    }
    this.deps.changed()
  }

  /** Gives `window` the focus, or the first window's where `null`. */
  focus (window: PaintedWindow | null): void {
    let next = window ?? (this.tabClosed ? this.top() ?? null : null)
    for (;;) {
      const modal = this.modalOf(next ?? 'tab')
      if (modal === undefined) break
      next = modal
    }
    if (next !== null && (!next.visible || next.minimized || !next.settings.focusable || next.destroyed)) return
    const before = this.active
    if (next !== null) for (let at: PaintedWindow | 'tab' | undefined = next; at instanceof PaintedWindow; at = at.parent) at.raised = this.stamp()
    this.active = next
    this.paint()
    if (before === next) {
      // A view's page inside the window keeps the keyboard; an element of the first window's page gives it up.
      if (next !== null && !/^(iframe|webview)$/i.test(this.holder()?.nodeName ?? '')) this.giveKeys(next)
      return
    }
    before?.announce('blur')
    if (before === null || next === null) this.deps.tabFocus?.()
    next?.announce('focus')
    if (next === null) return
    next.settings.flash = false
    this.giveKeys(next)
    this.paint()
  }

  /** The element of the tab's document with the keyboard. */
  private holder (): Element | null | undefined {
    return (this.deps.tab.document as (Document & { readonly activeElement?: Element | null }) | undefined)?.activeElement
  }

  /** The keyboard goes to the page of `next`, where another page has it: the first window's script may have focused a field of its own. */
  private giveKeys (next: PaintedWindow): void {
    if (next.system !== undefined) {
      next.system.focus()
      return
    }
    const frame = next.frame as (HTMLElement & { readonly contentWindow?: { focus?: () => void } | null }) | undefined
    const own = this.holder()
    if (isLayer(own)) return
    if (frame !== undefined && own !== frame) {
      frame.focus?.()
      frame.contentWindow?.focus?.()
    }
    // A window with no page has nothing to give the keyboard to: the page that had it hears no more keys.
    if (frame === undefined) (own as { blur?: () => void } | null | undefined)?.blur?.()
  }

  /** `window` can no longer hold the focus: the highest of the others takes it. */
  leave (window: PaintedWindow): void {
    if (this.active !== window) return
    const next = this.top(window)
    this.active = null
    window.announce('blur')
    if (next === undefined) this.deps.tabFocus?.()
    if (next !== undefined || !this.tabClosed) this.focus(next ?? null)
  }

  /** Raises `window` without focusing it. */
  raise (window: PaintedWindow): void {
    window.raised = this.stamp()
    this.paint()
  }

  remove (window: PaintedWindow): void {
    const at = this.windows.indexOf(window)
    if (at !== -1) this.windows.splice(at, 1)
    if (this.active === window) {
      this.active = null
      const next = this.top()
      if (next !== undefined) this.focus(next)
      else {
        this.deps.tabFocus?.()
        // The keyboard went with the window's page, and the browser gives it to no other.
        if (this.held) (this.deps.tab as { focus?: () => void }).focus?.()
      }
    }
    this.paint()
  }

  /** The focus and size events of a window of the system: the one place its focus is heard. */
  private hear (window: PaintedWindow, event: 'focus' | 'blur' | 'resize'): void {
    if (window.destroyed || window.system === undefined) return
    if (event === 'resize') { window.looked(); return }
    if (event === 'focus') { this.focus(window); return }
    if (this.active !== window) return
    this.active = null
    window.announce('blur')
    this.deps.tabFocus?.()
    this.paint()
  }

  /** A pointer pressed in a window's own page: the window comes up, and a drag region of a frameless one moves it. */
  bindPage (window: PaintedWindow, realm: RealmGlobal): void {
    if (window.system !== undefined) {
      window.system.listen(realm, (event) => { this.hear(window, event) })
      window.looked()
      return
    }
    const page = realm as unknown as View & { getComputedStyle?: (element: Element) => CSSStyleDeclaration }
    page.addEventListener?.('pointerdown', (event) => {
      this.focus(window)
      if (window.source.frameless && draggable(page, event)) window.drag(event as PointerEvent, 'move')
    }, true)
  }

  /** A pointer pressed on the first window's page gives it the focus back; one on a menu or a box the shim draws does not. */
  bindTab (realm: RealmGlobal): void {
    const page = realm as unknown as View
    page.addEventListener?.('pointerdown', (event) => {
      if (this.active === null) return
      const own = event.composedPath().some((node) => (node as Partial<Element>).hasAttribute?.(CHROME_MARK) === true || isLayer(node))
      if (!own) this.focus(null)
    }, true)
  }

  private watch (): void {
    if (this.watching) return
    this.watching = true
    this.bindTab(this.deps.tab)
    const view = this.deps.tab as unknown as View
    view.addEventListener?.('resize', () => { this.paint() })
    // The person leaves the tab, or comes back to it, with a painted window in front.
    const document = this.deps.tab.document
    this.held = pageFocused(document)
    const check = (): void => {
      this.deps.task(() => {
        const has = pageFocused(document)
        if (has === this.held) return
        this.held = has
        // A window of the system hears its own: the tab loses the focus as such a window takes it.
        if (this.active?.system === undefined) this.active?.announce(has ? 'focus' : 'blur')
      })
    }
    view.addEventListener?.('focus', check)
    view.addEventListener?.('blur', check)
    document?.addEventListener?.('visibilitychange', check)
  }
}

/** Whether the element pressed, or the nearest one that says, is a `-webkit-app-region: drag` area. */
function draggable (page: { getComputedStyle?: (element: Element) => CSSStyleDeclaration }, event: Event): boolean {
  for (const node of event.composedPath()) {
    if ((node as Node).nodeType !== 1 || page.getComputedStyle === undefined) continue
    const style = page.getComputedStyle(node as Element)
    const region = style.getPropertyValue('app-region') || style.getPropertyValue('-webkit-app-region')
    if (region === 'no-drag') return false
    if (region === 'drag') return true
  }
  return false
}
