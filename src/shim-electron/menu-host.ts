// What shows an app's menus: the menu bar of the first window, `popup`, the accelerators, the menu members of a
// window and `app.showAboutPanel`.
//
// Electron on Linux draws the application menu as a bar in the window, outside the page. A tab has no such place, so
// the bar here lies over the top of the page when asked for and takes nothing from it (`menu-bar.ts`). Only a menu the
// app set is drawn, so an app that sets none looks and hears keys as the page alone does; a frameless window has no
// bar, and `autoHideMenuBar` leaves it to Alt and F10. Only the first window, the tab, is on screen.

import { matches, parseAccelerator } from './accelerators.js'
import { createMenuBar, createMenuFocus } from './menu-bar.js'
import { BAR_HEIGHT, MENU_CSS, barItems, drawBar, drawDropdown, drawnItems, labelParts, type Dropdown } from './menu-draw.js'
import { composing, keptFromMenu, typedInField } from './menu-editing.js'
import { createMenuKeys } from './menu-keys.js'
import { NATIVE_KEYS, runRole } from './menu-roles.js'
import { checkRadioGroups, createMenus, type ElectronMenu, type ElectronMenuItem, type MenuClasses, type PopupOptions } from './menu.js'
import { createPageLayer, modalOpen, onModal, type LayerRealm, type LayerTheme, type PageLayer } from './page-layer.js'

/** What of a window's options says how its menu bar is. */
export interface MenuWindowOptions {
  readonly frame?: unknown
  readonly titleBarStyle?: unknown
  readonly autoHideMenuBar?: unknown
}

export interface MenuHostDeps {
  readonly global: unknown
  /** The window model: its class, its windows, the first of which is the tab, and the tab's `webContents`. */
  readonly windows: { readonly BrowserWindow: unknown, readonly tab: unknown, all: () => readonly unknown[] }
  /** `electron.app`. */
  readonly app: unknown
  /** `electron.nativeTheme`, read as a menu is first drawn. */
  theme: () => LayerTheme | undefined
  readonly page: { readonly held?: boolean, whenDomReady: () => Promise<void> }
  options: (window: unknown) => MenuWindowOptions | undefined
  report: (error: unknown) => void
}

interface BarState {
  /** The window's own menu (`setMenu`, `removeMenu`); `undefined` for the application menu. */
  menu?: ElectronMenu | null
  /** What `isMenuBarVisible` answers where there is a menu: Electron's, a window with `autoHideMenuBar` starting hidden. */
  visible: boolean
  autoHide: boolean
  /** `setMenuBarVisibility(false)` was the last word: not even Alt brings the bar. */
  hidden: boolean
}

interface Open {
  readonly menu: ElectronMenu
  readonly dropdown: Dropdown
  /** The bar title it hangs from; `undefined` for a `popup`. */
  readonly index: number | undefined
  readonly shown: Set<ElectronMenu>
  readonly callback: (() => void) | undefined
}

interface Pointer { readonly clientX: number, readonly clientY: number }

/** Who may ask for the bar: nobody, Alt and F10, or also the top edge, or also the app as it first sets a menu. */
type BarMode = 'none' | 'keys' | 'edge' | 'peek'

/** What is left of the open menu: nothing, its title to be pressed again, or another menu in its place. */
type Closing = 'done' | 'toggle' | 'switch'

const PLAIN_THEME: LayerTheme = { shouldUseDarkColors: false, on: () => undefined, removeListener: () => undefined }

export function createMenuHost (deps: MenuHostDeps): MenuClasses {
  const global = deps.global as LayerRealm & {
    addEventListener?: Window['addEventListener']
    removeEventListener?: Window['removeEventListener']
    setTimeout?: (run: () => void, ms?: number) => unknown
    clearTimeout?: (timer: any) => void
  }
  const app = deps.app as Record<string, unknown> & { on?: (event: string, listener: () => void) => void, getName?: () => string, getVersion?: () => string }
  const states = new WeakMap<object, BarState>()
  const noWindow: BarState = { visible: true, autoHide: false, hidden: false }
  const ignoring = new WeakSet<object>()
  let layer: PageLayer | undefined
  let open: Open | undefined
  let pending = false
  let waiting = false
  let peeked = false
  let watching = false
  /** The press of Alt, while nothing else has been pressed since. */
  let altDown: KeyboardEvent | undefined
  let pointer: Pointer = { clientX: 0, clientY: 0 }

  const first = (): unknown => deps.windows.all()[0]
  const stateOf = (window: unknown): BarState => {
    if (typeof window !== 'object' || window === null) return noWindow
    let state = states.get(window)
    if (state === undefined) {
      const autoHide = deps.options(window)?.autoHideMenuBar === true
      state = { visible: !autoHide, autoHide, hidden: false }
      states.set(window, state)
    }
    return state
  }
  const frameless = (window: unknown): boolean => {
    const given = typeof window === 'object' && window !== null ? deps.options(window) : undefined
    return given?.frame === false || (given?.titleBarStyle !== undefined && given.titleBarStyle !== 'default')
  }
  const menuOf = (window: unknown): ElectronMenu | null => {
    const own = stateOf(window).menu
    return own !== undefined ? own : menus.shownMenu()
  }
  const focusedWindow = (): unknown =>
    (deps.windows.BrowserWindow as { getFocusedWindow?: () => unknown } | undefined)?.getFocusedWindow?.() ?? first()
  const contentsOf = (window: unknown): unknown => (window as { webContents?: unknown } | undefined)?.webContents ?? deps.windows.tab

  const layerNow = (): PageLayer => {
    layer ??= createPageLayer(global, deps.theme() ?? PLAIN_THEME)
    return layer
  }
  const guard = (run: () => void): void => {
    try { run() } catch (error) { deps.report(error) }
  }

  // ---- The bar

  const modal = (): boolean => global.document !== undefined && modalOpen(global.document)
  const fullScreen = (): boolean => global.document?.fullscreenElement != null
  const focus = createMenuFocus(() => global.document)

  const barMode = (): BarMode => {
    const window = first()
    const menu = menuOf(window)
    const state = stateOf(window)
    if (menu === null || barItems(menu).length === 0 || frameless(window) || state.hidden) return 'none'
    if (state.autoHide) return 'keys'
    if (!state.visible) return 'none'
    return fullScreen() ? 'edge' : 'peek'
  }

  const bar = createMenuBar({
    setTimeout: (run, ms) => (global.setTimeout ?? setTimeout)(run, ms),
    clearTimeout: (timer) => { (global.clearTimeout ?? clearTimeout)(timer as number) },
    draw: (menu, held) => drawBar(layerNow(), global.document as Document, menu, press, held),
    busy: () => open !== undefined || (bar.drawn?.focused() ?? -1) !== -1
  })

  /** Ends what the bar was asked for: it leaves, and the focus goes back. */
  const dismissBar = (): void => {
    focus.giveBack()
    bar.hide()
  }

  /** Shows the bar as Alt or F10 asks; `false` where it may not be asked. */
  const summon = (): boolean => {
    const menu = menuOf(first())
    if (menu === null || barMode() === 'none' || modal() || global.document === undefined || deps.page.held === true) return false
    bar.show(menu)
    return true
  }

  const focusTitle = (index: number): void => {
    const drawn = bar.drawn
    if (drawn === undefined) return
    const at = ((index % drawn.titles.length) + drawn.titles.length) % drawn.titles.length
    const title = drawn.titles[at]
    if (title !== undefined) focus.take(title)
    drawn.select(at)
  }

  // ---- The open menu

  const close = (closing: Closing = 'done', after?: () => void): void => {
    const was = open
    if (was === undefined) return
    open = undefined
    was.dropdown.close()
    bar.drawn?.select(-1)
    // Before anything runs: a role acts on what has the focus.
    if (closing !== 'switch') focus.giveBack()
    if (closing === 'done' && was.index !== undefined) bar.hide()
    if (after !== undefined) guard(after)
    for (const menu of was.shown) guard(() => { menu.emit('menu-will-close', { sender: menu }) })
    if (was.callback !== undefined) guard(was.callback)
  }

  const show = (menu: ElectronMenu, at: { x: number, y: number }, more: { index?: number, positioningItem?: number | undefined, window: unknown, callback?: (() => void) | undefined }): void => {
    const document = global.document
    if (document === undefined) return
    const shown = new Set<ElectronMenu>()
    const dropdown = drawDropdown(layerNow(), document, menu, {
      ...at,
      positioningItem: more.positioningItem,
      top: more.index === undefined ? undefined : BAR_HEIGHT,
      focus: (element) => { focus.take(element) },
      willShow: (each) => {
        checkRadioGroups(each)
        shown.add(each)
        guard(() => { each.emit('menu-will-show', { sender: each }) })
      },
      pick: (item, event) => { close('done', () => { item.click(event, more.window, contentsOf(more.window)) }) },
      dismiss: () => { close() }
    })
    open = { menu, dropdown, index: more.index, shown, callback: more.callback }
  }

  /** Opens the menu of a title, or clicks a title that has none. Opened `fromKeys`, its first item is chosen, as GTK's is. */
  const openTitle = (index: number, fromKeys = false): void => {
    const drawn = bar.drawn
    if (drawn === undefined || global.document === undefined) return
    const items = barItems(bar.menu as ElectronMenu)
    const at = ((index % items.length) + items.length) % items.length
    const item = items[at]
    if (item === undefined) return
    close('switch')
    if (item.submenu === undefined) {
      if (!item.enabled) return
      dismissBar()
      guard(() => { item.click({}, first(), contentsOf(first())) })
      return
    }
    let x = 0
    for (const title of drawn.titles.slice(0, at)) x += title.offsetWidth
    show(item.submenu, { x, y: BAR_HEIGHT }, { index: at, window: first() })
    if (fromKeys) open?.dropdown.key('Home')
    drawn.select(at, true)
  }

  /** The arrows walk onto a title: its menu opens, and one with no menu is only chosen. */
  const walkTo = (index: number): void => {
    const items = barItems(bar.menu as ElectronMenu)
    const at = ((index % items.length) + items.length) % items.length
    if (items[at]?.submenu !== undefined) { openTitle(at, true); return }
    close('switch')
    focusTitle(at)
  }

  const press = (index: number, how: 'press' | 'over'): void => {
    if (modal()) return
    const current = open?.index
    if (how === 'press') {
      if (current === index) close('toggle')
      else openTitle(index)
    } else if (current !== undefined && current !== index) {
      openTitle(index)
    }
  }

  const titleOf = (menu: ElectronMenu, key: string): number => barItems(menu).findIndex((item) => labelParts(item.label).access === key.toLowerCase())

  // ---- Keeping the bar as the app's menus are

  /** A modal is over everything, and full screen takes the bar away until it is asked for. */
  const watch = (): void => {
    const document = global.document
    if (watching || document?.documentElement == null) return
    watching = true
    onModal(global, () => {
      close()
      dismissBar()
    })
    document.addEventListener('fullscreenchange', () => {
      close()
      dismissBar()
    })
  }

  const refresh = (): void => {
    pending = false
    const window = first()
    const menu = menuOf(window)
    keys.listen(menu !== null || open !== undefined)
    const document = global.document
    if (document === undefined) return
    if (deps.page.held === true) {
      if (waiting || menu === null) return
      waiting = true
      void deps.page.whenDomReady().then(() => { waiting = false; refresh() })
      return
    }
    const mode = barMode()
    if (open?.index !== undefined && (mode === 'none' || menu === null || open.menu !== barItems(menu)[open.index]?.submenu)) close()
    if (menu === null || mode === 'none') {
      if (bar.drawn !== undefined) dismissBar()
      return
    }
    watch()
    if (bar.drawn !== undefined) {
      bar.show(menu)
      if (open?.index !== undefined) bar.drawn.select(open.index, true)
    } else if (!peeked && mode === 'peek' && open === undefined && !modal()) {
      peeked = true
      bar.peek(menu)
    }
  }

  const changed = (): void => {
    if (pending) return
    pending = true
    queueMicrotask(() => { guard(refresh) })
  }

  // ---- The keys

  /**
   * The item of `menu` whose accelerator the press is. As Electron: an enabled item, in a disabled submenu too, and the
   * last of those that share one.
   */
  const accelerated = (menu: ElectronMenu, event: KeyboardEvent): ElectronMenuItem | undefined => {
    let found: ElectronMenuItem | undefined
    for (const item of menu.items) {
      if (item.submenu !== undefined) {
        found = accelerated(item.submenu, event) ?? found
        continue
      }
      if (!item.enabled || !item.registerAccelerator || item.accelerator === undefined) continue
      const parsed = parseAccelerator(item.accelerator)
      if (parsed !== undefined && matches(parsed, event)) found = item
    }
    return found
  }

  /** The press is the key the browser acts on itself for the item's role. */
  const browsersOwn = (item: ElectronMenuItem, event: KeyboardEvent): boolean => {
    if (item.role === undefined || !NATIVE_KEYS.has(item.role)) return false
    const own = item.getDefaultRoleAccelerator()
    const parsed = own === undefined ? undefined : parseAccelerator(own)
    return parsed !== undefined && matches(parsed, event)
  }

  const take = (event: KeyboardEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /** A key while a menu is open: all of them are the menu's. */
  const menuKey = (event: KeyboardEvent): void => {
    take(event)
    // A key held since it opened the menu picks nothing in it; only the arrows move on a repeat.
    if (open === undefined || (event.repeat && !event.key.startsWith('Arrow'))) return
    const { index } = open
    if (event.key === 'Alt') close()
    else if (!open.dropdown.key(event.key) && index !== undefined) walkTo(index + (event.key === 'ArrowLeft' ? -1 : 1))
  }

  /** A key while a title has the focus and no menu is open. `false` for one that is not the bar's, which then goes on. */
  const barKey = (event: KeyboardEvent, at: number): boolean => {
    const menu = bar.menu as ElectronMenu
    const plain = !event.ctrlKey && !event.metaKey
    const access = plain && event.key.length === 1 && event.key !== ' ' ? titleOf(menu, event.key) : -1
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') focusTitle(at + (event.key === 'ArrowLeft' ? -1 : 1))
    else if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { if (!event.repeat) openTitle(at, true) }
    else if (['Escape', 'Alt', 'F10'].includes(event.key)) { if (!event.repeat) dismissBar() }
    else if (access !== -1) openTitle(access, true)
    else {
      dismissBar()
      return false
    }
    take(event)
    return true
  }

  const keys = createMenuKeys(global, {
    keydownFirst: (event) => {
      altDown = undefined
      if (open !== undefined) { menuKey(event); return false }
      // A message box or a dialog has the keys to itself.
      if (modal() || composing(event)) return false
      const titled = bar.drawn?.focused() ?? -1
      if (titled !== -1 && barKey(event, titled)) return false
      if (event.key === 'Alt' && !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.repeat) altDown = event
      return true
    },
    keyup: (event) => {
      if (event.key !== 'Alt') return
      const down = altDown
      altDown = undefined
      if (down === undefined || down.defaultPrevented || event.defaultPrevented || modal()) return
      if (summon()) focusTitle(0)
    },
    keydown: (event) => {
      if (event.defaultPrevented || open !== undefined) return
      const window = first()
      const contents = contentsOf(window)
      if (typeof contents === 'object' && contents !== null && ignoring.has(contents)) return
      const menu = menuOf(window)
      if (menu === null) return
      const item = accelerated(menu, event)
      if (item !== undefined) {
        if (keptFromMenu(event) || browsersOwn(item, event)) return
        if (!typedInField(event)) event.preventDefault()
        const { ctrlKey, shiftKey, altKey, metaKey } = event
        guard(() => { item.click({ ctrlKey, shiftKey, altKey, metaKey, triggeredByAccelerator: true }, window, contents) })
        return
      }
      if (event.ctrlKey || event.metaKey || event.repeat) return
      if (event.key === 'F10' && !event.shiftKey && !event.altKey) {
        if (!summon()) return
        event.preventDefault()
        focusTitle(0)
      } else if (event.altKey && event.key.length === 1) {
        const at = titleOf(menu, event.key)
        if (at === -1 || !summon()) return
        event.preventDefault()
        openTitle(at, true)
      }
    },
    pointerdown: () => {
      altDown = undefined
      if (open === undefined && !bar.held) dismissBar()
    },
    pointermove: (y, buttons) => {
      if (open !== undefined || (bar.drawn?.focused() ?? -1) !== -1) return
      const mode = barMode()
      bar.pointer(y, buttons, (mode === 'peek' || mode === 'edge') && !modal() ? menuOf(first()) ?? undefined : undefined)
    },
    pointerleave: () => { bar.gone() },
    blur: () => {
      altDown = undefined
      if (global.document?.hasFocus?.() === false) {
        close()
        dismissBar()
      }
    }
  })

  // Where a `popup` with no point goes: the last place the pointer was pressed.
  const track = (event: Event): void => {
    const { clientX, clientY } = event as MouseEvent
    pointer = { clientX, clientY }
  }
  global.addEventListener?.('pointerdown', track, { capture: true, passive: true })
  global.addEventListener?.('contextmenu', track, { capture: true, passive: true })

  // ---- `popup`

  const popup = (menu: ElectronMenu, options: PopupOptions): void => {
    close()
    const window = options.window ?? focusedWindow()
    // Only the tab's window is on screen: a hidden one shows nothing, and its menu is closed at once.
    if (global.document === undefined || (window !== undefined && window !== first())) {
      queueMicrotask(() => { if (options.callback !== undefined) guard(options.callback) })
      return
    }
    watch()
    const given = typeof options.x === 'number' && typeof options.y === 'number'
    // Keys are read while a menu is open, whether or not the app set one.
    keys.listen(true)
    show(menu, given ? { x: options.x as number, y: options.y as number } : { x: pointer.clientX, y: pointer.clientY }, {
      window,
      positioningItem: options.positioningItem === undefined ? undefined : Math.max(0, drawnItems(menu).indexOf(menu.items[options.positioningItem] as ElectronMenuItem)),
      callback: () => {
        keys.listen(menuOf(first()) !== null)
        options.callback?.()
      }
    })
  }

  const menus = createMenus({
    appName: () => {
      try { return app.getName?.() ?? '' } catch { return '' }
    },
    changed,
    popup,
    closePopup: (menu) => { if (open !== undefined && open.index === undefined && open.menu === menu) close() },
    runRole: (role, window, contents) => {
      const target = window ?? focusedWindow()
      runRole(role, {
        window: target,
        contents: contents ?? contentsOf(target),
        app,
        toggleFullScreen: () => {
          const document = global.document
          const done = document?.fullscreenElement == null ? document?.documentElement.requestFullscreen?.() : document.exitFullscreen?.()
          done?.catch((error: unknown) => { console.warn('togglefullscreen: the browser refused it', error) })
        }
      })
    },
    focusedWindow
  })

  // ---- The members of a window, a `webContents` and `app`

  const prototype = (deps.windows.BrowserWindow as { prototype?: Record<string, unknown> } | undefined)?.prototype
  if (prototype !== undefined) {
    const visible = (window: unknown): boolean => {
      const state = stateOf(window)
      const own = state.menu !== undefined ? state.menu : menus.Menu.getApplicationMenu()
      return own !== null && !frameless(window) && state.visible && !fullScreen()
    }
    const setVisible = (window: unknown, value: unknown): void => {
      const state = stateOf(window)
      state.visible = value === true
      state.hidden = value !== true
      changed()
    }
    // Electron's `isMenuBarVisible` is not changed by it.
    const setAutoHide = (window: unknown, value: unknown): void => {
      stateOf(window).autoHide = value === true
      changed()
    }
    prototype.setMenu = function setMenu (this: object, menu: ElectronMenu | null): void { stateOf(this).menu = menu ?? null; changed() }
    prototype.removeMenu = function removeMenu (this: object): void { stateOf(this).menu = null; changed() }
    prototype.setMenuBarVisibility = function setMenuBarVisibility (this: object, value: unknown): void { setVisible(this, value) }
    prototype.isMenuBarVisible = function isMenuBarVisible (this: object): boolean { return visible(this) }
    prototype.setAutoHideMenuBar = function setAutoHideMenuBar (this: object, value: unknown): void { setAutoHide(this, value) }
    prototype.isMenuBarAutoHide = function isMenuBarAutoHide (this: object): boolean { return stateOf(this).autoHide }
    Object.defineProperty(prototype, 'menuBarVisible', {
      configurable: true,
      get (this: object) { return visible(this) },
      set (this: object, value: unknown) { setVisible(this, value) }
    })
    Object.defineProperty(prototype, 'autoHideMenuBar', {
      configurable: true,
      get (this: object) { return stateOf(this).autoHide },
      set (this: object, value: unknown) { setAutoHide(this, value) }
    })
  }

  const contents = deps.windows.tab === undefined ? undefined : Object.getPrototypeOf(deps.windows.tab) as Record<string, unknown>
  if (contents !== undefined && contents !== Object.prototype) {
    contents.setIgnoreMenuShortcuts = function setIgnoreMenuShortcuts (this: object, ignore: unknown): void {
      if (ignore === true) ignoring.add(this)
      else ignoring.delete(this)
    }
  }

  let about: Record<string, unknown> = {}
  app.setAboutPanelOptions = function setAboutPanelOptions (options: unknown): void { about = { ...(options as Record<string, unknown>) } }
  app.showAboutPanel = function showAboutPanel (): void {
    const document = global.document
    if (document === undefined) return
    const text = (value: unknown, otherwise: () => unknown = () => ''): string => {
      if (typeof value === 'string') return value
      try { return String(otherwise() ?? '') } catch { return '' }
    }
    const box = document.createElement('div')
    box.className = 'about'
    const lines: Array<[string, string]> = [
      // A page with no manifest has no app name to read: the title is what it calls itself.
      ['name', text(about.applicationName, () => app.getName?.()) || document.title],
      ['', text(about.applicationVersion, () => app.getVersion?.())],
      ['', text(about.copyright)],
      ['', text(about.credits)],
      ['', text(about.website)]
    ]
    for (const [name, line] of lines) {
      if (line === '') continue
      const made = document.createElement('p')
      made.className = name
      made.textContent = line
      box.appendChild(made)
    }
    const ok = document.createElement('button')
    ok.textContent = 'OK'
    ok.setAttribute('autofocus', '')
    box.appendChild(ok)
    const panel = layerNow().open(box, { modal: true, css: ABOUT_CSS, onDismiss: () => { panel.close() } })
    ok.addEventListener('click', () => { panel.close() })
  }

  app.on?.('browser-window-created', changed)

  return { Menu: menus.Menu, MenuItem: menus.MenuItem }
}

const ABOUT_CSS = `${MENU_CSS}
.about { min-width: 260px; max-width: 420px; padding: 20px; text-align: center; overflow-wrap: anywhere; }
.about p { margin: 0 0 8px; }
.about .name { font-size: 18px; font-weight: 600; }
.about button { margin-top: 8px; padding: 4px 24px; font: inherit; }
`
