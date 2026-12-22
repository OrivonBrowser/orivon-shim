// The windows after the first, over the real parts in a page with no boot: what is painted in the tab and where,
// what an app reads and hears of it, and how a pointer moves it.

import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { CHROME_MARK, TITLE_HEIGHT } from '../window-frame.js'
import { nextTask, realPage } from './support/real-page.js'

const FACTS = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as { facts: Record<string, any> }).facts['later-windows']

function page () {
  const window = new Window({ url: 'http://site.test/', width: 1000, height: 700 })
  const shadows = new Map<unknown, ShadowRoot>()
  const attach = window.HTMLElement.prototype.attachShadow
  // The shadow roots are closed: kept as they are made, to read what is drawn.
  window.HTMLElement.prototype.attachShadow = function (this: InstanceType<typeof window.HTMLElement>, init: { mode: 'open' | 'closed' }) {
    const made = attach.call(this, init)
    shadows.set(this, made as unknown as ShadowRoot)
    return made
  }
  const given: Record<string, unknown> = { innerWidth: 1000, innerHeight: 700, screenX: 0, screenY: 0 }
  for (const name of ['document', 'CSSStyleSheet', 'MutationObserver', 'ResizeObserver', 'navigator', 'location'] as const) given[name] = window[name]
  given.addEventListener = window.addEventListener.bind(window)
  given.removeEventListener = window.removeEventListener.bind(window)
  given.setTimeout = window.setTimeout.bind(window)
  given.clearTimeout = window.clearTimeout.bind(window)
  const { electron } = realPage(given as unknown as Partial<RealmGlobal>)
  const chromes = (): HTMLElement[] => Array.from(window.document.querySelectorAll(`[${CHROME_MARK}]`)) as unknown as HTMLElement[]
  const chrome = (id: number): HTMLElement | undefined => chromes().find((element) => element.getAttribute(CHROME_MARK) === String(id))
  const inside = (id: number, selector: string): HTMLElement => shadows.get(chrome(id))?.querySelector(selector) as HTMLElement
  const box = (id: number): number[] => ['left', 'top', 'width', 'height'].map((name) => parseInt(chrome(id)?.style.getPropertyValue(name) ?? '', 10))
  const main = new electron.BrowserWindow()
  return { window, electron, main, chrome, chromes, inside, box, settle: async () => { await nextTask(); await nextTask() } }
}

const heard = (window: any, events: readonly string[], log: string[], who: string): void => {
  for (const name of events) window.on(name, () => { log.push(`${who}:${name}`) })
}

describe('a later window', () => {
  it('is painted unless made with show: false, centred in the tab, its title bar above its bounds', async () => {
    const { electron, chromes, chrome, inside, box, settle } = page()
    const hidden = new electron.BrowserWindow({ show: false, width: 400, height: 300 })
    expect([chromes().length, hidden.isVisible(), hidden.getSize()]).toEqual([0, false, [400, 300]])
    const shown = new electron.BrowserWindow({ width: 400, height: 300, title: 'Second' })
    await settle()
    expect([chromes().length, shown.isVisible(), shown.isFocused(), shown.getTitle()]).toEqual([1, true, true, 'Second'])
    expect(shown.getBounds()).toEqual({ x: 300, y: 200, width: 400, height: 300 })
    expect(box(3)).toEqual([300, 200 - TITLE_HEIGHT, 400, 300 + TITLE_HEIGHT])
    expect(inside(3, '.title').textContent).toBe('Second')
    hidden.show()
    expect([chromes().length, chrome(2) !== undefined]).toEqual([2, true])
    hidden.hide()
    expect(chromes().length).toBe(1)
  })

  it('answers what a window of Electron answers about its title, its size and the lists it is in', () => {
    const { electron, main } = page()
    main.destroy()
    const titled = new electron.BrowserWindow({ title: 'Given', show: false, width: 400, height: 300 })
    const untitled = new electron.BrowserWindow({ show: false })
    const base = new electron.BaseWindow({ show: false, title: 'Base' })
    expect([titled.getTitle(), base.getTitle()]).toEqual([FACTS.titleBefore, FACTS.baseTitle])
    const sizes = { given: titled.getSize(), content: titled.getContentSize(), untouched: untitled.getSize() }
    titled.setSize(500, 350)
    expect({ ...sizes, afterSetSizeWhileHidden: titled.getSize() }).toEqual(FACTS.sizes)
    expect({ browserWindows: electron.BrowserWindow.getAllWindows().length, baseWindows: electron.BaseWindow.getAllWindows().length }).toEqual(FACTS.lists)
  })

  it('takes its children with it, closed first, as a window of Electron does', async () => {
    const { electron, settle } = page()
    const parent = new electron.BrowserWindow({ width: 300, height: 200 })
    const child = new electron.BrowserWindow({ parent, width: 200, height: 100 })
    await settle()
    const log: string[] = []
    heard(parent, ['close', 'closed'], log, 'parent')
    heard(child, ['close', 'closed', 'hide', 'show', 'resize'], log, 'child')
    child.hide()
    child.show()
    child.setSize(220, 120)
    expect([parent.getChildWindows(), child.getParentWindow()]).toEqual([[child], parent])
    parent.close()
    expect({ childDestroyed: child.isDestroyed(), events: log }).toEqual(FACTS.afterParent)
  })

  it('minimises to a strip, maximises over the tab, and says so', async () => {
    const { electron, box, settle } = page()
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await settle()
    const log: string[] = []
    heard(second, ['minimize', 'restore', 'maximize', 'unmaximize', 'resize', 'move', 'blur', 'focus'], log, 'w')
    second.minimize()
    expect([second.isMinimized(), box(2)]).toEqual([true, [0, 700 - TITLE_HEIGHT, 220, TITLE_HEIGHT]])
    second.restore()
    second.maximize()
    expect([second.isMaximized(), second.getBounds(), second.getNormalBounds()]).toEqual([true, { x: 0, y: TITLE_HEIGHT, width: 1000, height: 700 - TITLE_HEIGHT }, { x: 300, y: 200, width: 400, height: 300 }])
    second.unmaximize()
    expect(second.getBounds()).toEqual({ x: 300, y: 200, width: 400, height: 300 })
    expect(log).toEqual(['w:blur', 'w:minimize', 'w:restore', 'w:focus', 'w:resize', 'w:move', 'w:maximize', 'w:resize', 'w:move', 'w:unmaximize'])
  })

  it('is fitted to the tab where it would not fit, and left off the screen where it was put there', async () => {
    const { electron, settle } = page()
    const big = new electron.BrowserWindow({ width: 4000, height: 3000 })
    const away = new electron.BrowserWindow({ width: 100, height: 100, x: -5000, y: -5000 })
    await settle()
    expect(big.getBounds()).toEqual({ x: 0, y: TITLE_HEIGHT, width: 1000, height: 700 - TITLE_HEIGHT })
    expect(away.getBounds()).toEqual({ x: -5000, y: -5000, width: 100, height: 100 })
  })

  it('a modal one holds its parent: the parent cannot take the focus until it is gone', async () => {
    const { electron, main, window, settle } = page()
    const parent = new electron.BrowserWindow()
    const modal = new electron.BrowserWindow({ parent, modal: true, width: 200, height: 100 })
    await settle()
    parent.focus()
    expect([modal.isModal(), modal.getParentWindow()]).toEqual([true, parent])
    const over = new electron.BrowserWindow({ parent: main, modal: true, width: 200, height: 100 })
    await settle()
    expect(window.document.body.hasAttribute('inert')).toBe(true)
    over.close()
    expect(window.document.body.hasAttribute('inert')).toBe(false)
  })

  it('is moved by its title bar, will-move able to stop it, and closed by its button', async () => {
    const { electron, window, inside, settle } = page()
    const second = new electron.BrowserWindow({ width: 400, height: 300 })
    await settle()
    const head = inside(2, '.head')
    const pointer = (type: string, x: number, y: number): void => {
      head.dispatchEvent(new window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, screenX: x, screenY: y, pointerId: 1 } as never) as unknown as Event)
    }
    const log: string[] = []
    heard(second, ['move', 'moved', 'close', 'closed'], log, 'w')
    pointer('pointerdown', 10, 10)
    pointer('pointermove', 60, 40)
    pointer('pointerup', 60, 40)
    expect(second.getPosition()).toEqual([350, 230])
    second.once('will-move', (event: { preventDefault: () => void }) => { event.preventDefault() })
    pointer('pointerdown', 10, 10)
    pointer('pointermove', 90, 90)
    pointer('pointerup', 90, 90)
    expect([second.getPosition(), log]).toEqual([[350, 230], ['w:move', 'w:moved']])
    inside(2, '[data-button="close"]').click()
    expect([second.isDestroyed(), log.slice(2)]).toEqual([true, ['w:close', 'w:closed']])
  })

  it('whose first address is refused is not painted', async () => {
    const { electron, chromes } = page()
    const second = new electron.BrowserWindow()
    await expect(second.loadFile('nowhere.html')).rejects.toThrow(/nowhere\.html/)
    expect([chromes().length, second.isVisible()]).toEqual([0, false])
  })

  it('has a menu bar of its own under its title bar, unless frameless', async () => {
    const { electron, inside, settle } = page()
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate([{ label: 'File', submenu: [{ label: 'Open' }] }]))
    const second = new electron.BrowserWindow({ width: 400, height: 300, useContentSize: false })
    await settle()
    expect(inside(2, '.menu-slot .title').textContent).toBe('File')
    expect([second.getSize(), second.getContentSize()]).toEqual([[400, 300], [400, 272]])
    second.setMenu(null)
    await settle()
    expect([inside(2, '.menu-slot .title'), second.getContentSize()]).toEqual([null, [400, 300]])
  })

  it('a BaseWindow draws its views, and a view with no page paints its colour in it', async () => {
    const { electron, window, settle } = page()
    const base = new electron.BaseWindow({ width: 400, height: 300 })
    const view = new electron.View()
    view.setBackgroundColor('#ff0000')
    view.setBounds({ x: 10, y: 20, width: 600, height: 50 })
    base.contentView.addChildView(view)
    await settle()
    const painted = (): HTMLElement | null => window.document.querySelector('[data-orivon-electron-view-paint]') as unknown as HTMLElement | null
    expect([painted()?.style.getPropertyValue('left'), painted()?.style.getPropertyValue('top'), painted()?.style.getPropertyValue('clip-path')]).toEqual(['310px', '220px', 'inset(0px 210px 0px 0px)'])
    base.hide()
    expect(painted()).toBeNull()
  })
})
