// A frame of another site in the tab, shown in a `<webview>` under `web.embed` (`site-frames.ts`). happy-dom lays out
// and loads nothing: `guestElement` is the browser's element, and the events of both it and a frame are the test's.

import { Window as DomWindow } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL, type RealmGlobal } from '../seams.js'
import { EMBED_MARK, FRAMED_MARK, installSiteFrames, type SiteFrameDeps } from '../site-frames.js'
import { keepBrowserOpen } from '../window-open.js'
import { guestElement, type GuestElement } from './support/guest-element.js'
import { until, type HeldPage } from './support/held-page.js'
import { openTab, type Site } from './support/hidden-page.js'

const VIDEO = 'https://video.test/embed/1'
const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise((resolve) => { setTimeout(resolve, 5) }) }

const closing: Array<() => unknown> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of closing.splice(0)) await close() })

interface Given {
  readonly origins?: readonly string[]
  /** `false`: the browser gives no `<webview>`. */
  readonly webview?: boolean
  readonly deps?: Partial<SiteFrameDeps>
}

async function open (html: string, given: Given = {}) {
  const view = new DomWindow({ url: 'http://site.test/app.html', settings: { disableIframePageLoading: true, disableJavaScriptFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  closing.push(async () => { await view.happyDOM.close() })
  const document = view.document as unknown as Document
  const made: GuestElement[] = []
  if (given.webview !== false) guestElement({ document, view } as unknown as HeldPage, made)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const manifest = vi.fn(async () => ({ capabilities: { web: { embed: { origins: given.origins ?? ['https://video.test'] } } } }))
  const popups: RealmGlobal[] = []
  document.body.innerHTML = html
  const observers = vi.fn()
  const Observer = view.MutationObserver
  Object.defineProperty(view, 'MutationObserver', { value: class extends Observer { constructor (callback: ConstructorParameters<typeof Observer>[0]) { super(callback); observers() } } })
  installSiteFrames(view as unknown as RealmGlobal, {
    orivon: { app: { manifest } } as unknown as Orivon,
    session: () => undefined,
    served: () => false,
    opens: (page) => { popups.push(page) },
    report: (error) => { throw error },
    ...given.deps
  })
  await settle()
  const frame = (): HTMLIFrameElement => document.querySelector('iframe')!
  const shown = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`webview[${EMBED_MARK}]`))
  const css = (): string => [
    ...Array.from(document.querySelectorAll('style'), (style) => style.textContent),
    ...((document as unknown as { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? []).flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
  ].join('\n')
  const load = (target: Element): void => { target.dispatchEvent(new view.Event('load') as unknown as Event) }
  return { view, document, made, warn, manifest, popups, observers, frame, shown, css, load }
}

describe('a frame of another site', () => {
  it('stays, not displayed, with a <webview> of its address beside it that looks as it does', async () => {
    const page = await open(`<div><iframe src="${VIDEO}" class="player" style="margin: 2px" title="Clip" width="560" height="315"></iframe></div>`)
    const [element] = page.shown()
    expect(page.frame().nextElementSibling).toBe(element)
    expect(['src', 'class', 'style', 'title', 'width', 'height'].map((name) => element!.getAttribute(name))).toEqual([VIDEO, 'player', 'margin: 2px', 'Clip', '560', '315'])
    expect(page.frame().hasAttribute(FRAMED_MARK)).toBe(true)
    expect(page.css()).toMatch(new RegExp(`iframe\\[${FRAMED_MARK}\\][^}]*display: none`))
    expect(page.css()).toMatch(/width: 560px; height: 315px/)
  })

  it('is found when the page makes it later, and its element follows its attributes and its address', async () => {
    const page = await open('')
    const frame = page.document.createElement('iframe')
    frame.setAttribute('src', VIDEO)
    page.document.body.appendChild(frame)
    page.load(frame)
    await settle()
    const [element] = page.shown()
    frame.className = 'wide'
    frame.setAttribute('width', '100%')
    frame.setAttribute('src', 'https://video.test/embed/2')
    await settle()
    expect(page.shown()).toEqual([element])
    expect([element!.className, element!.getAttribute('src')]).toEqual(['wide', 'https://video.test/embed/2'])
    expect(page.css()).toMatch(/width: 100%; height: 150px/)
    frame.setAttribute('src', '/own.html')
    await settle()
    expect([page.shown(), frame.hasAttribute(FRAMED_MARK)]).toEqual([[], false])
  })

  it('takes its element along when it is moved and when it is removed', async () => {
    const page = await open(`<div id="a"><iframe src="${VIDEO}"></iframe></div><div id="b"></div>`)
    const frame = page.frame()
    const [element] = page.shown()
    const put = vi.spyOn(frame, 'after')
    frame.after(page.document.createElement('span'))
    put.mockClear()
    await settle()
    expect(put).not.toHaveBeenCalled()
    page.document.getElementById('b')!.appendChild(frame)
    await settle()
    expect([element!.parentElement?.id, frame.nextElementSibling]).toEqual(['b', element])
    frame.remove()
    await settle()
    expect(page.shown()).toEqual([])
  })

  it('of an origin the grant does not cover is left as it was, and the console names the entry once', async () => {
    const page = await open('<iframe src="https://other.test/a"></iframe><iframe src="https://other.test/b"></iframe>')
    expect([page.shown(), page.frame().hasAttribute(FRAMED_MARK)]).toEqual([[], false])
    expect(page.warn).toHaveBeenCalledTimes(1)
    expect(page.warn.mock.calls[0]![0]).toContain('Add "https://other.test" to capabilities.web.embed.origins in orivon.json.')
  })

  it('of any site is shown under *', async () => {
    const page = await open('<iframe src="https://anything.test/"></iframe>', { origins: ['*'] })
    expect(page.shown()).toHaveLength(1)
  })

  it.each([
    ['of the app\'s own site', '<iframe src="/own.html"></iframe>'],
    ['of a data: address', '<iframe src="data:text/html,x"></iframe>'],
    ['the shim made', `<iframe src="${VIDEO}" data-orivon-electron-window="2"></iframe>`],
    ['of a scheme the app serves', '<iframe src="https://served.test/"></iframe>'],
    ['the app lets run no script', `<iframe src="${VIDEO}" sandbox=""></iframe>`],
    ['with inline scripts alone', '<iframe srcdoc="<script>1</script><script src=\'/own.js\'></script>"></iframe>']
  ])('is never taken for one %s', async (_what, html) => {
    const page = await open(html, { origins: ['*'], deps: { served: (url) => url.hostname === 'served.test' } })
    expect([page.shown(), page.frame().hasAttribute(FRAMED_MARK), page.warn.mock.calls.length]).toEqual([[], false, 0])
  })

  it('is shown for a srcdoc that loads scripts of covered sites, as a data: page', async () => {
    const inline = '<blockquote>x</blockquote><script async src="https://video.test/widgets.js"></script>'
    const page = await open(`<iframe srcdoc='${inline}'></iframe>`)
    expect(page.shown()[0]?.getAttribute('src')).toBe(`data:text/html;charset=utf-8,${encodeURIComponent(inline)}`)
  })

  it('is not shown for a srcdoc with a script of a site the grant does not cover', async () => {
    const page = await open('<iframe srcdoc=\'<script src="https://video.test/a.js"></script><script src="https://other.test/b.js"></script>\'></iframe>')
    expect(page.shown()).toEqual([])
    expect(page.warn.mock.calls[0]![0]).toContain('"https://other.test"')
  })

  it('hears load when the shown page has loaded, and not for the frame the policy blocked', async () => {
    const page = await open(`<iframe src="${VIDEO}"></iframe>`)
    const heard = vi.fn()
    page.frame().addEventListener('load', heard)
    page.load(page.frame())
    expect(heard).not.toHaveBeenCalled()
    page.made[page.made.length - 1]!.says('did-finish-load')
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('that is not shown hears the load it had before the grant was read', async () => {
    let answer = (_manifest: object): void => {}
    const page = await open('<iframe src="https://other.test/"></iframe>', { deps: { orivon: { app: { manifest: async () => await new Promise((resolve) => { answer = resolve }) } } as unknown as Orivon } })
    const heard = vi.fn()
    page.frame().addEventListener('load', heard)
    page.load(page.frame())
    expect(heard).not.toHaveBeenCalled()
    answer({ capabilities: {} })
    await settle()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('is left alone where the browser gives no <webview>', async () => {
    const page = await open(`<iframe src="${VIDEO}"></iframe>`, { webview: false })
    const heard = vi.fn()
    page.frame().addEventListener('load', heard)
    page.load(page.frame())
    await settle()
    expect([page.document.querySelector('webview'), page.frame().hasAttribute(FRAMED_MARK), page.warn.mock.calls.length, heard.mock.calls.length]).toEqual([null, false, 0, 1])
    expect(page.manifest).not.toHaveBeenCalled()
  })

  it('costs a page with no frame no observer, and a page with frames one', async () => {
    const page = await open('<p></p>')
    page.document.body.appendChild(page.document.createElement('div'))
    await settle()
    expect([page.observers.mock.calls.length, page.manifest.mock.calls.length]).toEqual([0, 0])
    for (const src of [VIDEO, VIDEO]) {
      const frame = page.document.createElement('iframe')
      frame.setAttribute('src', src)
      page.document.body.appendChild(frame)
      page.load(frame)
    }
    await settle()
    expect([page.observers.mock.calls.length, page.manifest.mock.calls.length, page.shown().length]).toEqual([1, 1, 2])
  })

  it('puts a window the shown page asks for to the window\'s handler', async () => {
    const page = await open(`<iframe src="${VIDEO}"></iframe>`)
    const asked = vi.fn()
    keepBrowserOpen(page.view, asked)
    expect(page.popups).toHaveLength(1)
    page.made[page.made.length - 1]!.dispatchEvent(new page.view.CustomEvent('orivon-popup', { detail: { url: 'https://video.test/watch', frameName: '' } }) as unknown as Event)
    expect(asked).toHaveBeenCalledWith('https://video.test/watch', '_blank', 'noopener')
  })
})

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'main.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}
const main = (action: string): string => `(() => {
  const { app, BrowserWindow } = ${RUNTIME_GLOBAL}.runtime.require('electron')
  app.whenReady().then(() => {
    const window = new BrowserWindow()
    window.webContents.setWindowOpenHandler((details) => { log('asked ' + details.url); return { action: '${action}' } })
    window.loadFile('main.html')
  })
})()`

describe('a frame of another site in the window of a built app', () => {
  it.each([['deny', 0], ['allow', 1]])('is shown, and its window is put to setWindowOpenHandler (%s)', async (action, opened) => {
    const app: Site = { config: CONFIG, log: [], pages: [], files: { 'orivon-electron/main.js': main(action) } }
    const made: GuestElement[] = []
    const open = vi.fn()
    const tab = await openTab(app, `<!doctype html><html><head></head><body><iframe src="${VIDEO}"></iframe></body></html>`, (held) => {
      Object.assign(held.view, { open })
      guestElement(held, made)
      const { app: own } = held.global.orivon as unknown as { app: { manifest: () => Promise<Record<string, unknown>> } }
      const { manifest } = own
      own.manifest = async () => ({ ...await manifest(), capabilities: { web: { embed: { origins: ['https://video.test'] } } } })
    })
    closing.push(async () => { await tab.close() })
    await until('the shown page', () => tab.document.querySelector(`webview[${EMBED_MARK}]`) !== null)
    const element = tab.document.querySelector(`webview[${EMBED_MARK}]`)!
    element.dispatchEvent(new tab.view.CustomEvent('orivon-popup', { detail: { url: 'https://video.test/watch', frameName: '' } }))
    expect(app.log).toContain('asked https://video.test/watch')
    expect(open).toHaveBeenCalledTimes(opened)
  })
})
