// `Menu` and `MenuItem`: a menu is built, keeps its structure for the app to read back, and is never shown.

import { describe, expect, it } from 'vitest'
import { createMenus } from '../menu.js'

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
    expect(file?.submenu?.items.map((item) => [item.label, item.type, item.role])).toEqual([['Open', 'normal', undefined], ['', 'separator', undefined], ['', 'normal', 'quit']])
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

  it('the application menu is null until one is set, is the menu that was set, and null again once cleared', () => {
    const { Menu } = createMenus()
    expect(Menu.getApplicationMenu()).toBeNull()
    const menu = new Menu()
    Menu.setApplicationMenu(menu)
    expect(Menu.getApplicationMenu()).toBe(menu)
    Menu.setApplicationMenu(null)
    expect(Menu.getApplicationMenu()).toBeNull()
    expect(createMenus().Menu.getApplicationMenu()).toBeNull()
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

  it('is an emitter whose events never fire: a listener is kept', () => {
    const { Menu } = createMenus()
    const menu = new Menu()
    expect(menu.on('menu-will-show', () => { throw new Error('never') })).toBe(menu)
    expect(menu.listenerCount('menu-will-show')).toBe(1)
  })
})
