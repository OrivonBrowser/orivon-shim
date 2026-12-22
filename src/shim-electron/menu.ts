// `Menu` and `MenuItem`: the menus an app builds, its application menu, and what a click on an item does.
//
// This file holds no DOM. What shows a menu (the bar, a `popup`, the keys of an accelerator) is `menu-host.ts`, which
// is given as `MenuShow`; without one a menu is built, read back and clicked, and nothing is drawn.
//
// A click is Electron's: a checkbox toggles and a radio item becomes the one of its group before anything runs, then a
// role with an action of its own runs it, and else the template's `click` does (`menu-roles.ts`).

import { EventEmitter } from './emitter.js'
import { DEFAULT_TEMPLATE, ROLES, hasAction } from './menu-roles.js'
import { arrangeTemplate, type Placed } from './menu-template.js'

export type MenuItemType = 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio' | 'header' | 'palette'

/** One entry of a menu template, as much of it as is kept. Any other key is ignored. */
export interface MenuItemOptions {
  label?: string
  sublabel?: string
  toolTip?: string
  type?: MenuItemType
  role?: string
  id?: string
  accelerator?: string
  icon?: unknown
  enabled?: boolean
  visible?: boolean
  checked?: boolean
  registerAccelerator?: boolean
  /** Where `buildFromTemplate` puts the item: ids it goes before or after, in its group or with its group. */
  before?: readonly string[]
  after?: readonly string[]
  beforeGroupContaining?: readonly string[]
  afterGroupContaining?: readonly string[]
  submenu?: ReadonlyArray<MenuItemOptions | ElectronMenuItem> | ElectronMenu
  /** Electron calls it with the item, the focused window and the event. */
  click?: (item: ElectronMenuItem, window: unknown, event: unknown) => void
}

export interface ElectronMenuItem {
  label: string
  sublabel: string
  toolTip: string
  enabled: boolean
  visible: boolean
  checked: boolean
  readonly type: MenuItemType
  readonly role: string | null
  readonly id: string | undefined
  readonly accelerator: string | null
  readonly icon: unknown
  readonly registerAccelerator: boolean
  readonly submenu: ElectronMenu | null
  /** macOS's: Linux keeps the label empty and no accelerator of the person's. */
  readonly accessibilityLabel: string
  readonly userAccelerator: null
  /** The menu the item was appended to. */
  menu: ElectronMenu | undefined
  readonly commandId: number
  /** What a click on the item does: the check, then the role's action or the template's `click`. */
  click: (event?: unknown, window?: unknown, contents?: unknown) => void
  getDefaultRoleAccelerator: () => string | undefined
}

export interface PopupOptions {
  window?: unknown
  x?: number
  y?: number
  positioningItem?: number
  callback?: () => void
}

export interface ElectronMenu extends EventEmitter {
  readonly items: ElectronMenuItem[]
  append: (item: ElectronMenuItem) => void
  insert: (position: number, item: ElectronMenuItem) => void
  /** The item of that id, in this menu or a submenu of it, else `null`. */
  getMenuItemById: (id: string) => ElectronMenuItem | null
  popup: (options?: PopupOptions) => void
  closePopup: (window?: unknown) => void
}

export interface MenuClasses {
  readonly Menu: (new () => ElectronMenu) & {
    buildFromTemplate: (template: ReadonlyArray<MenuItemOptions | ElectronMenuItem>) => ElectronMenu
    /** Keeps `menu` as the application menu; `null` clears it. */
    setApplicationMenu: (menu: ElectronMenu | null) => void
    /** The menu that was set; Electron's default menu before one is, and `null` once cleared. */
    getApplicationMenu: () => ElectronMenu | null
    /** macOS only: Linux has none. */
    sendActionToFirstResponder: undefined
  }
  readonly MenuItem: new (options: MenuItemOptions) => ElectronMenuItem
}

/** What shows menus, where a page does. */
export interface MenuShow {
  appName: () => string
  /** The application menu was set or cleared, or an item of some menu changed. */
  changed: () => void
  popup: (menu: ElectronMenu, options: PopupOptions) => void
  closePopup: (menu: ElectronMenu, window: unknown) => void
  /** Runs the role's action on the window and `webContents` given, or the focused ones. */
  runRole: (role: string, window: unknown, contents: unknown) => void
  /** What a template's `click` is given as its window where the click names none. */
  focusedWindow: () => unknown
}

export interface Menus extends MenuClasses {
  /** The application menu an app set, which is the one drawn: `null` before one is set and once cleared. */
  shownMenu: () => ElectronMenu | null
}

/** Turns on the first radio item of each group of `menu` that has none on, as Electron does as a menu is shown. */
export function checkRadioGroups (menu: ElectronMenu): void {
  let group: ElectronMenuItem[] = []
  for (const item of [...menu.items, undefined]) {
    if (item?.type === 'radio') { group.push(item); continue }
    const [first] = group
    if (first !== undefined && !group.some((each) => each.checked)) first.checked = true
    group = []
  }
}

/** `Menu` and `MenuItem` of one runtime: the application menu is that runtime's own. */
export function createMenus (show?: MenuShow): Menus {
  /** `undefined` until the app sets or clears it. */
  let applicationMenu: ElectronMenu | null | undefined
  let defaultMenu: ElectronMenu | undefined
  let commands = 0
  const changed = (): void => { show?.changed() }

  class MenuItem implements ElectronMenuItem {
    readonly type: MenuItemType
    readonly role: string | null
    readonly id: string | undefined
    readonly accelerator: string | null
    readonly icon: unknown
    readonly registerAccelerator: boolean
    readonly submenu: ElectronMenu | null
    readonly accessibilityLabel = ''
    readonly badge = undefined
    readonly sharingItem = undefined
    readonly userAccelerator = null
    menu: ElectronMenu | undefined
    readonly commandId = ++commands
    sublabel: string
    toolTip: string
    click: ElectronMenuItem['click']
    #label: string
    #enabled: boolean
    #visible: boolean
    #checked: boolean

    constructor (options: MenuItemOptions) {
      const given = options ?? {}
      if (given.label === undefined && given.role === undefined && given.type === undefined) {
        throw new TypeError('Invalid template for MenuItem: must have at least one of label, role or type')
      }
      const { click } = given
      this.role = typeof given.role === 'string' ? given.role.toLowerCase() : null
      const role = this.role === null ? undefined : ROLES[this.role]
      const submenu = given.submenu ?? (given.type === undefined ? role?.submenu?.() : undefined)
      this.submenu = submenu instanceof Menu ? submenu : Array.isArray(submenu) ? Menu.buildFromTemplate(submenu) : null
      this.type = given.type ?? (this.submenu === null ? role?.type ?? 'normal' : 'submenu')
      this.#label = given.label ?? (this.role === 'appmenu' ? show?.appName() ?? '' : role?.label ?? '')
      this.sublabel = given.sublabel ?? ''
      this.toolTip = given.toolTip ?? ''
      this.id = given.id
      this.accelerator = given.accelerator ?? role?.accelerator ?? null
      this.icon = given.icon ?? null
      this.registerAccelerator = given.registerAccelerator ?? true
      this.#enabled = given.enabled ?? true
      this.#visible = given.visible ?? true
      this.#checked = given.checked ?? false
      this.click = (event = {}, window?: unknown, contents?: unknown) => {
        if (this.type === 'checkbox') this.checked = !this.checked
        else if (this.type === 'radio') this.checked = true
        if (this.role !== null && hasAction(this.role)) show?.runRole(this.role, window, contents)
        else if (typeof click === 'function') click(this, window ?? show?.focusedWindow(), event)
      }
    }

    getDefaultRoleAccelerator (): string | undefined { return this.role === null ? undefined : ROLES[this.role]?.accelerator }

    get label (): string { return this.#label }
    set label (value: string) { this.#label = value; changed() }
    get enabled (): boolean { return this.#enabled }
    set enabled (value: boolean) { this.#enabled = value; changed() }
    get visible (): boolean { return this.#visible }
    set visible (value: boolean) { this.#visible = value; changed() }
    get checked (): boolean { return this.#checked }

    /**
     * A radio item cannot be turned off: it is turned on, which turns off the others of its group, the radio items
     * beside it up to any other item.
     */
    set checked (value: boolean) {
      if (this.type === 'radio') {
        if (!value) return
        const items = this.menu?.items ?? []
        const at = items.indexOf(this)
        for (const step of [-1, 1]) {
          for (let next = at + step; at !== -1 && items[next]?.type === 'radio'; next += step) (items[next] as MenuItem).#checked = false
        }
      }
      this.#checked = value
      changed()
    }
  }

  class Menu extends EventEmitter implements ElectronMenu {
    /** Set below the class: macOS has the call, Linux reads `undefined`. */
    declare static readonly sendActionToFirstResponder: undefined
    readonly items: ElectronMenuItem[] = []

    static buildFromTemplate (template: ReadonlyArray<MenuItemOptions | ElectronMenuItem>): Menu {
      if (!Array.isArray(template)) throw new TypeError('Invalid template for Menu: Menu template must be an array')
      const describes = (entry: unknown): boolean => entry instanceof MenuItem || (typeof entry === 'object' && entry !== null &&
        (Object.hasOwn(entry, 'label') || Object.hasOwn(entry, 'role') || (entry as MenuItemOptions).type === 'separator'))
      if (!template.every(describes)) throw new TypeError('Invalid template for MenuItem: must have at least one of label, role or type')
      const menu = new Menu()
      for (const entry of arrangeTemplate(template as ReadonlyArray<Placed>)) {
        menu.append(entry instanceof MenuItem ? entry : new MenuItem(entry as MenuItemOptions))
      }
      return menu
    }

    static setApplicationMenu (menu: ElectronMenu | null): void {
      if (menu && !(menu instanceof Menu)) throw new TypeError('Invalid menu')
      applicationMenu = menu ?? null
      changed()
    }

    static getApplicationMenu (): ElectronMenu | null {
      if (applicationMenu !== undefined) return applicationMenu
      defaultMenu ??= Menu.buildFromTemplate(DEFAULT_TEMPLATE)
      return defaultMenu
    }

    append (item: ElectronMenuItem): void { this.insert(this.items.length, item) }

    insert (position: number, item: ElectronMenuItem): void {
      if (!(item instanceof MenuItem)) throw new TypeError('Invalid item')
      if (position < 0) throw new RangeError(`Position ${position} cannot be less than 0`)
      if (position > this.items.length) throw new RangeError(`Position ${position} cannot be greater than the total MenuItem count`)
      this.items.splice(position, 0, item)
      item.menu = this
      changed()
    }

    getMenuItemById (id: string): ElectronMenuItem | null {
      for (const item of this.items) {
        const found = item.id === id ? item : item.submenu?.getMenuItemById(id)
        if (found !== undefined && found !== null) return found
      }
      return null
    }

    popup (options: PopupOptions = {}): void {
      if (options === null || typeof options !== 'object') throw new TypeError('Options must be an object')
      show?.popup(this, options)
    }
    closePopup (window?: unknown): void { show?.closePopup(this, window) }
  }

  // A bundle renames a class that collides with another module's: an app reads Electron's names.
  Object.defineProperty(Menu, 'name', { value: 'Menu' })
  Object.defineProperty(MenuItem, 'name', { value: 'MenuItem' })
  Object.assign(Menu, { sendActionToFirstResponder: undefined })

  return { Menu, MenuItem, shownMenu: () => applicationMenu ?? null }
}
