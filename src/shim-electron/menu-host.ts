// What shows an app's menus: the menu bar of the first window, `popup`, the accelerators, the menu members of a
// window and `app.showAboutPanel`.
//
// Electron on Linux draws the application menu as a bar in the window, which takes room from the page. The bar here
// is drawn only for a menu the app set, so an app that sets none looks and hears keys as the page alone does; a
// frameless window has none, and `autoHideMenuBar` shows it over the page on Alt, as `setMenuBarVisibility` hides it.
// Only the first window, the tab, is on screen.

import { matches, parseAccelerator } from './accelerators.js'
import { createMenuKeys } from './menu-keys.js'
import { BAR_HEIGHT, MENU_CSS, barItems, drawBar, drawDropdown, drawnItems, labelParts, type Bar, type Dropdown } from './menu-draw.js'
import { NATIVE_KEYS, runRole } from './menu-roles.js'
import { checkRadioGroups, createMenus, type ElectronMenu, type ElectronMenuItem, type MenuClasses, type PopupOptions } from './menu.js'
import { createPageLayer, type LayerRealm, type LayerTheme, type PageLayer } from './page-layer.js'
import { createPageRoom, type PageRoom, type RoomPage } from './page-room.js'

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
  visible: boolean
  autoHide: boolean
  /** A hidden bar shown for now: `over` the page on Alt, or in the `room` it already had when it began to hide itself. */
  revealed: false | 'over' | 'room'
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

const PLAIN_THEME: LayerTheme = { shouldUseDarkColors: false, on: () => undefined, removeListener: () => undefined }

export function createMenuHost (deps: MenuHostDeps): MenuClasses {
  const global = deps.global as LayerRealm & RoomPage & {
    addEventListener?: Window['addEventListener']
    removeEventListener?: Window['removeEventListener']
  }
  const app = deps.app as Record<string, unknown> & { on?: (event: string, listener: () => void) => void, getName?: () => string, getVersion?: () => string }
  const states = new WeakMap<object, BarState>()
  const noWindow: BarState = { visible: true, autoHide: false, revealed: false }
  const ignoring = new WeakSet<object>()
  let layer: PageLayer | undefined
  let room: PageRoom | undefined
  let bar: { readonly drawn: Bar, readonly menu: ElectronMenu, readonly labels: string } | undefined
  let open: Open | undefined
  let pending = false
  let waiting = false
  let altAlone = false
  let pointer: Pointer = { clientX: 0, clientY: 0 }

  const first = (): unknown => deps.windows.all()[0]
  const stateOf = (window: unknown): BarState => {
    if (typeof window !== 'object' || window === null) return noWindow
    let state = states.get(window)
    if (state === undefined) {
      state = { visible: true, autoHide: deps.options(window)?.autoHideMenuBar === true, revealed: false }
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

  // ---- The open menu

  const close = (after?: () => void): void => {
    const was = open
    if (was === undefined) return
    open = undefined
    was.dropdown.close()
    bar?.drawn.select(-1)
    if (after !== undefined) guard(after)
    for (const menu of was.shown) guard(() => { menu.emit('menu-will-close', { sender: menu }) })
    if (was.callback !== undefined) guard(was.callback)
    if (was.index !== undefined) hideRevealed()
  }

  const show = (menu: ElectronMenu, at: { x: number, y: number }, more: { index?: number, positioningItem?: number | undefined, window: unknown, callback?: (() => void) | undefined }): void => {
    const document = global.document
    if (document === undefined) return
    const shown = new Set<ElectronMenu>()
    const dropdown = drawDropdown(layerNow(), document, menu, {
      ...at,
      positioningItem: more.positioningItem,
      top: more.index === undefined ? undefined : BAR_HEIGHT,
      willShow: (each) => {
        checkRadioGroups(each)
        shown.add(each)
        guard(() => { each.emit('menu-will-show', { sender: each }) })
      },
      pick: (item, event) => { close(() => { item.click(event, more.window, contentsOf(more.window)) }) },
      dismiss: () => { close() }
    })
    open = { menu, dropdown, index: more.index, shown, callback: more.callback }
  }

  /** Opened `fromKeys`, a menu has its first item chosen, as GTK's has. */
  const openTitle = (index: number, fromKeys = false): void => {
    const drawn = bar
    const document = global.document
    if (drawn === undefined || document === undefined) return
    const items = barItems(drawn.menu)
    const at = ((index % items.length) + items.length) % items.length
    const item = items[at]
    if (item === undefined) return
    close()
    // Closing a menu may have taken a hidden bar away.
    if (bar === undefined) return
    if (item.submenu === undefined) {
      if (item.enabled) guard(() => { item.click({}, first(), contentsOf(first())) })
      return
    }
    let x = 0
    for (const title of bar.drawn.titles.slice(0, at)) x += title.offsetWidth
    show(item.submenu, { x, y: BAR_HEIGHT }, { index: at, window: first() })
    if (fromKeys) open?.dropdown.key('Home')
    bar.drawn.select(at)
  }

  const press = (index: number, how: 'press' | 'over'): void => {
    const current = open?.index
    if (how === 'press') {
      if (current === index) close()
      else openTitle(index)
    } else if (current !== undefined && current !== index) {
      openTitle(index)
    }
  }

  // ---- The bar

  const wantsBar = (window: unknown, menu: ElectronMenu | null): menu is ElectronMenu => {
    const state = stateOf(window)
    return menu !== null && barItems(menu).length > 0 && !frameless(window) && state.visible && (!state.autoHide || state.revealed !== false)
  }

  const refresh = (): void => {
    pending = false
    const window = first()
    const menu = menuOf(window)
    keys.listen(menu !== null)
    const document = global.document
    if (document === undefined) return
    if (deps.page.held === true) {
      if (waiting || menu === null) return
      waiting = true
      void deps.page.whenDomReady().then(() => { waiting = false; refresh() })
      return
    }
    if (open?.index !== undefined && open.menu !== barItems(menu ?? open.menu)[open.index]?.submenu) close()
    if (!wantsBar(window, menu)) {
      bar?.drawn.close()
      bar = undefined
      room?.take(0)
      return
    }
    const labels = barItems(menu).map((item) => item.label).join('\n')
    // An app that rewrote its document took the bar with it.
    if (bar === undefined || bar.menu !== menu || bar.labels !== labels || !bar.drawn.connected()) {
      bar?.drawn.close()
      bar = { drawn: drawBar(layerNow(), document, menu, press), menu, labels }
      if (open?.index !== undefined) bar.drawn.select(open.index)
    }
    const state = stateOf(window)
    room ??= createPageRoom(global)
    room.take(state.revealed === 'over' ? 0 : BAR_HEIGHT)
  }

  const changed = (): void => {
    if (pending) return
    pending = true
    queueMicrotask(() => { guard(refresh) })
  }

  function hideRevealed (): void {
    const state = stateOf(first())
    if (state.revealed === false) return
    state.revealed = false
    changed()
  }

  // ---- The keys

  /** The item of `menu` whose accelerator the press is, in a menu and submenus that are enabled. */
  const accelerated = (menu: ElectronMenu, event: KeyboardEvent): ElectronMenuItem | undefined => {
    for (const item of menu.items) {
      if (!item.enabled) continue
      if (item.submenu !== undefined) {
        const found = accelerated(item.submenu, event)
        if (found !== undefined) return found
        continue
      }
      if (!item.registerAccelerator || item.accelerator === undefined) continue
      const parsed = parseAccelerator(item.accelerator)
      if (parsed !== undefined && matches(parsed, event)) return item
    }
    return undefined
  }

  const reveal = (): boolean => {
    const window = first()
    const state = stateOf(window)
    const menu = menuOf(window)
    if (menu === null || frameless(window) || !state.visible || barItems(menu).length === 0) return false
    if (state.autoHide && state.revealed === false) {
      state.revealed = 'over'
      refresh()
    }
    return bar !== undefined
  }

  const take = (event: KeyboardEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const keys = createMenuKeys(global, {
    keydownFirst: (event) => {
      altAlone = event.key === 'Alt' && !event.ctrlKey && !event.shiftKey && !event.metaKey
      if (open !== undefined) {
        take(event)
        // A key held since it opened the menu picks nothing in it; only the arrows move on a repeat.
        if (event.repeat && !event.key.startsWith('Arrow')) return
        const { index } = open
        if (event.key === 'Alt') close()
        else if (!open.dropdown.key(event.key) && index !== undefined) openTitle(index + (event.key === 'ArrowLeft' ? -1 : 1), true)
        altAlone = false
        return
      }
      if (!event.altKey || event.ctrlKey || event.metaKey || event.key.length !== 1) return
      const menu = menuOf(first())
      if (menu === null || accelerated(menu, event) !== undefined) return
      const at = barItems(menu).findIndex((item) => labelParts(item.label).access === event.key.toLowerCase())
      if (at === -1 || !reveal()) return
      take(event)
      openTitle(at, true)
    },
    keyup: (event) => {
      if (event.key !== 'Alt' || !altAlone) return
      altAlone = false
      const state = stateOf(first())
      if (!state.autoHide) return
      if (state.revealed === false) reveal()
      else hideRevealed()
    },
    keydown: (event) => {
      if (event.defaultPrevented) return
      const window = first()
      const contents = contentsOf(window)
      if (typeof contents === 'object' && contents !== null && ignoring.has(contents)) return
      const menu = menuOf(window)
      if (menu === null) return
      const item = accelerated(menu, event)
      if (item === undefined) {
        if (event.key === 'F10' && !event.shiftKey && !event.ctrlKey && !event.altKey && reveal()) {
          event.preventDefault()
          openTitle(0, true)
        }
        return
      }
      if (item.role !== undefined && NATIVE_KEYS.has(item.role)) return
      event.preventDefault()
      const { ctrlKey, shiftKey, altKey, metaKey } = event
      guard(() => { item.click({ ctrlKey, shiftKey, altKey, metaKey, triggeredByAccelerator: true }, window, contents) })
    },
    pointerdown: () => {
      altAlone = false
      if (open === undefined && stateOf(first()).revealed === 'over') hideRevealed()
    },
    blur: () => {
      altAlone = false
      if (global.document?.hasFocus?.() === false) close()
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
    const below = bar !== undefined && stateOf(window).revealed !== 'over' ? BAR_HEIGHT : 0
    const given = typeof options.x === 'number' && typeof options.y === 'number'
    // Keys are read while a menu is open, whether or not the app set one.
    keys.listen(true)
    show(menu, given ? { x: options.x as number, y: (options.y as number) + below } : { x: pointer.clientX, y: pointer.clientY }, {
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
      return own !== null && !frameless(window) && state.visible && (!state.autoHide || state.revealed !== false)
    }
    const setVisible = (window: unknown, value: unknown): void => {
      const state = stateOf(window)
      state.visible = value === true
      state.revealed = false
      changed()
    }
    const setAutoHide = (window: unknown, value: unknown): void => {
      const state = stateOf(window)
      // A bar already on screen stays until a menu of it closes or Alt, as Electron's does.
      state.revealed = value === true && bar !== undefined && window === first() ? 'room' : false
      state.autoHide = value === true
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
