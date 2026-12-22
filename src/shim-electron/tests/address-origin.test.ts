// Which address of a window goes which way (the table of README.md): a document whose bytes are another site's, one a
// handler of http or https makes, and one of a `data:` address are never given a frame of the app's own origin. What a
// browser then keeps apart is measured in one; here, which element each load makes, and what its page can be asked.

import { afterEach, describe, expect, it } from 'vitest'
import { markOtherSite } from '../answer-source.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames, type IsolatedFrames } from './support/isolated-frame.js'

const opened: HeldPage[] = []
afterEach(async () => { for (const each of opened.splice(0)) await each.close() })

const MAIN = `(() => {
  const { app, BrowserWindow, protocol } = ${RUNTIME_GLOBAL}.runtime.require('electron')
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
  app.whenReady().then(async () => {
    for (const scheme of ['app', 'http']) protocol.handle(scheme, answerOf)
    const win = window.win = new BrowserWindow()
    for (const name of ['did-navigate', 'did-fail-load', 'page-title-updated']) win.webContents.on(name, (event, ...rest) => log(name + ' ' + rest[0]))
    await win.loadURL(first).then(() => log('loaded ' + win.webContents.getURL()), (error) => log('failed ' + error.message))
  })
})()`

/** `element` with the methods of Electron's `<webview>`, which throw until its first `dom-ready`. */
function guest (element: HTMLElement): HTMLElement {
  let ready = false
  element.addEventListener('dom-ready', () => { ready = true })
  const method = <T>(answer: (...args: string[]) => T) => (...args: string[]): T => {
    if (!ready) throw new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.')
    return answer(...args)
  }
  return Object.assign(element, {
    loadURL: method(async () => {}),
    getURL: method(() => element.getAttribute('src')),
    getTitle: method(() => 'theirs'),
    executeJavaScript: method(async (code) => `ran ${code}`),
    insertCSS: method(async () => 'key')
  })
}

/** The app whose first window loads `first`, its schemes answered by `answer`, allowed to show the sites `embed` names, in a tab whose browser defines `<webview>` as Electron does, at the first `readystatechange` that does not read `loading`, unless `live` is false. */
async function load (first: string, answer: (request: Request) => Response, embed?: readonly string[], live = true): Promise<{ tab: HeldPage, log: string[], frames: IsolatedFrames, settled: () => Promise<void> }> {
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': MAIN }, log: [], pages: opened }
  let frames: IsolatedFrames | undefined
  const tab = await openTab(site, '<!doctype html><html><head></head><body><script type="orivon/held" data-orivon-type="classic">log("the tab\'s own page")</script></body></html>', (held) => {
    Object.assign(held.view, { first, answerOf: answer })
    frames = openIsolatedFrames(held, opened)
    const createElement = held.document.createElement.bind(held.document) as (name: string) => HTMLElement
    let defined = false
    if (live) held.view.addEventListener('readystatechange', () => { defined ||= held.document.readyState !== 'loading' }, true)
    held.document.createElement = ((name: string) => name === 'webview' && defined ? guest(createElement(name)) : createElement(name)) as typeof held.document.createElement
    const { app } = held.global.orivon as unknown as { app: { manifest: () => Promise<Record<string, unknown>> } }
    const { manifest } = app
    if (embed === undefined) return
    // The answer comes from another process, so the window is waiting for its page by then.
    app.manifest = async () => {
      await new Promise((resolve) => { setTimeout(resolve, 20) })
      return { ...await manifest(), capabilities: { web: { embed: { origins: embed } } } }
    }
  })
  return { tab, log: site.log, frames: frames as IsolatedFrames, settled: async () => { await until('the load', () => site.log.some((line) => /^(loaded|failed) /.test(line))) } }
}

const html = (text: string): Response => new Response(text, { headers: { 'content-type': 'text/html' } })
/** What another site answered at `address`, as the shim's client gives it to a handler. */
const theirs = (address: string) => (): Response => {
  const answer = html('<title>theirs</title>')
  markOtherSite(answer, address)
  return answer
}
const shown = (tab: HeldPage): Array<[string, string | null, boolean]> => [...tab.document.querySelectorAll('iframe, webview')]
  .map((element) => [element.localName, element.getAttribute('sandbox'), (element.getAttribute('src') ?? '').startsWith('blob:')])

describe('the address a window loads', () => {
  it.each([
    ['a data: address', 'data:text/html,<title>theirs</title><p>said</p>'],
    ['an http address a handler makes the page of', 'http://intercepted.test/index.html?a=1']
  ])('%s: a frame without the app\'s origin, which the webContents still runs code in, styles and reads', async (_name, address) => {
    const { tab, log, frames, settled } = await load(address, () => html('<title>theirs</title><p>said</p>'))
    await settled()
    expect(log).toEqual(expect.arrayContaining([`did-navigate ${address}`, 'page-title-updated theirs', `loaded ${address}`]))
    expect(shown(tab)).toEqual([['iframe', expect.stringMatching(/^allow-scripts (?!.*allow-same-origin)/), true]])
    expect(frames.opened).toHaveLength(1)
    const { webContents } = (tab.view as unknown as { win: { webContents: { executeJavaScript: (code: string) => Promise<unknown>, insertCSS: (css: string) => Promise<string>, getTitle: () => string } } }).win
    await expect(webContents.executeJavaScript('document.querySelector("p").textContent')).resolves.toBe('said')
    expect(webContents.getTitle()).toBe('theirs')
    await webContents.insertCSS('p { color: red }')
    const { document } = frames.opened[0] as HeldPage
    await until('the style', () => document.documentElement.outerHTML.includes('color: red') || ((document as { adoptedStyleSheets?: readonly unknown[] }).adoptedStyleSheets?.length ?? 0) > 0)
  })

  it.each([
    ['an http address whose handler gives back the site\'s own answer', 'http://other.test/page', 'http://other.test/page'],
    ['the app\'s scheme, whose handler gives back another site\'s answer', 'app://-/page', 'http://other.test/embed.html']
  ])('%s: the page of that site, under the web.embed grant, and refused by name without it', async (_name, address, site) => {
    const bare = await load(address, theirs(site))
    await bare.settled()
    expect(bare.log.find((line) => line.startsWith('failed'))).toContain('Add "http://other.test" to capabilities.web.embed.origins')
    expect(shown(bare.tab)).toEqual([])
    const granted = await load(address, theirs(site), ['http://other.test'])
    await until('the page of the site', () => shown(granted.tab).length > 0)
    expect(granted.tab.document.querySelector('webview')?.getAttribute('src')).toBe(site)
    expect(granted.tab.document.querySelector('iframe')).toBe(null)
    const { webContents } = (granted.tab.view as unknown as { win: { webContents: { executeJavaScript: (code: string) => Promise<unknown>, getTitle: () => string } } }).win
    const early = webContents.executeJavaScript('1')
    for (const type of ['dom-ready', 'did-finish-load']) granted.tab.document.querySelector('webview')?.dispatchEvent(new granted.tab.view.Event(type))
    await granted.settled()
    expect([granted.log.at(-1), webContents.getTitle(), await early]).toEqual([expect.stringMatching(/^loaded /), 'theirs', 'ran 1'])
  })

  it('the page of another site in a tab whose <webview> loads nothing: refused, and never waited for', async () => {
    const { tab, log, settled } = await load('http://other.test/page', theirs('http://other.test/page'), ['http://other.test'], false)
    await settled()
    expect(log.find((line) => line.startsWith('failed'))).toContain('this page has none that loads')
    expect(shown(tab)).toEqual([])
  })

  it('the app\'s own page of its scheme: a frame of the app\'s origin', async () => {
    const { tab } = await load('app://-/own.html', () => html('<title>own</title>'))
    await until('the frame', () => shown(tab).length > 0)
    expect(shown(tab)[0]?.[1]).toBe(null)
  })

  it('what an isolated page asks of its window: a window it opens is the app\'s to allow, and a link takes the window there', async () => {
    const { tab, log, frames, settled } = await load('data:text/html,<a href="http://intercepted.test/next">next</a>', () => html('<title>next</title>'))
    await settled()
    const asked: string[] = []
    const { webContents } = (tab.view as unknown as { win: InstanceType<ReturnType<typeof electronOf>['BrowserWindow']> }).win
    webContents.setWindowOpenHandler((details: { url: string }) => { asked.push(details.url); return { action: 'deny' } })
    const { view, document } = frames.opened[0] as HeldPage
    expect(view.open('http://other.test/popup')).toBe(null)
    await until('the window asked for', () => asked.length > 0)
    expect(asked).toEqual(['http://other.test/popup'])
    document.querySelector('a')?.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
    await until('the next page', () => log.includes('did-navigate http://intercepted.test/next'))
    expect(shown(tab)).toHaveLength(1)
    expect(frames.revoked).toHaveLength(1)
  })
})
