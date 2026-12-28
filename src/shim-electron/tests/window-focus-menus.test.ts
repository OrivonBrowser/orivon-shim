// What a painted window has of its own beside the first one's: the focus, which the first loses to it, its menu bar and
// its popups, drawn where it stands, and the message boxes given it. Over the real parts, in a page with no boot.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { nextTask, realPage } from './support/real-page.js'

/** Keeps the shadow root of the page layer of `window`, which is closed. */
function layerOf (window: any): () => ShadowRoot | undefined {
  const kept: ShadowRoot[] = []
  const attach = window.HTMLElement.prototype.attachShadow
  window.HTMLElement.prototype.attachShadow = function (this: HTMLElement, init: ShadowRootInit) {
    const made = attach.call(this, init) as ShadowRoot
    kept.push(made)
    return made
  }
  return () => kept.find((root) => root.host.ownerDocument === window.document && root.querySelector('.layer') !== null)
}

function page () {
  const window = new Window({ url: 'http://site.test/', width: 1000, height: 700, settings: { enableIframePageLoading: true } })
  const layer = layerOf(window)
  const given: Record<string, unknown> = { innerWidth: 1000, innerHeight: 700, screenX: 0, screenY: 0 }
  for (const name of ['document', 'CSSStyleSheet', 'MutationObserver', 'ResizeObserver', 'navigator', 'location'] as const) given[name] = window[name]
  for (const name of ['addEventListener', 'removeEventListener', 'setTimeout', 'clearTimeout'] as const) given[name] = (window[name] as (...args: unknown[]) => unknown).bind(window)
  let focused = true
  window.document.hasFocus = () => focused
  const { electron } = realPage(given as unknown as Partial<RealmGlobal>)
  const main = new electron.BrowserWindow() as any
  const fire = (type: string, more: Record<string, unknown>, Kind: 'KeyboardEvent' | 'MouseEvent' = 'KeyboardEvent'): void => {
    const event = new window[Kind](type, { bubbles: true, cancelable: true, ...more } as never)
    Object.defineProperty(event, 'isTrusted', { value: true })
    window.document.body.dispatchEvent(event)
  }
  const bar = (): { titles: string[], left: string, top: string, width: string } | undefined => {
    const shown = layer()?.querySelector('.bar[data-shown]') as HTMLElement | null | undefined
    return shown == null ? undefined : { titles: Array.from(shown.querySelectorAll('.title')).map((title) => title.textContent ?? ''), left: shown.style.left, top: shown.style.top, width: shown.style.width }
  }
  return {
    window,
    electron: electron as any,
    main,
    layer,
    bar,
    fire,
    /** The whole tab gains or loses the focus. */
    tab: async (on: boolean) => { focused = on; window.dispatchEvent(new window.Event(on ? 'focus' : 'blur')); await new Promise((resolve) => { setTimeout(resolve, 5) }) },
    settle: async () => { await nextTask(); await nextTask() }
  }
}

const hear = (electron: any, windows: Record<string, any>, log: string[]): void => {
  for (const [name, window] of Object.entries(windows)) for (const event of ['focus', 'blur']) window.on(event, () => { log.push(`${name} ${event}`) })
  for (const event of ['focus', 'blur']) electron.app.on(`browser-window-${event}`, (_event: unknown, window: any) => { log.push(`app ${event} ${String(window.id)}`) })
}

describe('the focus of the windows', () => {
  it('leaves the first window for a painted one, and comes back, each saying so and getFocusedWindow following', async () => {
    const { electron, main, settle, tab } = page()
    const log: string[] = []
    hear(electron, { main }, log)
    const { BrowserWindow } = electron
    expect(BrowserWindow.getFocusedWindow()).toBe(main)
    const second = new BrowserWindow({ width: 300, height: 200 })
    hear({ app: { on: () => {} } }, { second }, log)
    await settle()
    expect([BrowserWindow.getFocusedWindow() === second, main.isFocused(), log.splice(0)]).toEqual([true, false, ['main blur', 'app blur 1', 'second focus', 'app focus 2']])
    main.focus()
    expect([BrowserWindow.getFocusedWindow() === main, log.splice(0)]).toEqual([true, ['second blur', 'app blur 2', 'main focus', 'app focus 1']])
    second.focus()
    log.length = 0
    // The person leaves the tab and comes back: the window in front hears it, and the first does not.
    await tab(false)
    expect([BrowserWindow.getFocusedWindow(), log.splice(0)]).toEqual([null, ['second blur', 'app blur 2']])
    await tab(true)
    expect([BrowserWindow.getFocusedWindow() === second, log.splice(0)]).toEqual([true, ['second focus', 'app focus 2']])
    second.minimize()
    expect(log.splice(0)).toEqual(['second blur', 'app blur 2', 'main focus', 'app focus 1'])
    second.restore()
    log.length = 0
    second.destroy()
    expect([BrowserWindow.getFocusedWindow() === main, log]).toEqual([true, ['main focus', 'app focus 1']])
  })
})

describe('the menus of a painted window', () => {
  const picked = (log: string[]) => (label: string) => ({ label, accelerator: 'CmdOrCtrl+O', click: (_item: unknown, window: any) => { log.push(`${label} ${String(window?.id)}`) } })

  it('has the application menu over the top of its page, opens it there, and acts on that window', async () => {
    const { window, electron, main, bar, layer, fire, settle } = page()
    const log: string[] = []
    const item = picked(log)
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([{ label: '&File', submenu: [item('Open')] }, { label: 'View', submenu: [{ label: 'Wrap' }] }]))
    await settle()
    expect(bar()).toEqual({ titles: ['File', 'View'], left: '', top: '', width: '' })
    fire('keydown', { key: 'o', ctrlKey: true })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await settle()
    expect(bar()).toEqual({ titles: ['File', 'View'], left: '300px', top: '200px', width: '400px' })
    fire('keydown', { key: 'o', ctrlKey: true })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(log).toEqual(['Open 1', 'Open 2'])

    fire('keydown', { key: 'f', altKey: true })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    const menu = layer()?.querySelector('.menu') as HTMLElement
    expect([menu.style.left, menu.style.top]).toEqual(['300px', '228px'])
    ;(menu.querySelector('.item') as HTMLElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as never)
    expect(log.slice(2)).toEqual(['Open 2'])

    // A window that moves takes its bar down, and the first window's comes back with the focus.
    fire('keydown', { key: 'F10' })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(bar()?.left).toBe('300px')
    second.setPosition(100, 100)
    expect(bar()).toBeUndefined()
    main.focus()
    fire('keydown', { key: 'F10' })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(bar()?.left).toBe('')
  })

  it('may be its own, hidden, or none, for a BaseWindow too', async () => {
    const { electron, bar, fire, settle } = page()
    const { Menu, BrowserWindow, BaseWindow } = electron
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'App', submenu: [{ label: 'x' }] }]))
    const asked = async (): Promise<string[] | undefined> => {
      await settle()
      fire('keydown', { key: 'F10' })
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      const titles = bar()?.titles
      fire('keydown', { key: 'Escape' })
      return titles
    }
    const second = new BrowserWindow({ width: 400, height: 300 })
    second.setMenu(Menu.buildFromTemplate([{ label: 'Own', submenu: [{ label: 'x' }] }]))
    expect([await asked(), second.isMenuBarVisible()]).toEqual([['Own'], true])
    second.setAutoHideMenuBar(true)
    expect([await asked(), second.isMenuBarAutoHide()]).toEqual([['Own'], true])
    second.removeMenu()
    expect([await asked(), second.isMenuBarVisible()]).toEqual([undefined, false])

    const base = new BaseWindow({ width: 300, height: 200, x: 10, y: 60 })
    await settle()
    expect([bar()?.titles, bar()?.left, bar()?.top, base.isMenuBarVisible()]).toEqual([['App'], '10px', '60px', true])
    base.setMenu(Menu.buildFromTemplate([{ label: 'Base', submenu: [{ label: 'x' }] }]))
    expect(await asked()).toEqual(['Base'])
    base.setMenuBarVisibility(false)
    expect([await asked(), base.isMenuBarVisible()]).toEqual([undefined, false])
    expect(await (new BrowserWindow({ frame: false }), asked())).toBeUndefined()
  })

  it('draws a popup where the window stands, and none for one that is not on screen', async () => {
    const { electron, layer, settle } = page()
    const menu = electron.Menu.buildFromTemplate([{ label: 'Copy' }])
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await settle()
    menu.popup({ window: second, x: 15, y: 25 })
    const drawn = layer()?.querySelector('.menu') as HTMLElement
    expect([drawn.style.left, drawn.style.top]).toEqual(['315px', '225px'])
    menu.closePopup()
    second.hide()
    const heard: string[] = []
    menu.popup({ window: second, x: 1, y: 1, callback: () => { heard.push('closed') } })
    await settle()
    expect([layer()?.querySelector('.menu') ?? null, heard]).toEqual([null, ['closed']])
  })
})

describe('a painted window with the focus', () => {
  it('takes the keyboard back from a field the first page focused by itself, once it is focused again', async () => {
    const { window, electron, settle } = page()
    const field = window.document.createElement('input')
    window.document.body.appendChild(field)
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await second.loadURL('about:blank')
    await settle()
    const frame = window.document.querySelector('iframe')
    field.focus()
    expect([window.document.activeElement === field, second.isFocused()]).toEqual([true, true])
    second.focus()
    expect(window.document.activeElement === frame).toBe(true)
  })
})

describe('a message box given a painted window', () => {
  it('lies over that window\'s page alone, and goes with the window', async () => {
    const { window, electron, main, layer, settle } = page()
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await second.loadURL('about:blank')
    await settle()
    const frame = (window.document.querySelector('iframe') as unknown as HTMLIFrameElement).contentWindow
    const inFrame = layerOf(frame)
    const answer = electron.dialog.showMessageBox(second, { message: 'Delete?', buttons: ['Delete', 'Keep'] })
    await settle()
    expect([inFrame()?.querySelector('dialog .message')?.textContent, layer()?.querySelector('dialog') ?? null]).toEqual(['Delete?', null])
    const first = inFrame()?.querySelectorAll('.buttons button')[0] as HTMLElement
    first.blur()
    ;(frame as unknown as Window).dispatchEvent(new (frame as unknown as Window).Event('focus'))
    expect(inFrame()?.activeElement === first).toBe(true)
    first.click()
    expect((await answer).response).toBe(0)

    const other = electron.dialog.showMessageBox(second, { message: 'Again?', buttons: ['Yes', 'Cancel'] })
    await settle()
    second.destroy()
    expect((await other).response).toBe(1)

    void electron.dialog.showMessageBox(main, { message: 'First', buttons: ['OK'] })
    await settle()
    expect(layer()?.querySelector('dialog .message')?.textContent).toBe('First')
  })
})
