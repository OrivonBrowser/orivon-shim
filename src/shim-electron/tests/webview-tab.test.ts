// The `<webview>` of the tab's own page, which the browser gives: main is asked first and has the guest's `webContents`,
// and an element whose page is the app's own is taken up as one of a framed page is.

import { afterEach, describe, expect, it } from 'vitest'
import { openShownPage } from '../shown-page.js'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { VIEW_MARK } from '../view-frame.js'
import { GUEST_MARK } from '../webview-guests.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, loadFrame, openTab, type Site } from './support/hidden-page.js'
import { dressGuest, guestElement, type GuestElement } from './support/guest-element.js'
import { nodeLayerFor, proxyOn } from './support/proxied-session.js'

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
    window.webContents.on('will-attach-webview', (event, preferences, params) => { globalThis.asked = params; log('will-attach ' + params.src); if (params.src.endsWith('/no')) event.preventDefault(); if (params.src.endsWith('/throws')) throw new Error('judged') })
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

/** The `partition` the browser reads: one with no name is a guest it does not make. */
const partitionOf = (tag: Element): string | undefined => tag.attributes.getNamedItem('partition')?.value

async function open (body: string, webviewTag: boolean, defined = true): Promise<{ app: Site, tab: HeldPage, log: string[], tags: GuestElement[] }> {
  const app: Site = { config: CONFIG, log: [], pages, files: { 'orivon-electron/main.js': MAIN } }
  const tags: GuestElement[] = []
  const tab = await openTab(app, `<!doctype html><html><head></head><body>${body}</body></html>`, (held) => {
    Object.assign(held.view, { webviewTag })
    if (defined) guestElement(held)
    for (const tag of Array.from(held.document.querySelectorAll<HTMLElement>('webview'))) tags.push(dressGuest(tag, held.view))
  })
  await until('the window', () => (tab.view as any).win !== undefined)
  return { app, tab, log: app.log, tags }
}

describe('the <webview> of the tab\'s own page', () => {
  it('leaves alone the element the shim makes in that page to show another site in', async () => {
    const { tab, log } = await open('', true)
    const { document } = tab
    await until('the page', () => document.readyState === 'complete')
    const shown = openShownPage(tab.view as never, 'https://other.test/a', (made) => { made.setAttribute(VIEW_MARK, '4') }).element
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([partitionOf(shown), shown.isConnected, log]).toEqual([undefined, true, []])
  })

  it('takes an element of the page\'s that carries one of the shim\'s marks for the page\'s own', async () => {
    const { tab, log } = await open('', false)
    const { document } = tab
    await until('the page', () => document.readyState === 'complete')
    const marked = document.createElement('webview') as GuestElement
    marked.setAttribute(VIEW_MARK, '4')
    marked.setAttribute('src', 'https://other.test/a')
    document.body.appendChild(marked)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([partitionOf(marked), log]).toEqual(['persist:', []])
  })

  it.each([
    ['main\'s handler throws', 'https://other.test/throws', ''],
    ['the preload address cannot be read', 'https://other.test/a', 'file://[']
  ])('shows nothing where %s', async (_what, src, preload) => {
    const { tab, log } = await open('', true)
    const { document } = tab
    await until('the page', () => document.readyState === 'complete')
    // As markup leaves it: no script made the element, so nothing has quietened it yet.
    document.body.innerHTML = `<webview src="${src}"${preload === '' ? '' : ` preload="${preload}"`}></webview>`
    const tag = dressGuest(document.querySelector('webview') as HTMLElement, tab.view)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([partitionOf(tag), log.filter((line) => line.startsWith('did'))]).toEqual(['persist:', []])
  })

  it('made by a script begins nothing until main has let it, and then has the partition its page gave it', async () => {
    const { tab, log } = await open('', true)
    const { document } = tab
    await until('the page', () => document.readyState === 'complete')
    const tag = document.createElement('webview') as GuestElement
    tag.setAttribute('partition', 'mine')
    tag.setAttribute('src', 'https://other.test/a')
    document.body.appendChild(tag)
    expect([partitionOf(tag), tag.getAttribute('partition'), log]).toEqual(['persist:', 'mine', []])
    await until('the guest', () => log.includes('did-attach 2'))
    expect([partitionOf(tag), tag.getAttribute('partition'), (tab.view as any).asked.partition]).toEqual(['mine', 'mine', 'mine'])
    expect(log.filter((line) => line.startsWith('will-attach'))).toEqual(['will-attach https://other.test/a'])
  })

  it('made before the browser defines its own keeps what its page set on it by name', async () => {
    const { tab } = await open('', true, false)
    await until('the page', () => tab.document.readyState === 'complete')
    const tag = tab.document.createElement('webview') as any
    Object.assign(tag, { src: 'https://other.test/a', partition: 'mine', allowpopups: true })
    expect([tag.src, tag.partition, partitionOf(tag), (tag as Element).attributes.getNamedItem('src')?.value, tag.allowpopups]).toEqual(['https://other.test/a', 'mine', 'persist:', 'https://other.test/a', true])
  })

  it('stays the browser\'s element, and main has its guest\'s webContents', async () => {
    const { tab, log, tags } = await open('<webview src="https://other.test/a" allowpopups></webview>', true)
    const [tag] = tags as [GuestElement]
    await until('the guest', () => log.includes('did-attach 2'))
    expect([tag.isConnected, tag.getAttribute('src'), tab.document.querySelectorAll('webview, iframe').length]).toEqual([true, 'https://other.test/a', 1])
    tag.ready()
    tag.says('did-finish-load')
    await until('its load', () => log.includes('main did-finish-load '))
    tag.says('did-stop-loading')
    tag.says('did-navigate', { url: 'https://other.test/next' })
    expect(partitionOf(tag)).toBeUndefined()
    const { guest, win } = tab.view as any
    expect(log).toEqual(['will-attach https://other.test/a', 'did-attach 2', 'main did-navigate https://other.test/a', 'main did-finish-load ', 'main did-navigate https://other.test/next'])
    expect([guest.getURL(), guest.getType(), guest.hostWebContents === win.webContents, (tag as any).getWebContentsId()]).toEqual(['https://other.test/next', 'webview', true, 2])
    expect(await guest.executeJavaScript('1')).toBe('ran 1')
    // The browser tells of a window the guest asks for at the `<webview>` that answers its own number of the guest.
    const numbered = [...tab.document.querySelectorAll('*')].flatMap((each) => [each, ...each.shadowRoot?.querySelectorAll('webview') ?? []]).filter((each: any) => each.getWebContentsId?.() === 70)
    expect(numbered).toHaveLength(1)
    const asked: string[] = []
    guest.setWindowOpenHandler(({ url }: { url: string }) => { asked.push(url); return { action: 'deny' } })
    numbered[0]?.dispatchEvent(new tab.view.CustomEvent('orivon-popup', { detail: { url: 'https://other.test/window', frameName: '' }, bubbles: true }))
    expect(asked).toEqual(['https://other.test/window'])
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
      await until('the element is kept', () => tags[0] !== undefined && partitionOf(tags[0]) === 'persist:')
      expect([tags[0]?.isConnected, tags[0]?.getAttribute('partition')]).toEqual([true, null])
      expect(log.filter((line) => line.startsWith('did'))).toEqual([])
    }
  })

  it('shows a page of the app\'s own in a frame over the element', async () => {
    const { app, tab, log, tags } = await open('<webview src="guest.html" partition="mine"></webview>', true)
    const [tag] = tags as [GuestElement]
    tag.getBoundingClientRect = () => ({ left: 1, top: 2, width: 30, height: 40 }) as DOMRect
    await until('the guest', () => log.includes('did-attach 2'))
    expect([partitionOf(tag), tag.getAttribute('partition'), (tag as any).src, (tab.view as any).asked.partition]).toEqual(['persist:', 'mine', 'http://site.test/guest.html', 'mine'])
    await loadFrame(app, tab, 2, '<!doctype html><html><head><title>Guest</title></head><body></body></html>', GUEST_MARK)
    await until('its load', () => log.includes('main did-finish-load '))
    expect([(tag as any).getTitle(), (tag as any).getWebContentsId()]).toEqual(['Guest', 2])
    const frame = tab.document.querySelector('iframe') as HTMLElement
    await until('its place', () => frame.style.getPropertyValue('width') === '30px')
    expect(frame.style.getPropertyValue('visibility')).toBe('visible')
  })
})

describe('the <webview> of the tab\'s own page, in a session with a proxy', () => {
  const added = async (tab: HeldPage, address: string): Promise<GuestElement> => {
    await until('the page', () => tab.document.readyState === 'complete')
    const tag = tab.document.createElement('webview') as GuestElement
    tag.setAttribute('src', address)
    tab.document.body.appendChild(tag)
    return tag
  }
  const session = (tab: HeldPage): unknown => (electronOf(tab) as any).session.defaultSession

  it('has no guest of another site: the browser is left nothing to load', async () => {
    const { tab, log } = await open('', true)
    proxyOn(session(tab))
    const tag = await added(tab, 'https://other.test/a')
    await until('the element is kept', () => partitionOf(tag) === 'persist:')
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([log, tag.asked, tag.getAttribute('partition'), (electronOf(tab) as any).webContents.getAllWebContents().length])
      .toEqual([['will-attach https://other.test/a'], [], null, 1])
  })

  it.each([
    ['its webContents is sent', async (tab: HeldPage, _tag: GuestElement) => { await expect((tab.view as any).guest.loadURL('https://other.test/b')).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED') }],
    ['the element is sent', async (_tab: HeldPage, tag: GuestElement) => { await expect((tag as any).loadURL('https://other.test/b')).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED') }],
    ['the element is given an address', async (_tab: HeldPage, tag: GuestElement) => { tag.setAttribute('src', 'https://other.test/b') }],
    ['the element\'s src is set', async (_tab: HeldPage, tag: GuestElement) => { (tag as any).src = 'https://other.test/b' }]
  ])('a guest shown before the proxy is set goes nowhere else when %s', async (_how, go) => {
    const { tab, log } = await open('', true)
    const tag = await added(tab, 'https://other.test/a')
    await until('the guest', () => log.includes('did-attach 2'))
    tag.ready()
    proxyOn(session(tab))
    await go(tab, tag)
    expect([tag.asked.filter((line) => line.startsWith('loadURL')), tag.getAttribute('src')]).toEqual([[], 'https://other.test/a'])
  })

  const shownGuest = async (): Promise<{ tab: HeldPage, log: string[], tag: GuestElement, failed: unknown[] }> => {
    const { tab, log } = await open('', true)
    const tag = await added(tab, 'https://other.test/a')
    const failed: unknown[] = []
    tag.addEventListener('did-fail-load', (event) => { const said = event as unknown as { errorCode: number, validatedURL: string }; failed.push([said.errorCode, said.validatedURL]) })
    await until('the guest', () => log.includes('did-attach 2'))
    tag.ready()
    nodeLayerFor(tab.global)
    return { tab, log, tag, failed }
  }
  const guests = (tab: HeldPage): number => (electronOf(tab) as any).webContents.getAllWebContents().length

  it('takes down a guest shown before the proxy is set, as setProxy resolves', async () => {
    const { tab, tag, failed } = await shownGuest()
    expect(guests(tab)).toBe(2)
    await (session(tab) as any).setProxy({ proxyRules: '127.0.0.1:9' })
    expect([failed, partitionOf(tag), tag.getAttribute('partition'), guests(tab)]).toEqual([[[-130, 'https://other.test/a']], 'persist:', null, 1])
  })

  it('leaves a guest the rules bypass, and takes it down when it moves to where the proxy takes it', async () => {
    const { tab, tag, failed } = await shownGuest()
    await (session(tab) as any).setProxy({ proxyRules: '127.0.0.1:9', proxyBypassRules: 'other.test' })
    tag.says('will-navigate', { url: 'https://other.test/b' })
    expect([failed, guests(tab)]).toEqual([[], 2])
    tag.says('will-navigate', { url: 'https://far.test/c' })
    expect([failed, partitionOf(tag), guests(tab)]).toEqual([[[-130, 'https://far.test/c']], 'persist:', 1])
  })

  it('with no proxy, the same guest goes where it is sent', async () => {
    const { tab, log } = await open('', true)
    const reported: unknown[] = []
    Object.assign(tab.view, { reportError: (error: unknown) => { reported.push(error) } })
    const tag = await added(tab, 'https://other.test/a')
    await until('the guest', () => log.includes('did-attach 2'))
    tag.ready()
    await (tab.view as any).guest.loadURL('https://other.test/b')
    await (tag as any).loadURL('https://other.test/c')
    tag.setAttribute('src', 'https://other.test/d')
    expect([tag.asked, tag.getAttribute('src')]).toEqual([['loadURL https://other.test/b', 'loadURL https://other.test/c'], 'https://other.test/d'])
    expect(reported).toEqual([])
  })
})
