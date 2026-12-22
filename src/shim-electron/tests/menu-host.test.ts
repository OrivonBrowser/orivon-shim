// What shows an app's menus, over the real parts in a page with no boot: the bar and the room it takes, `popup`, the
// accelerators, and the menu members of a window.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { nextTask, realPage } from './support/real-page.js'

function page (): { window: Window, electron: any, host: () => ShadowRoot | undefined, settle: () => Promise<void> } {
  const window = new Window({ url: 'http://site.test/' })
  let shadow: ShadowRoot | undefined
  const attach = window.HTMLElement.prototype.attachShadow
  // The layer's shadow root is closed: kept as it is made, to read what is drawn.
  window.HTMLElement.prototype.attachShadow = function (this: InstanceType<typeof window.HTMLElement>, init: { mode: 'open' | 'closed' }) {
    const made = attach.call(this, init)
    shadow = made as unknown as ShadowRoot
    return made
  }
  const given: Record<string, unknown> = {}
  for (const name of ['document', 'CSSStyleSheet', 'MutationObserver', 'ResizeObserver', 'navigator', 'location'] as const) given[name] = window[name]
  given.addEventListener = window.addEventListener.bind(window)
  given.removeEventListener = window.removeEventListener.bind(window)
  given.setTimeout = window.setTimeout.bind(window)
  given.clearTimeout = window.clearTimeout.bind(window)
  const { electron } = realPage(given as unknown as Partial<RealmGlobal>)
  return { window, electron, host: () => shadow, settle: async () => { await nextTask(); await nextTask() } }
}

const titles = (host: ShadowRoot | undefined): string[] => Array.from(host?.querySelectorAll('.bar .title') ?? []).map((title) => title.textContent)
const rows = (host: ShadowRoot | undefined): string[] => Array.from(host?.querySelectorAll('.menu .name') ?? []).map((name) => name.textContent)
const room = (window: Window): string => (window.document.adoptedStyleSheets as unknown as CSSStyleSheet[])
  .flatMap((sheet) => Array.from(sheet.cssRules).map((rule) => rule.cssText)).join(' ')

function key (window: Window, name: string, more: Record<string, unknown> = {}, type = 'keydown'): boolean {
  const event = new window.KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...more })
  window.document.body.dispatchEvent(event)
  return event.defaultPrevented
}

const mouse = (window: Window, target: Element | null | undefined, type: string): void => {
  target?.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }) as unknown as Event)
}

function template (heard: string[]): unknown[] {
  return [
    { label: '&File', submenu: [{ label: 'Open', accelerator: 'CmdOrCtrl+O', click: () => { heard.push('open') } }, { type: 'separator' }, { label: 'Recent', submenu: [{ label: 'one', click: () => { heard.push('one') } }] }] },
    { label: 'View', submenu: [{ label: 'Wrap', type: 'checkbox', accelerator: 'Alt+Z' }, { label: 'Off', enabled: false, accelerator: 'Ctrl+D', click: () => { heard.push('off') } }] },
    { label: 'Hidden', visible: false }
  ]
}

describe('the menu bar', () => {
  it('is drawn for no app that sets no menu, and takes no room and no key', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    electron.Menu.buildFromTemplate([{ label: 'unused' }])
    await settle()
    expect([host(), room(window), key(window, 'r', { ctrlKey: true })]).toEqual([undefined, '', false])
  })

  it('shows the visible top items of the application menu and takes its height off the page, until it is cleared', async () => {
    const { window, electron, host, settle } = page()
    const main = new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    expect(titles(host())).toEqual(['File', 'View'])
    expect(room(window)).toContain('--orivon-menubar-height: 28px')
    expect([main.isMenuBarVisible(), main.isMenuBarAutoHide()]).toEqual([true, false])
    electron.Menu.setApplicationMenu(null)
    await settle()
    expect([titles(host()), room(window), main.isMenuBarVisible()]).toEqual([[], '', false])
  })

  it('setMenuBarVisibility hides it and brings it back; a frameless window and removeMenu have none', async () => {
    const { electron, host, settle } = page()
    const main = new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    main.setMenuBarVisibility(false)
    await settle()
    expect([titles(host()), main.isMenuBarVisible(), main.menuBarVisible]).toEqual([[], false, false])
    main.menuBarVisible = true
    await settle()
    expect(titles(host())).toEqual(['File', 'View'])
    main.removeMenu()
    await settle()
    expect(titles(host())).toEqual([])

    const other = page()
    const frameless = new other.electron.BrowserWindow({ frame: false })
    other.electron.Menu.setApplicationMenu(other.electron.Menu.buildFromTemplate(template([])))
    await other.settle()
    expect([titles(other.host()), frameless.isMenuBarVisible()]).toEqual([[], false])
  })

  it('autoHideMenuBar shows it over the page on Alt, without taking room, and Alt again takes it away', async () => {
    const { window, electron, host, settle } = page()
    const main = new electron.BrowserWindow({ autoHideMenuBar: true })
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    expect([titles(host()), main.isMenuBarVisible(), main.isMenuBarAutoHide()]).toEqual([[], false, true])
    key(window, 'Alt', { altKey: true })
    key(window, 'Alt', {}, 'keyup')
    expect([titles(host()), room(window), main.isMenuBarVisible()]).toEqual([['File', 'View'], '', true])
    key(window, 'Alt', { altKey: true })
    key(window, 'Alt', {}, 'keyup')
    await settle()
    expect(titles(host())).toEqual([])
  })

  it('opens a menu on a press and a submenu on a move, runs the item picked and closes, firing the menu\'s events', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    const menu = electron.Menu.buildFromTemplate(template(heard))
    menu.items[0].submenu.on('menu-will-show', () => { heard.push('show') })
    menu.items[0].submenu.on('menu-will-close', () => { heard.push('close') })
    electron.Menu.setApplicationMenu(menu)
    await settle()
    mouse(window, host()?.querySelector('.title'), 'mousedown')
    expect(rows(host())).toEqual(['Open', 'Recent'])
    mouse(window, host()?.querySelectorAll('.item')[1], 'mouseenter')
    expect(rows(host())).toEqual(['Open', 'Recent', 'one'])
    mouse(window, host()?.querySelectorAll('.item')[2], 'click')
    expect([rows(host()), heard]).toEqual([[], ['show', 'one', 'close']])
  })

  it('is walked with the keys, and Alt with a title\'s letter opens it', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template(heard)))
    await settle()
    expect(key(window, 'f', { altKey: true })).toBe(true)
    expect(rows(host())).toEqual(['Open', 'Recent'])
    // Opened from the keys, the first item is chosen.
    key(window, 'ArrowDown')
    key(window, 'ArrowRight')
    expect(rows(host())).toEqual(['Open', 'Recent', 'one'])
    key(window, 'Enter')
    expect([heard, rows(host())]).toEqual([['one'], []])
    key(window, 'F10')
    key(window, 'ArrowRight')
    expect(rows(host())).toEqual(['Wrap', 'Off'])
    key(window, 'Escape')
    expect(rows(host())).toEqual([])
  })

  it('picks nothing with a key held since it opened the menu', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template(heard)))
    await settle()
    key(window, 'f', { altKey: true })
    key(window, 'f', { altKey: true, repeat: true })
    expect([key(window, 'Enter', { repeat: true }), heard, rows(host())]).toEqual([true, [], ['Open', 'Recent']])
    key(window, 'Enter')
    expect(heard).toEqual(['open'])
  })

  it('runs an accelerator the page did not take, and not one of a disabled item', async () => {
    const { window, electron, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    const menu = electron.Menu.buildFromTemplate(template(heard))
    electron.Menu.setApplicationMenu(menu)
    await settle()
    expect([key(window, 'o', { ctrlKey: true, code: 'KeyO' }), key(window, 'd', { ctrlKey: true }), key(window, 'z', { altKey: true })]).toEqual([true, false, true])
    expect([heard, menu.items[1].submenu.items[0].checked]).toEqual([['open'], true])
    const taken = (event: { preventDefault: () => void }): void => { event.preventDefault() }
    window.document.body.addEventListener('keydown', taken as never)
    key(window, 'o', { ctrlKey: true })
    expect(heard).toEqual(['open'])
    window.document.body.removeEventListener('keydown', taken as never)
    electron.BrowserWindow.getAllWindows()[0].webContents.setIgnoreMenuShortcuts(true)
    key(window, 'o', { ctrlKey: true })
    expect(heard).toEqual(['open'])
  })

  it('popup draws the menu, and its callback is called when it closes', async () => {
    const { window, electron, host } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    const menu = electron.Menu.buildFromTemplate([{ label: 'Copy link', click: () => { heard.push('click') } }])
    menu.on('menu-will-show', () => { heard.push('show') })
    menu.on('menu-will-close', () => { heard.push('close') })
    menu.popup({ x: 10, y: 10, callback: () => { heard.push('callback') } })
    expect(rows(host())).toEqual(['Copy link'])
    menu.closePopup()
    expect([rows(host()), heard]).toEqual([[], ['show', 'close', 'callback']])
    menu.popup({ callback: () => { heard.push('again') } })
    key(window, 'Escape')
    expect(heard.slice(3)).toEqual(['show', 'close', 'again'])
  })

  it('app.showAboutPanel draws what setAboutPanelOptions gave', () => {
    const { electron, host } = page()
    electron.app.setAboutPanelOptions({ applicationName: 'Example', applicationVersion: '2.0', copyright: 'me' })
    electron.app.showAboutPanel()
    expect(Array.from(host()?.querySelectorAll('.about p') ?? []).map((line) => line.textContent)).toEqual(['Example', '2.0', 'me'])
  })
})
