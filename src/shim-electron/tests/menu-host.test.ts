// What shows an app's menus, over the real parts in a page with no boot: the bar over the page, `popup`, the
// accelerators, and the menu members of a window.

import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { nextTask, realPage } from './support/real-page.js'

const facts = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as {
  facts: { 'menu-keys': { visible: Record<string, boolean[]> } }
}).facts['menu-keys']

function page (): {
  window: Window
  electron: any
  host: () => ShadowRoot | undefined
  settle: () => Promise<void>
  /** Runs the menu's timers due within `ms`. */
  pass: (ms: number) => void
} {
  const window = new Window({ url: 'http://site.test/' })
  let shadow: ShadowRoot | undefined
  const attach = window.HTMLElement.prototype.attachShadow
  // The layer's shadow root is closed: kept as it is made, to read what is drawn.
  window.HTMLElement.prototype.attachShadow = function (this: InstanceType<typeof window.HTMLElement>, init: { mode: 'open' | 'closed' }) {
    const made = attach.call(this, init)
    shadow = made as unknown as ShadowRoot
    return made
  }
  let now = 0
  let ids = 0
  const timers = new Map<number, { at: number, run: () => void }>()
  const given: Record<string, unknown> = {}
  for (const name of ['document', 'CSSStyleSheet', 'MutationObserver', 'ResizeObserver', 'navigator', 'location'] as const) given[name] = window[name]
  given.addEventListener = window.addEventListener.bind(window)
  given.removeEventListener = window.removeEventListener.bind(window)
  given.setTimeout = (run: () => void, ms = 0) => { timers.set(++ids, { at: now + ms, run }); return ids }
  given.clearTimeout = (id: number) => { timers.delete(id) }
  const { electron } = realPage(given as unknown as Partial<RealmGlobal>)
  const pass = (ms: number): void => {
    now += ms
    for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.run()
  }
  return { window, electron, host: () => shadow, pass, settle: async () => { await nextTask(); await nextTask() } }
}

const titles = (host: ShadowRoot | undefined): string[] => Array.from(host?.querySelectorAll('.bar[data-shown] .title') ?? []).map((title) => title.textContent)
const rows = (host: ShadowRoot | undefined): string[] => Array.from(host?.querySelectorAll('.menu .name') ?? []).map((name) => name.textContent)
/** A press of the person's own, which a script's event is not. */
function key (window: Window, name: string, more: Record<string, unknown> = {}, type = 'keydown', target: unknown = window.document.body): boolean {
  const event = new window.KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...more })
  Object.defineProperty(event, 'isTrusted', { value: true })
  ;(target as typeof window.document.body).dispatchEvent(event)
  return event.defaultPrevented
}

const mouse = (window: Window, target: unknown, type: string, more: Record<string, unknown> = {}): void => {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...more })
  Object.defineProperty(event, 'isTrusted', { value: true })
  ;(target as EventTarget | null | undefined)?.dispatchEvent(event as unknown as Event)
}

const tap = (window: Window, name: 'Alt'): void => {
  key(window, name, { altKey: true })
  key(window, name, {}, 'keyup')
}

function template (heard: string[]): unknown[] {
  return [
    { label: '&File', submenu: [{ label: 'Open', accelerator: 'CmdOrCtrl+O', click: () => { heard.push('open') } }, { type: 'separator' }, { label: 'Recent', submenu: [{ label: 'one', click: () => { heard.push('one') } }] }] },
    { label: 'View', submenu: [{ label: 'Wrap', type: 'checkbox', accelerator: 'Alt+Z' }, { label: 'Off', enabled: false, accelerator: 'Ctrl+D', click: () => { heard.push('off') } }] },
    { label: 'Hidden', visible: false }
  ]
}

describe('the menu bar', () => {
  it('is drawn for no app that sets no menu, and takes no key', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    electron.Menu.buildFromTemplate([{ label: 'unused' }])
    await settle()
    expect([host(), key(window, 'r', { ctrlKey: true }), key(window, 'F10')]).toEqual([undefined, false, false])
  })

  it('shows itself over the page as the menu is first set, leaving the page as it was, and leaves after a moment', async () => {
    const { window, electron, host, pass, settle } = page()
    window.document.head.innerHTML = '<style>.a { height: 100vh }</style>'
    const main = new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    expect(titles(host())).toEqual(['File', 'View'])
    expect([window.document.adoptedStyleSheets.length, window.document.documentElement.getAttribute('style'), window.document.querySelector('style')?.textContent])
      .toEqual([0, null, '.a { height: 100vh }'])
    pass(2999)
    expect(titles(host())).toEqual(['File', 'View'])
    pass(1)
    expect([titles(host()), main.isMenuBarVisible(), main.isMenuBarAutoHide()]).toEqual([[], true, false])
    // Once for each load.
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    expect(titles(host())).toEqual([])
  })

  it('stays while the pointer is on it and goes as the pointer leaves', async () => {
    const { window, electron, host, pass, settle } = page()
    new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    mouse(window, host()?.querySelector('.bar'), 'pointerenter')
    pass(5000)
    expect(titles(host())).toEqual(['File', 'View'])
    mouse(window, host()?.querySelector('.bar'), 'pointerleave')
    expect(titles(host())).toEqual([])
  })

  it('comes when the pointer rests at the top edge of the page', async () => {
    const { window, electron, host, pass, settle } = page()
    new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    pass(3000)
    mouse(window, window.document.body, 'mousemove', { clientY: 1 })
    pass(200)
    mouse(window, window.document.body, 'mousemove', { clientY: 40 })
    pass(500)
    expect(titles(host())).toEqual([])
    mouse(window, window.document.body, 'mousemove', { clientY: 0 })
    pass(300)
    expect(titles(host())).toEqual(['File', 'View'])
    mouse(window, window.document.body, 'mousemove', { clientY: 200 })
    expect(titles(host())).toEqual([])
  })

  it('comes with Alt alone or F10, taking the focus to a title, and Escape gives the focus back', async () => {
    const { window, electron, host, pass, settle } = page()
    new electron.BrowserWindow()
    window.document.body.innerHTML = '<input>'
    const input = window.document.querySelector('input') as unknown as HTMLInputElement
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    pass(3000)
    input.focus()
    tap(window, 'Alt')
    expect([titles(host()), host()?.activeElement?.textContent]).toEqual([['File', 'View'], 'File'])
    key(window, 'ArrowRight')
    expect(host()?.activeElement?.textContent).toBe('View')
    key(window, 'Escape')
    expect([titles(host()), window.document.activeElement === (input as unknown)]).toEqual([[], true])
    key(window, 'F10')
    expect([titles(host()), rows(host()), host()?.activeElement?.textContent]).toEqual([['File', 'View'], [], 'File'])
    mouse(window, window.document.body, 'pointerdown')
    expect(titles(host())).toEqual([])
    // Alt with something else pressed, or taken by the page, asks for nothing.
    key(window, 'Alt', { altKey: true })
    mouse(window, window.document.body, 'pointerdown')
    key(window, 'Alt', {}, 'keyup')
    window.document.body.addEventListener('keydown', ((event: { preventDefault: () => void }) => { event.preventDefault() }) as never)
    tap(window, 'Alt')
    expect(titles(host())).toEqual([])
  })

  it('is left to Alt and F10 by autoHideMenuBar, and Alt again takes it away', async () => {
    const { window, electron, host, pass, settle } = page()
    const main = new electron.BrowserWindow({ autoHideMenuBar: true })
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    mouse(window, window.document.body, 'mousemove', { clientY: 0 })
    pass(500)
    expect([titles(host()), main.isMenuBarVisible(), main.isMenuBarAutoHide()]).toEqual([[], false, true])
    tap(window, 'Alt')
    expect([titles(host()), main.isMenuBarVisible()]).toEqual([['File', 'View'], false])
    tap(window, 'Alt')
    expect(titles(host())).toEqual([])
  })

  it('is not there for setMenuBarVisibility(false), a frameless window or removeMenu', async () => {
    const { window, electron, host, settle } = page()
    const main = new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template(heard)))
    main.setMenuBarVisibility(false)
    await settle()
    tap(window, 'Alt')
    key(window, 'F10')
    expect([titles(host()), main.isMenuBarVisible(), main.menuBarVisible]).toEqual([[], false, false])
    // Its accelerators work all the same.
    key(window, 'o', { ctrlKey: true })
    expect(heard).toEqual(['open'])
    main.menuBarVisible = true
    tap(window, 'Alt')
    expect([titles(host()), main.isMenuBarVisible()]).toEqual([['File', 'View'], true])
    main.removeMenu()
    await settle()
    key(window, 'o', { ctrlKey: true })
    expect([titles(host()), heard, main.isMenuBarVisible()]).toEqual([[], ['open'], false])

    const other = page()
    const frameless = new other.electron.BrowserWindow({ frame: false })
    other.electron.Menu.setApplicationMenu(other.electron.Menu.buildFromTemplate(template([])))
    await other.settle()
    tap(other.window, 'Alt')
    expect([titles(other.host()), frameless.isMenuBarVisible()]).toEqual([[], false])
  })

  it('answers isMenuBarVisible as Electron does for what was asked of it', async () => {
    const { electron, settle } = page()
    const main = new electron.BrowserWindow({ autoHideMenuBar: true })
    const look = (): boolean[] => [main.isMenuBarVisible(), main.isMenuBarAutoHide()]
    const answered: Record<string, boolean[]> = { autoHideAtCreation: look() }
    main.setMenuBarVisibility(true)
    answered.autoHideThenShown = look()
    main.setMenuBarVisibility(false)
    answered.autoHideThenHidden = look()
    main.setAutoHideMenuBar(false)
    answered.hiddenThenAutoHideOff = look()
    main.setMenu(null)
    await settle()
    expect(answered).toEqual(Object.fromEntries(Object.keys(answered).map((name) => [name, facts.visible[name]])))
  })

  it('leaves in full screen, where Alt and F10 still ask for it', async () => {
    const { window, electron, host, settle } = page()
    const main = new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    let full: unknown = window.document.body
    const { document: shown } = window
    // orivon:locked-global -- a test DOM's document
    Object.defineProperty(shown, 'fullscreenElement', { get: () => full })
    window.document.dispatchEvent(new window.Event('fullscreenchange'))
    expect([titles(host()), main.isMenuBarVisible()]).toEqual([[], false])
    tap(window, 'Alt')
    expect(titles(host())).toEqual(['File', 'View'])
    full = null
    window.document.dispatchEvent(new window.Event('fullscreenchange'))
    expect(main.isMenuBarVisible()).toBe(true)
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
    // F10 asks for the bar and opens nothing.
    key(window, 'F10')
    key(window, 'ArrowRight')
    expect(rows(host())).toEqual([])
    key(window, 'ArrowDown')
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

  it('presses nothing for a script\'s key event', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template(heard)))
    await settle()
    const scripted = (name: string, more: Record<string, unknown>): void => {
      window.document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }))
    }
    scripted('o', { ctrlKey: true })
    scripted('f', { altKey: true })
    expect([heard, rows(host())]).toEqual([[], []])
  })

  it('gives the page the key first: one it takes opens no menu and runs no item, whenever it listened', async () => {
    const { window, electron, host, pass, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template(heard)))
    await settle()
    const seen: string[] = []
    let prevent = true
    window.addEventListener('keydown', ((event: { key: string, preventDefault: () => void, stopPropagation: () => void }) => {
      seen.push(event.key)
      if (prevent) event.preventDefault()
    }) as never)
    key(window, 'f', { altKey: true })
    key(window, 'o', { ctrlKey: true })
    expect([seen, rows(host()), heard]).toEqual([['f', 'o'], [], []])
    prevent = false
    key(window, 'f', { altKey: true })
    expect([seen.length, rows(host())]).toEqual([3, ['Open', 'Recent']])
    key(window, 'Escape')
    // A page that only stops the key leaves it to the menu, as in Electron.
    window.document.body.addEventListener('keydown', ((event: { stopPropagation: () => void }) => { event.stopPropagation() }) as never)
    key(window, 'o', { ctrlKey: true })
    pass(0)
    expect(heard).toEqual(['open'])
  })

  it('leaves a text field its editing keys, runs a plain character and lets it be typed', async () => {
    const { window, electron, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    const run = (name: string) => () => { heard.push(name) }
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([{ label: 'Edit', submenu: [
      { label: 'Trash', accelerator: 'Delete', click: run('trash') }, { label: 'A', accelerator: 'A', click: run('a') }
    ] }]))
    await settle()
    window.document.body.innerHTML = '<input><p>text</p>'
    const input = window.document.querySelector('input')
    expect([key(window, 'Delete', {}, 'keydown', input), heard.splice(0)]).toEqual([false, []])
    expect([key(window, 'a', {}, 'keydown', input), heard.splice(0)]).toEqual([false, ['a']])
    expect([key(window, 'Delete', {}, 'keydown', window.document.querySelector('p')), heard]).toEqual([true, ['trash']])
  })

  it('runs a role\'s own accelerator of the app\'s choosing, and leaves the browser\'s key to it', async () => {
    const { window, electron, settle } = page()
    const main = new electron.BrowserWindow()
    const heard: string[] = []
    main.webContents.copy = () => { heard.push('copy') }
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([{ label: 'Edit', submenu: [{ role: 'copy', accelerator: 'F2' }, { role: 'paste' }] }]))
    await settle()
    expect([key(window, 'F2'), key(window, 'v', { ctrlKey: true }), heard]).toEqual([true, false, ['copy']])
  })

  it('runs the last of two items with one accelerator, and one in a disabled submenu', async () => {
    const { window, electron, settle } = page()
    new electron.BrowserWindow()
    const heard: string[] = []
    const item = (label: string, accelerator: string) => ({ label, accelerator, click: () => { heard.push(label) } })
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([
      { label: 'Off', enabled: false, submenu: [item('in disabled', 'Ctrl+J')] },
      { label: 'Two', submenu: [item('first', 'Ctrl+K'), item('second', 'Ctrl+K')] }
    ]))
    await settle()
    key(window, 'j', { ctrlKey: true })
    key(window, 'k', { ctrlKey: true })
    expect(heard).toEqual(['in disabled', 'second'])
  })

  it('takes no key while a message box is open, which Alt and a button\'s letter answers', async () => {
    const { window, electron, host, settle } = page()
    const main = new electron.BrowserWindow()
    const heard: string[] = []
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([{ label: '&Selection', submenu: [{ label: 'Delete', accelerator: 'Ctrl+K', click: () => { heard.push('delete') } }] }]))
    await settle()
    const answer = electron.dialog.showMessageBox(main, { message: 'Save?', buttons: ['&Save', '&Discard'], normalizeAccessKeys: true })
    await settle()
    const button = host()?.querySelector('button')
    expect(titles(host())).toEqual([])
    key(window, 'k', { ctrlKey: true })
    tap(window, 'Alt')
    key(window, 's', { altKey: true }, 'keydown', button)
    expect([rows(host()), titles(host()), heard]).toEqual([[], [], []])
    await expect(answer).resolves.toMatchObject({ response: 0 })
  })

  it('names what is chosen from the keys by the focus, and what a title and a row open', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    window.document.body.innerHTML = '<input>'
    const input = window.document.querySelector('input') as unknown as HTMLInputElement
    const heard: unknown[] = []
    const menu = electron.Menu.buildFromTemplate([{ label: '&File', submenu: [
      { label: 'Wrap', type: 'checkbox', checked: true, click: () => { heard.push(window.document.activeElement === (input as unknown)) } },
      { label: 'Recent', submenu: [{ label: 'one' }] }
    ] }])
    electron.Menu.setApplicationMenu(menu)
    await settle()
    input.focus()
    const title = host()?.querySelector('.title') as HTMLElement
    expect([title.getAttribute('aria-haspopup'), title.getAttribute('aria-expanded')]).toEqual(['menu', 'false'])
    key(window, 'f', { altKey: true })
    const focused = (): Element | null | undefined => host()?.activeElement
    expect([title.getAttribute('aria-expanded'), focused()?.getAttribute('role'), focused()?.querySelector('.mark')?.getAttribute('aria-hidden')])
      .toEqual(['true', 'menuitemcheckbox', 'true'])
    key(window, 'ArrowDown')
    expect([focused()?.getAttribute('aria-haspopup'), focused()?.getAttribute('aria-expanded'), focused()?.querySelector('.hint')?.getAttribute('aria-hidden')])
      .toEqual(['menu', 'false', 'true'])
    key(window, 'ArrowRight')
    expect([focused()?.textContent, host()?.querySelectorAll('.item')[1]?.getAttribute('aria-expanded')]).toEqual(['one', 'true'])
    key(window, 'ArrowLeft')
    key(window, 'ArrowUp')
    key(window, 'Enter')
    // The focus is back in the field as the item runs.
    expect(heard).toEqual([true])
  })

  it('draws itself at the page\'s natural size whatever the zoom is', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    window.document.documentElement.style.setProperty('zoom', '1.5')
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    const layer = (): number => Number((host()?.querySelector('.layer:last-child') as HTMLElement).style.getPropertyValue('zoom'))
    expect(layer()).toBeCloseTo(1 / 1.5)
    electron.Menu.buildFromTemplate([{ label: 'x' }]).popup({ x: 300, y: 200 })
    expect([layer(), (host()?.querySelector('.menu') as HTMLElement).style.top]).toEqual([1 / 1.5, '200px'])
  })

  it('popup draws the menu where it is asked while the bar shows, and its callback is called when it closes', async () => {
    const { window, electron, host, settle } = page()
    new electron.BrowserWindow()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template([])))
    await settle()
    const heard: string[] = []
    const menu = electron.Menu.buildFromTemplate([{ label: 'Copy link', click: () => { heard.push('click') } }])
    menu.on('menu-will-show', () => { heard.push('show') })
    menu.on('menu-will-close', () => { heard.push('close') })
    menu.popup({ x: 10, y: 10, callback: () => { heard.push('callback') } })
    expect([rows(host()), (host()?.querySelector('.menu') as HTMLElement).style.top]).toEqual([['Copy link'], '10px'])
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
