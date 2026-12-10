// `Menu` and `MenuItem`: a menu is built, keeps its structure, and is never shown.
//
// A tab has no menu bar and no context menu of the app's, so nothing here draws. What an app does with a menu beside
// showing it still works: it builds one from a template, sets it as the application menu, reads it back, walks
// `items` and their submenus, finds an item by its label or its id, and sets `enabled` and `checked` on it. No menu
// is shown, so nothing calls an item's `click`, and a `role` does nothing: it gives the item no label and no submenu.
// The members that would show a menu (`popup`, `closePopup`) are rows of `support-rows.ts`, and do nothing.

import { EventEmitter } from './emitter.js'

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
  readonly role: string | undefined
  readonly id: string | undefined
  readonly accelerator: string | undefined
  readonly icon: unknown
  readonly submenu: ElectronMenu | undefined
  /** The menu the item was appended to. */
  menu: ElectronMenu | undefined
  readonly commandId: number
  /** Calls the template's `click`, as a click on the item would. Nothing here calls it. */
  click: (event?: unknown, window?: unknown, contents?: unknown) => void
}

export interface ElectronMenu extends EventEmitter {
  readonly items: ElectronMenuItem[]
  append: (item: ElectronMenuItem) => void
  insert: (position: number, item: ElectronMenuItem) => void
  /** The item of that id, in this menu or a submenu of it, else `null`. */
  getMenuItemById: (id: string) => ElectronMenuItem | null
}

export interface MenuClasses {
  readonly Menu: (new () => ElectronMenu) & {
    buildFromTemplate: (template: ReadonlyArray<MenuItemOptions | ElectronMenuItem>) => ElectronMenu
    /** Keeps `menu` as the application menu; `null` clears it. */
    setApplicationMenu: (menu: ElectronMenu | null) => void
    /** The menu that was set, and `null` before one is. */
    getApplicationMenu: () => ElectronMenu | null
  }
  readonly MenuItem: new (options: MenuItemOptions) => ElectronMenuItem
}

/** `Menu` and `MenuItem` of one runtime: the application menu is that runtime's own. */
export function createMenus (): MenuClasses {
  let applicationMenu: ElectronMenu | null = null
  let commands = 0

  class MenuItem implements ElectronMenuItem {
    label: string
    sublabel: string
    toolTip: string
    enabled: boolean
    visible: boolean
    checked: boolean
    readonly type: MenuItemType
    readonly role: string | undefined
    readonly id: string | undefined
    readonly accelerator: string | undefined
    readonly icon: unknown
    readonly submenu: ElectronMenu | undefined
    menu: ElectronMenu | undefined
    readonly commandId = ++commands
    click: ElectronMenuItem['click']

    constructor (options: MenuItemOptions) {
      const given = options ?? {}
      if (given.label === undefined && given.role === undefined && given.type === undefined) {
        throw new TypeError('Invalid template for MenuItem: must have at least one of label, role or type')
      }
      const { submenu, click } = given
      this.submenu = submenu instanceof Menu ? submenu : Array.isArray(submenu) ? Menu.buildFromTemplate(submenu) : undefined
      this.type = given.type ?? (this.submenu === undefined ? 'normal' : 'submenu')
      this.label = given.label ?? ''
      this.sublabel = given.sublabel ?? ''
      this.toolTip = given.toolTip ?? ''
      this.role = given.role
      this.id = given.id
      this.accelerator = given.accelerator
      this.icon = given.icon
      this.enabled = given.enabled ?? true
      this.visible = given.visible ?? true
      this.checked = given.checked ?? false
      this.click = (event, window) => { if (typeof click === 'function') click(this, window, event) }
    }
  }

  class Menu extends EventEmitter implements ElectronMenu {
    readonly items: ElectronMenuItem[] = []

    static buildFromTemplate (template: ReadonlyArray<MenuItemOptions | ElectronMenuItem>): Menu {
      if (!Array.isArray(template)) throw new TypeError('Invalid template for Menu: Menu template must be an array')
      const menu = new Menu()
      for (const entry of template) menu.append(entry instanceof MenuItem ? entry : new MenuItem(entry as MenuItemOptions))
      return menu
    }

    static setApplicationMenu (menu: ElectronMenu | null): void { applicationMenu = menu ?? null }
    static getApplicationMenu (): ElectronMenu | null { return applicationMenu }

    append (item: ElectronMenuItem): void { this.insert(this.items.length, item) }

    insert (position: number, item: ElectronMenuItem): void {
      if (!(item instanceof MenuItem)) throw new TypeError('Invalid item')
      this.items.splice(position, 0, item)
      item.menu = this
    }

    getMenuItemById (id: string): ElectronMenuItem | null {
      for (const item of this.items) {
        const found = item.id === id ? item : item.submenu?.getMenuItemById(id)
        if (found !== undefined && found !== null) return found
      }
      return null
    }
  }

  return { Menu, MenuItem }
}
