// The `<webview>` of the tab's own page, which the browser gives: main is asked first and has the guest's `webContents`,
// and an element whose page is the app's own is taken up as one of a framed page is.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { GUEST_MARK } from '../webview-guests.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, loadFrame, openTab, type Site } from './support/hidden-page.js'
import { dressGuest, guestElement, type GuestElement } from './support/guest-element.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'main.html', hidden: false, require: false }, { path: 'guest.html', hidden: true, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}
const MAIN = `(() => {
  const { app, BrowserWindow } = ${RUNTIME_GLOBAL}.runtime.require('electron')
  app.whenReady().then(() => {
    const window = globalThis.win = new BrowserWindow({ webPreferences: { webviewTag } })
    window.webContents.on('will-attach-webview', (event, preferences, params) => { globalThis.asked = params; log('will-attach ' + params.src); if (params.src.endsWith('/no')) event.preventDefault() })
    window.webContents.on('did-attach-webview', (event, guest) => {
      globalThis.guest = guest
      log('did-attach ' + guest.id)
      for (const name of ['did-navigate', 'did-finish-load', 'destroyed']) guest.on(name, (event, ...rest) => log('main ' + name + ' ' + (rest[0] ?? '')))
    })
    window.loadFile('main.html')
  })
})()`

const pages: HeldPage[] = []
afterEach(async () => { for (const opened of pages.splice(0)) await opened.close() })

async function open (body: string, webviewTag: boolean): Promise<{ app: Site, tab: HeldPage, log: string[], tags: GuestElement[] }> {
  const app: Site = { config: CONFIG, log: [], pages, files: { 'orivon-electron/main.js': MAIN } }
  const tags: GuestElement[] = []
  const tab = await openTab(app, `<!doctype html><html><head></head><body>${body}</body></html>`, (held) => {
    Object.assign(held.view, { webviewTag })
    guestElement(held)
    for (const tag of Array.from(held.document.querySelectorAll<HTMLElement>('webview'))) tags.push(dressGuest(tag, held.view))
  })
  await until('the window', () => (tab.view as any).win !== undefined)
  return { app, tab, log: app.log, tags }
}

describe('the <webview> of the tab\'s own page', () => {
  it('stays the browser\'s element, and main has its guest\'s webContents', async () => {
    const { tab, log, tags } = await open('<webview src="https://other.test/a"></webview>', true)
    const [tag] = tags as [GuestElement]
    await until('the guest', () => log.includes('did-attach 2'))
    expect([tag.isConnected, tag.getAttribute('src'), tab.document.querySelectorAll('webview, iframe').length]).toEqual([true, 'https://other.test/a', 1])
    tag.ready()
    tag.says('did-finish-load')
    await until('its load', () => log.includes('main did-finish-load '))
    tag.says('did-stop-loading')
    tag.says('did-navigate', { url: 'https://other.test/next' })
    const { guest, win } = tab.view as any
    expect(log).toEqual(['will-attach https://other.test/a', 'did-attach 2', 'main did-navigate https://other.test/a', 'main did-finish-load ', 'main did-navigate https://other.test/next'])
    expect([guest.getURL(), guest.getType(), guest.hostWebContents === win.webContents, (tag as any).getWebContentsId()]).toEqual(['https://other.test/next', 'webview', true, 2])
    expect(await guest.executeJavaScript('1')).toBe('ran 1')
    expect((electronOf(tab) as any).webContents.getAllWebContents().map((each: any) => each.id)).toEqual([1, 2])
    tag.remove()
    await until('it goes', () => log.includes('main destroyed '))
    expect((electronOf(tab) as any).webContents.getAllWebContents().map((each: any) => each.id)).toEqual([1])
  })

  it('shows nothing where main refuses the guest, or where the window has no webviewTag', async () => {
    const refused = await open('<webview src="https://other.test/no"></webview>', true)
    await until('the question', () => refused.log.length > 0)
    const without = await open('<webview src="https://other.test/a"></webview>', false)
    for (const { tags, log } of [refused, without]) {
      await until('the element is kept', () => tags[0]?.getAttribute('partition') === 'persist:')
      expect([tags[0]?.isConnected, tags[0]?.getAttribute('partition')]).toEqual([true, 'persist:'])
      expect(log.filter((line) => line.startsWith('did'))).toEqual([])
    }
  })

  it('shows a page of the app\'s own in a frame over the element', async () => {
    const { app, tab, log, tags } = await open('<webview src="guest.html" partition="mine"></webview>', true)
    const [tag] = tags as [GuestElement]
    tag.getBoundingClientRect = () => ({ left: 1, top: 2, width: 30, height: 40 }) as DOMRect
    await until('the guest', () => log.includes('did-attach 2'))
    expect([tag.getAttribute('partition'), (tag as any).src, (tab.view as any).asked.partition]).toEqual(['persist:', 'http://site.test/guest.html', 'mine'])
    await loadFrame(app, tab, 2, '<!doctype html><html><head><title>Guest</title></head><body></body></html>', GUEST_MARK)
    await until('its load', () => log.includes('main did-finish-load '))
    expect([(tag as any).getTitle(), (tag as any).getWebContentsId()]).toEqual(['Guest', 2])
    const frame = tab.document.querySelector('iframe') as HTMLElement
    await until('its place', () => frame.style.getPropertyValue('width') === '30px')
    expect(frame.style.getPropertyValue('visibility')).toBe('visible')
  })
})
