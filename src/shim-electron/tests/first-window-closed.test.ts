// The first window closing while the app has others, over the real parts in a page with no boot: the tab is left blank
// and the other windows stay, as Electron's do (`tests/facts/first-window-closed.cjs`).

import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { CHROME_MARK } from '../window-frame.js'
import { nextTask, realPage } from './support/real-page.js'

const FACTS = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as { facts: Record<string, any> }).facts['first-window-closed']

async function page () {
  const window = new Window({ url: 'http://site.test/', width: 1000, height: 700 })
  const given: Record<string, unknown> = { innerWidth: 1000, innerHeight: 700, screenX: 0, screenY: 0 }
  for (const name of ['document', 'CSSStyleSheet', 'MutationObserver', 'ResizeObserver', 'navigator', 'location'] as const) given[name] = window[name]
  given.getComputedStyle = window.getComputedStyle.bind(window)
  given.addEventListener = window.addEventListener.bind(window)
  given.removeEventListener = window.removeEventListener.bind(window)
  given.setTimeout = window.setTimeout.bind(window)
  given.clearTimeout = window.clearTimeout.bind(window)
  window.document.body.innerHTML = '<style>body { background-color: rgb(1, 2, 3) }</style><p>first</p>'
  const { electron } = realPage(given as unknown as Partial<RealmGlobal>)
  const { app, BrowserWindow } = electron as any
  await app.whenReady()
  const log: string[] = []
  app.on('window-all-closed', () => { log.push('window-all-closed') })
  const document = window.document
  return {
    app,
    electron: electron as any,
    BrowserWindow,
    window,
    log,
    blank: () => window.getComputedStyle(document.body).display === 'none' && document.body.hasAttribute('inert'),
    screen: () => document.querySelector('[data-orivon-electron-quit]')?.textContent ?? null,
    chromes: () => document.querySelectorAll(`[${CHROME_MARK}]`).length,
    settle: async () => { for (let turn = 0; turn < 4; turn++) await nextTask() }
  }
}

describe('the first window closed while others are open', () => {
  it.each(['close', 'destroy'] as const)('%s: the tab goes blank, with no screen, and the other window stays with the focus', async (end) => {
    const { BrowserWindow, window, log, blank, screen, chromes, settle } = await page()
    const first = new BrowserWindow()
    const second = new BrowserWindow({ width: 500, height: 300 })
    const child = new BrowserWindow({ parent: first, width: 200, height: 150 })
    const events: string[] = []
    for (const [name, each] of [['first', first], ['second', second], ['child', child]] as const) {
      for (const event of ['close', 'closed', 'hide', 'maximize']) each.on(event, () => { events.push(`${name}:${event}`) })
    }
    await settle()
    first.focus()
    const contents = first.webContents
    let focused = 0
    second.on('focus', () => { focused++ })
    child.on('focus', () => { focused++ })
    first[end]()
    await settle()
    const left = BrowserWindow.getAllWindows()
    expect([events, left.length, child.isDestroyed()]).toEqual([FACTS[end].events, FACTS[end].listed, FACTS[end].child.destroyed])
    expect([blank(), screen(), chromes(), log, focused]).toEqual([true, null, left.length, [], 1])
    expect([second.isVisible(), second.isMaximized(), second.getSize()]).toEqual([true, false, [500, 300]])
    expect([first.isDestroyed(), contents.isDestroyed(), window.getComputedStyle(window.document.documentElement).backgroundColor]).toEqual([true, true, 'rgb(1, 2, 3)'])
    if (end === 'destroy') expect([child.getParentWindow(), child.isVisible()]).toEqual([FACTS.destroy.child.parent, FACTS.destroy.child.visible])
    // The last one closes as any last window does.
    for (const each of left) each.close()
    expect([log, screen()]).toEqual([['window-all-closed'], 'Example App closed its window.Reload'])
  })

  it('fills the tab with a window the person has not seen, unless the app sized or placed it', async () => {
    const { BrowserWindow, settle } = await page()
    const splash = new BrowserWindow({ width: 300, height: 200 })
    const main = new BrowserWindow({ show: false })
    const sized = new BrowserWindow({ show: false, width: 640, height: 480 })
    const placed = new BrowserWindow({ show: false })
    placed.setPosition(10, 50)
    await settle()
    splash.destroy()
    expect([main.isVisible(), main.isMaximized(), sized.isMaximized(), placed.isMaximized()]).toEqual([false, true, false, false])
    main.show()
    expect([main.isVisible(), main.getSize()]).toEqual([true, [1000, 668]])
    main.setBounds({ width: 400, height: 300 })
    expect([main.isMaximized(), main.getSize()]).toEqual([false, [400, 300]])
  })

  it('fills the tab over a splash screen with no frame even where the other window is on screen already', async () => {
    const { BrowserWindow, settle } = await page()
    const splash = new BrowserWindow({ frame: false })
    const main = new BrowserWindow()
    await settle()
    splash.close()
    expect([main.isMaximized(), main.isFocused() || main.isVisible()]).toEqual([true, true])
  })

  it('leaves a window already on screen where it is', async () => {
    const { BrowserWindow, settle } = await page()
    const first = new BrowserWindow()
    const second = new BrowserWindow()
    await settle()
    first.close()
    expect([second.isMaximized(), second.getSize()]).toEqual([false, [800, 600]])
  })

  it('a window opened after the last one closed replaces the screen and fills the tab', async () => {
    const { BrowserWindow, blank, screen, settle } = await page()
    new BrowserWindow().close()
    expect(screen()).not.toBeNull()
    const again = new BrowserWindow()
    await settle()
    expect([screen(), blank(), again.isMaximized(), again.isVisible()]).toEqual([null, true, true, true])
    const second = new BrowserWindow({ width: 300, height: 200 })
    expect(second.isMaximized()).toBe(false)
  })

  it('main hears nothing more from the closed window\'s page, whose scripts still run', async () => {
    const { BrowserWindow, electron } = await page()
    const { ipcMain, ipcRenderer } = electron
    const heard: unknown[] = []
    ipcMain.on('note', (_event: unknown, value: unknown) => { heard.push(value) })
    const first = new BrowserWindow()
    ipcRenderer.send('note', 'before')
    first.destroy()
    ipcRenderer.send('note', 'after')
    for (let turn = 0; turn < 4; turn++) await nextTask()
    expect(heard).toEqual(['before'])
  })
})
