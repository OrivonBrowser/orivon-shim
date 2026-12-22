// The names `unlisted.ts` gives, held to what a running Electron does (`scripts/data/electron-facts.json`).

import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_MS } from '../notification.js'
import { resolvePickedPath } from '../picked-paths.js'
import type { RealmGlobal } from '../seams.js'
import { nextTask, realPage, type RealPage } from './support/real-page.js'

const facts = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as { facts: Record<string, any> }).facts
const names = facts['exports-names']
const paged = facts['exports-page']

afterEach(() => { vi.useRealTimers() })

/** The runtime of a page whose document is happy-dom's, with its event classes. */
async function dom (html = ''): Promise<RealPage & { window: any, document: any }> {
  const window = new Window({ url: 'http://site.test/' }) as any
  window.document.body.innerHTML = html
  const given: Record<string, unknown> = {}
  for (const name of ['document', 'getComputedStyle', 'CSSStyleSheet', 'KeyboardEvent', 'MouseEvent', 'WheelEvent', 'PointerEvent', 'File', 'Blob', 'location', 'screen', 'addEventListener', 'getSelection', 'setTimeout', 'clearTimeout', 'requestAnimationFrame']) {
    const value = window[name]
    given[name] = typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(window) : value
  }
  const page = realPage(given as Partial<RealmGlobal>)
  await page.electron.app.whenReady()
  return { ...page, window, document: window.document }
}

async function tasks (): Promise<void> { for (let turn = 0; turn < 5; turn++) await nextTask() }

describe('the names of macOS and Windows', () => {
  it('read undefined on app, a window and the exports exactly where Electron on Linux has none', async () => {
    const { electron } = await dom()
    const window = new electron.BrowserWindow()
    const wrong: string[] = []
    const check = (label: string, holder: Record<string, unknown>, kinds: Record<string, string>): void => {
      for (const [name, kind] of Object.entries(kinds)) {
        if ((typeof holder[name]) !== kind) wrong.push(`${label}.${name} reads ${typeof holder[name]}, Electron's ${kind}`)
      }
    }
    check('app', electron.app, names.types.app)
    check('window', window, names.types.window)
    check('BrowserWindow', electron.BrowserWindow, names.types.BrowserWindowStatic)
    check('webContents', window.webContents, names.types.webContents)
    expect(wrong).toEqual([])
    expect([electron.parentPort, electron.IpcMainServiceWorker, electron.systemPreferences.getColor]).toEqual([undefined, undefined, undefined])
    expect(names.exports.parentPort.type).toBe('undefined')
  })

  it('has on the exports refused whole the members Linux has', async () => {
    const { electron } = await dom()
    expect(electron.netLog.currentlyLogging).toBe(facts['exports-classes'].netLogCurrentlyLogging)
    expect(electron.systemPreferences.getAccentColor()).toBe('')
    expect(electron.systemPreferences.getAnimationSettings()).toEqual(names.systemPreferences.animation.value)
    expect(new electron.ShareMenu({ urls: [] }).popup()).toBeUndefined()
    const bar = new electron.TouchBar({ items: [] })
    expect(bar.escapeItem).toBeNull()
    for (const [name, type] of Object.entries(facts['exports-classes'].touchBarItems)) expect(typeof electron.TouchBar[name], name).toBe(type)
  })

  it('answers the getters of a window, a webContents, app and a session as Electron on Linux', async () => {
    const { electron } = await dom()
    const window = new electron.BrowserWindow()
    const contents = window.webContents
    const value = (name: string): unknown => names.answers[name].value
    expect([window.getBackgroundColor(), window.isNormal(), window.getRepresentedFilename()])
      .toEqual([value('window.getBackgroundColor'), value('window.isNormal'), value('window.getRepresentedFilename')])
    window.setBackgroundColor('#abc')
    expect(window.getBackgroundColor()).toBe('#AABBCC')
    expect([contents.getType(), contents.getZoomMode(), contents.getFrameRate(), contents.getBackgroundThrottling(), contents.getWebRTCIPHandlingPolicy(),
      contents.getWebRTCUDPPortRange(), contents.isCaretBrowsingEnabled(), contents.isPainting(), contents.getDevToolsTitle()])
      .toEqual([value('webContents.getType'), value('webContents.getZoomMode'), value('webContents.getFrameRate'), value('webContents.getBackgroundThrottling'),
        value('webContents.getWebRTCIPHandlingPolicy'), value('webContents.getWebRTCUDPPortRange'), value('webContents.isCaretBrowsingEnabled'),
        value('webContents.isPainting'), value('webContents.getDevToolsTitle')])
    const session = electron.session.defaultSession
    expect(await session.resolveProxy('http://example.invalid/')).toBe(value('session.resolveProxy'))
    expect(await electron.app.resolveProxy('http://example.invalid/')).toBe(value('app.resolveProxy'))
    expect(electron.app.getApplicationNameForProtocol('nosuchscheme://')).toBe(value('app.getApplicationNameForProtocol'))
    expect(await session.listWordsInSpellCheckerDictionary()).toEqual([])
    await expect(session.getBlobData('no-such')).rejects.toThrow('Could not get blob data handle')
    await expect(electron.app.getApplicationInfoForProtocol('nosuchscheme://')).rejects.toThrow('Unable to retrieve installation path to app')
    const imported = vi.fn()
    electron.app.importCertificate({}, imported)
    await vi.waitFor(() => { expect(imported).toHaveBeenCalledWith(-1) })
  })
})

describe('webUtils.getPathForFile', () => {
  it('answers a path the picked table reads, the same for the same File, and what Electron answers for the rest', async () => {
    const { electron, window } = await dom()
    const { webUtils } = electron
    const file = new window.File(['hello'], 'a.txt', { lastModified: 5 })
    const path = webUtils.getPathForFile(file)
    expect(path).toMatch(/^\/orivon\/picked\/[0-9a-f]{24}\/a\.txt$/)
    expect(webUtils.getPathForFile(file)).toBe(path)
    const picked = resolvePickedPath(path)
    if (picked?.status !== 'pick' || picked.entry.kind !== 'file') throw new Error('no pick')
    const handle = picked.entry.handle
    expect(Buffer.from(await handle.read({ position: 1, length: 3 })).toString()).toBe('ell')
    expect(await handle.stat()).toMatchObject({ size: 5, isFile: true, mtimeMs: 5 })
    await expect(handle.write({ position: 0, data: new Uint8Array(1) })).rejects.toMatchObject({ code: 'denied' })
    expect(webUtils.getPathForFile(new window.Blob(['a']))).toBe(paged.webUtils.blob.value)
    for (const bad of ['a', undefined]) {
      expect(() => webUtils.getPathForFile(bad)).toThrow(paged.webUtils.string.threw.replace('TypeError: ', ''))
    }
  })
})

describe('Notification', () => {
  /** A notification shown, its events, and the closed shadow root its card is in. */
  async function shown (options: object): Promise<{ note: any, events: Array<{ name: string, args: unknown[] }>, layer: () => any, page: RealPage & { document: any } }> {
    const page = await dom()
    const attach = vi.spyOn(page.window.HTMLElement.prototype, 'attachShadow')
    const events: Array<{ name: string, args: unknown[] }> = []
    const note = new page.electron.Notification(options)
    for (const name of ['show', 'click', 'close', 'reply', 'action', 'failed']) note.on(name, (_event: unknown, ...args: unknown[]) => { events.push({ name, args }) })
    note.show()
    await tasks()
    const root = attach.mock.results[0]?.value
    attach.mockRestore()
    return { note, events, layer: () => root, page }
  }

  it('shows a card, answers a click, a closing by the person and an action as Electron on Linux does', async () => {
    expect(new (await dom()).electron.Notification({ title: 't' }).title).toBe('t')
    const { events, layer } = await shown({ title: 'plain', body: 'b' })
    expect(events).toEqual([{ name: 'show', args: [] }])
    const one = layer().querySelector('.card')
    expect(one.textContent).toContain('plain')
    one.click()
    await tasks()
    expect(events.map((each) => each.name)).toEqual(facts.notification.click.map((each: any) => each.name))
    expect(layer().querySelector('.card')).toBeNull()
  })

  it('says close when the person closes the card, and nothing when the app does', async () => {
    const dismissed = await shown({ title: 'dismiss' })
    dismissed.layer().querySelector('.dismiss').click()
    await tasks()
    expect(dismissed.events.map((each) => each.name)).toEqual(facts.notification.dismiss.map((each: any) => each.name))
    const closed = await shown({ title: 'closing' })
    closed.note.close()
    await tasks()
    expect(closed.events.map((each) => each.name)).toEqual(facts.notification.closeShown.map((each: any) => each.name))
  })

  it('answers an action with its index and -1, and a reply with what was typed', async () => {
    const acted = await shown({ title: 'action', actions: [{ type: 'button', text: 'Yes' }, { type: 'button', text: 'No' }] })
    acted.layer().querySelector('.row button').click()
    await tasks()
    expect(acted.events.slice(1)).toEqual([{ name: 'action', args: facts.notification.action[1].args }])
    const replying = await shown({ title: 'ask', hasReply: true, replyPlaceholder: 'say' })
    const input = replying.layer().querySelector('input')
    expect(input.placeholder).toBe('say')
    input.value = 'hello'
    replying.layer().querySelector('.row button').click()
    await tasks()
    expect(replying.events.slice(1)).toEqual([{ name: 'reply', args: ['hello'] }])
  })

  it('replaces its card when shown again, and lets a card run out unless it is to stay', async () => {
    const { note, events, layer } = await shown({ title: 'twice' })
    note.show()
    await tasks()
    expect([events.length, layer().querySelectorAll('.card').length]).toEqual([2, 1])
    vi.useFakeTimers()
    note.show()
    await vi.advanceTimersByTimeAsync(CARD_MS + 10)
    vi.useRealTimers()
    await tasks()
    expect(events.at(-1)?.name).toBe('close')
  })

  it('answers Electron\'s defaults', async () => {
    const { electron } = await dom()
    const note = new electron.Notification()
    for (const [key, value] of Object.entries(facts.notification.defaults)) expect(note[key], key).toEqual(value)
    expect(electron.Notification.isSupported()).toBe(facts.notification.supported)
  })
})

describe('BrowserView', () => {
  it('holds views in a window as Electron does', async () => {
    const { electron } = await dom()
    const { BrowserView, BrowserWindow } = electron
    const window = new BrowserWindow()
    const a = new BrowserView()
    const b = new BrowserView()
    const ids = (): string[] => window.getBrowserViews().map((view: unknown) => view === a ? 'a' : 'b')
    const seen = names.browserView
    expect([ids(), window.getBrowserView()]).toEqual([seen.before, seen.getBefore])
    window.addBrowserView(a)
    window.addBrowserView(b)
    expect(ids()).toEqual(seen.two)
    expect(() => window.getBrowserView()).toThrow(seen.getTwo.threw.replace('Error: ', ''))
    window.setTopBrowserView(a)
    expect(ids()).toEqual(seen.topA)
    expect(BrowserWindow.fromBrowserView(a)).toBe(window)
    window.removeBrowserView(a)
    expect([ids(), BrowserWindow.fromBrowserView(a)]).toEqual([seen.removed, seen.fromRemoved])
    window.setBrowserView(a)
    expect([ids(), window.getBrowserView() === a]).toEqual([seen.set, seen.getSet])
    window.setBrowserView(null)
    expect([ids(), window.getBrowserView()]).toEqual([seen.cleared, seen.getCleared])
    a.setBounds(seen.bounds)
    expect(a.getBounds()).toEqual(seen.bounds)
    expect(a.webContents.getType()).toBe(seen.isBrowserView)
  })

  it('follows its window as it is resized, by the amounts Electron moves a view', async () => {
    const page = await dom()
    const { electron } = page
    const window = new electron.BrowserWindow()
    let size = [400, 300]
    window.getContentSize = () => [...size]
    const view = new electron.BrowserView()
    window.addBrowserView(view)
    const resized = facts['exports-classes'].autoResize
    const options = { none: {}, size: { width: true, height: true }, widthOnly: { width: true }, horizontal: { horizontal: true }, vertical: { vertical: true } }
    for (const [label, option] of Object.entries(options)) {
      size = [...resized[label].from]
      view.setAutoResize({})
      view.setBounds({ x: 10, y: 20, width: 100, height: 100 })
      view.setAutoResize(option)
      size = [...resized[label].to]
      page.window.dispatchEvent(new page.window.Event('resize'))
      expect(view.getBounds(), label).toEqual(resized[label].bounds)
    }
  })
})

describe('findInPage', () => {
  it('counts, moves and starts anew as Electron does', async () => {
    const { electron } = await dom('<p>banana bandana</p><p style="display:none">banana</p><textarea>abc</textarea><p>banana</p>')
    const contents = new electron.BrowserWindow().webContents
    const results: any[] = []
    contents.on('found-in-page', (_event: unknown, result: unknown) => { results.push(result) })
    const calls: Array<[string, object | undefined]> = [
      ['an', { findNext: true }], ['an', { findNext: false }], ['an', { findNext: false }], ['an', { findNext: false, forward: false }],
      ['BAN', { findNext: true }], ['BAN', { findNext: true, matchCase: true }], ['zzz', { findNext: true }], ['banana', undefined]
    ]
    const got = []
    for (const [text, options] of calls) {
      results.length = 0
      contents.findInPage(text, options)
      await tasks()
      got.push(results.map((each) => [each.matches, each.activeMatchOrdinal, each.finalUpdate]))
    }
    expect(got).toEqual(paged.find.map((each: any) => each.got.map((r: any) => [r.matches, r.activeMatchOrdinal, r.finalUpdate])))
    expect(() => contents.findInPage('')).toThrow('Must provide a non-empty search content')
    contents.stopFindInPage('clearSelection')
  })
})

describe('typing and sending input', () => {
  const seenBy = (page: { document: any }): string[][] => {
    const seen: string[][] = []
    for (const type of ['keydown', 'keypress', 'keyup', 'click', 'contextmenu', 'mousedown', 'mouseup', 'dblclick']) {
      page.document.addEventListener(type, (event: any) => { seen.push([type, event.key ?? '', event.code ?? '']) }, true)
    }
    return seen
  }

  it('sends keys with the names, codes and order Electron gives them', async () => {
    const page = await dom('<input id="i"><button id="b">go</button>')
    const contents = new page.electron.BrowserWindow().webContents
    const seen = seenBy(page)
    const input = page.document.getElementById('i')
    input.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'a' })
    contents.sendInputEvent({ type: 'char', keyCode: 'a' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'a' })
    expect(input.value).toBe('a')
    const expected = paged.keys.filter((each: any) => String(each[0]).startsWith('key')).map((each: any) => [each[0], each[2], each[3]])
    expect(seen.splice(0)).toEqual(expected)
    for (const keyCode of ['Up', 'Escape', 'Space', 'Plus', '1', 'Return']) contents.sendInputEvent({ type: 'keyDown', keyCode })
    const at = (keyCode: string): any => paged.named.find((each: any) => each[2] === keyCode)
    expect(seen.splice(0).map((each) => each.slice(1))).toEqual(['ArrowUp', 'Escape', ' ', '+', '1', 'Enter'].map((key) => [at(key)[2], at(key)[3]]))
    let clicked = 0
    const button = page.document.getElementById('b')
    button.addEventListener('click', () => { clicked++ })
    button.focus()
    contents.sendInputEvent({ type: 'char', keyCode: 'Enter' })
    expect(clicked).toBe(1)
  })

  it('clicks, right clicks and double clicks where the event says', async () => {
    const page = await dom('<button id="b">go</button>')
    const contents = new page.electron.BrowserWindow().webContents
    page.document.elementFromPoint = () => page.document.getElementById('b')
    const seen = seenBy(page)
    const send = (button: string, clickCount: number): string[] => {
      seen.length = 0
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: 3, y: 3, button, clickCount })
      return seen.map((each) => each[0] as string)
    }
    const order = (list: any[]): string[] => list.map((each) => each[0])
    expect(send('left', 1)).toEqual(order(paged.click))
    expect(send('right', 1).filter((type) => type !== 'click')).toEqual(order(paged.rightClick))
    expect(send('left', 2)).toEqual(order(paged.doubleClick))
  })

  it('inserts text over the selection, resolving once it is done', async () => {
    const page = await dom('<textarea id="t">abc</textarea>')
    const contents = new page.electron.BrowserWindow().webContents
    const field = page.document.getElementById('t')
    field.focus()
    field.setSelectionRange(1, 1)
    await expect(contents.insertText('XY')).resolves.toBe(paged.insert.answered ?? undefined)
    expect(field.value).toBe(paged.insert.value)
  })
})
