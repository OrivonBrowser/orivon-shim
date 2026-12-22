// `Menu` and `MenuItem`: a menu is built and keeps its structure for the app to read back, a role gives its item what
// Electron on Linux gives it (the `menus` and `menu-bar` recorded facts), and a click does what Electron's does.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkRadioGroups, createMenus, type ElectronMenu, type MenuShow } from '../menu.js'

const { facts } = JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8'))

/** A menu read as the facts record one. */
const tree = (menu: ElectronMenu): object[] => menu.items.map((item) => ({
  label: item.label, type: item.type, role: item.role ?? null, accelerator: item.accelerator ?? null,
  submenu: item.submenu === undefined ? null : tree(item.submenu)
}))
interface Recorded { label: string, type: string, role: string | null, accelerator: string | null, submenu: Recorded[] | null }
const recorded = (items: Recorded[]): object[] => items.map(({ label, type, role, accelerator, submenu }) => ({ label, type, role, accelerator, submenu: submenu === null ? null : recorded(submenu) }))

const shower = (ran: unknown[]): MenuShow => ({
  appName: () => 'Electron', changed: () => {}, popup: () => {}, closePopup: () => {}, focusedWindow: () => 'window',
  runRole: (role) => { ran.push(role) }
})

describe('Menu', () => {
  it('buildFromTemplate keeps the structure: items, their submenus, and what each was given', () => {
    const { Menu, MenuItem } = createMenus()
    const clicked: string[] = []
    const menu = Menu.buildFromTemplate([
      { label: 'File', submenu: [{ label: 'Open', accelerator: 'CmdOrCtrl+O', click: () => { clicked.push('open') } }, { type: 'separator' }, { role: 'quit' }] },
      { label: 'View', submenu: [{ label: 'Full Screen', type: 'checkbox', checked: true, enabled: false, id: 'full' }] },
      new MenuItem({ label: 'Help', visible: false })
    ])
    expect(menu).toBeInstanceOf(Menu)
    expect(menu.items.map((item) => [item.label, item.type])).toEqual([['File', 'submenu'], ['View', 'submenu'], ['Help', 'normal']])
    const [file, view, help] = menu.items
    expect(file?.submenu).toBeInstanceOf(Menu)
    expect(file?.submenu?.items.map((item) => [item.label, item.type, item.role])).toEqual([['Open', 'normal', undefined], ['', 'separator', undefined], ['Quit', 'normal', 'quit']])
    expect([file?.submenu?.items[0]?.accelerator, file?.submenu?.items[0]?.enabled, file?.submenu?.items[0]?.visible, file?.submenu?.items[0]?.checked]).toEqual(['CmdOrCtrl+O', true, true, false])
    expect([view?.submenu?.items[0]?.checked, view?.submenu?.items[0]?.enabled, help?.visible, help?.menu]).toEqual([true, false, false, menu])
    file?.submenu?.items[0]?.click?.()
    expect(clicked).toEqual(['open'])
  })

  it('an app finds an item by its label and sets enabled and checked on it', () => {
    const { Menu } = createMenus()
    const menu = Menu.buildFromTemplate([{ label: 'Playback', submenu: [{ label: 'Play/Pause', enabled: false }, { label: 'Float on Top', type: 'checkbox' }] }])
    Menu.setApplicationMenu(menu)
    const find = (label: string) => Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? []).find((item) => item.label === label)
    const play = find('Play/Pause')
    const float = find('Float on Top')
    if (play === undefined || float === undefined) throw new Error('the items were not kept')
    play.enabled = true
    float.checked = true
    expect([find('Play/Pause')?.enabled, find('Float on Top')?.checked]).toEqual([true, true])
  })

  it('the application menu is the default one until one is set, is the menu that was set, and null once cleared', () => {
    const { Menu, shownMenu } = createMenus(shower([]))
    expect(tree(Menu.getApplicationMenu() as ElectronMenu)).toEqual(recorded(facts.menus.defaultMenu))
    // The default menu is never drawn: only one the app set is.
    expect(shownMenu()).toBeNull()
    const menu = new Menu()
    Menu.setApplicationMenu(menu)
    expect(Menu.getApplicationMenu()).toBe(menu)
    Menu.setApplicationMenu(null)
    expect(Menu.getApplicationMenu()).toBeNull()
    expect(createMenus().Menu.getApplicationMenu()).not.toBeNull()
  })

  it('append, insert and getMenuItemById work on a menu made by hand', () => {
    const { Menu, MenuItem } = createMenus()
    const menu = new Menu()
    menu.append(new MenuItem({ label: 'Last', id: 'last' }))
    menu.insert(0, new MenuItem({ label: 'First' }))
    const nested = new MenuItem({ label: 'More', submenu: [{ label: 'Deep', id: 'deep' }] })
    menu.append(nested)
    expect(menu.items.map((item) => item.label)).toEqual(['First', 'Last', 'More'])
    expect([menu.getMenuItemById('last')?.label, menu.getMenuItemById('deep')?.label, menu.getMenuItemById('none')]).toEqual(['Last', 'Deep', null])
  })

  it('refuses what Electron refuses: a template that is no list, an item with no label, role or type, a second parent', () => {
    const { Menu, MenuItem } = createMenus()
    expect(() => Menu.buildFromTemplate({} as never)).toThrow(/Invalid template for Menu/)
    expect(() => new MenuItem({})).toThrow(/label, role or type/)
    expect(() => new Menu().append({} as never)).toThrow(/Invalid item/)
  })

  it('gives each role the label, type, accelerator and submenu Electron on Linux gives it', () => {
    const { Menu } = createMenus(shower([]))
    // `hide` alone is labelled with the app's name, on the macOS menu it belongs to.
    for (const [role, item] of Object.entries(facts.menus.byRole as Record<string, Recorded>)) {
      if (role === 'hide' || role === 'appMenu') continue
      expect(tree(Menu.buildFromTemplate([{ role }]))[0], role).toEqual(recorded([item])[0])
    }
    expect(Menu.buildFromTemplate([{ role: 'appMenu' }]).items[0]?.label).toBe('Electron')
  })

  it('a click toggles a checkbox before the template\'s click hears of it, and gives it the focused window', () => {
    const { Menu } = createMenus(shower([]))
    const heard: unknown[] = []
    const menu = Menu.buildFromTemplate([{ label: 'box', type: 'checkbox', click: (item, window, event) => { heard.push(item.checked, window, typeof event) } }])
    menu.items[0]?.click()
    expect(heard).toEqual([true, 'window', 'object'])
  })

  it('a role with an action runs it in place of the click, as Electron does', () => {
    const ran: unknown[] = []
    const { Menu } = createMenus(shower(ran))
    const clicked: string[] = []
    const menu = Menu.buildFromTemplate(['about', 'selectAll', 'help'].map((role) => ({ role, click: () => { clicked.push(role) } })))
    for (const item of menu.items) item.click()
    expect(clicked).toEqual(facts['menu-bar'].roleClicks)
    expect(ran).toEqual(['about', 'selectall'])
  })

  it('a radio item turns off the others beside it and cannot be turned off itself', () => {
    const { Menu } = createMenus()
    const radio = (label: string, checked = false) => ({ label, type: 'radio' as const, checked })
    const menu = Menu.buildFromTemplate([radio('a'), radio('b'), { type: 'separator' }, radio('c'), radio('d', true)])
    const checked = (): boolean[] => menu.items.map((item) => item.checked)
    expect(checked()).toEqual(facts.menus.radios.checkedAtFirst)
    const second = menu.items[1] as { checked: boolean, click: () => void }
    second.checked = true
    expect(checked()).toEqual(facts.menus.radios.afterSet)
    second.click()
    second.click()
    second.checked = false
    expect([second.checked, facts['menu-bar'].radioSetFalse]).toEqual([true, true])
  })

  it('a menu about to be shown turns on the first radio of a group with none', () => {
    const { Menu } = createMenus()
    const menu = Menu.buildFromTemplate([{ label: 'a', type: 'radio' }, { label: 'b', type: 'radio' }, { type: 'separator' }, { label: 'c', type: 'radio' }])
    checkRadioGroups(menu)
    expect(menu.items.map((item) => item.checked)).toEqual([true, false, false, true])
  })

  it('is an emitter', () => {
    const { Menu } = createMenus()
    const menu = new Menu()
    expect(menu.on('menu-will-show', () => {})).toBe(menu)
    expect(menu.listenerCount('menu-will-show')).toBe(1)
  })
})
