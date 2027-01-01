// A view's empty page at another site's https origin is a context of `orivon.web` where the site holds `web.contexts`
// for it, and a frame with an origin of its own where it does not. The context here is a stand-in that runs the script
// with this realm's `eval`, and refuses as a context does.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Manifest } from '../../contracts/manifest.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { openIsolatedFrames, startFittedRuntime } from './support/isolated-frame.js'
import { pageOrivon, PAGE_MANIFEST } from './support/real-page.js'
import { VIEW_MARK } from '../view-frame.js'
import { proxyOn } from './support/proxied-session.js'
import { hasShown, sweepShown } from '../proxy-shown.js'
import { isEmptyDocument } from '../context-page.js'
import type { ElectronModule } from '../runtime.js'

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

const EMPTY = 'data:text/html,<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>'
const BASE = { baseURLForDataURL: 'https://www.youtube.com/' }

interface Context { readonly origin: string, readonly options: unknown, readonly ran: string[], closed: boolean, end: () => void }

/** How long the stand-in takes to close, as the browser's teardown does; and what was open as each context opened. */
const CLOSES_IN = 15

async function tab (granted: 'granted' | 'declared' | 'none' = 'granted'): Promise<{ electron: ElectronModule, contexts: Context[], held: HeldPage }> {
  const held = await openPage({ html: '<!doctype html><html><head><title>Tab</title></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  const contexts: Context[] = []
  const manifest: Manifest = granted === 'none' ? PAGE_MANIFEST : { ...PAGE_MANIFEST, capabilities: { web: { contexts: ['https://www.youtube.com'] } } }
  let running = false
  const web = {
    openContext: async (origin: string, options: unknown) => {
      if (granted === 'declared') throw Object.assign(new Error('web.context is not granted'), { code: 'denied' })
      if (contexts.filter((context) => !context.closed).length >= 2) throw Object.assign(new Error('limit'), { code: 'limit' })
      let settle = (): void => {}
      const closed = new Promise<void>((resolve) => { settle = resolve })
      const context: Context & { openAtOpen?: number } = { origin, options, ran: [], closed: false, end: () => { context.closed = true; settle() } }
      context.openAtOpen = contexts.filter((other) => !other.closed).length
      contexts.push(context)
      return {
        origin,
        closed,
        evaluate: async (script: string) => {
          if (context.closed) throw Object.assign(new Error('the context is closed'), { code: 'closed' })
          if (running) throw Object.assign(new Error('another evaluate on this context is still running'), { code: 'limit' })
          running = true
          context.ran.push(script)
          try {
            return (await (0, eval)(script)) ?? null
          } catch (error) {
            throw Object.assign(new Error((error as Error).message), { code: 'invalid' })
          } finally { running = false }
        },
        close: async () => {
          await new Promise((resolve) => setTimeout(resolve, CLOSES_IN))
          context.end()
        }
      }
    }
  }
  Object.assign(held.global, { orivon: { ...pageOrivon(manifest), web }, reportError: () => {} })
  openIsolatedFrames(held, pages)
  return { held, contexts, electron: startFittedRuntime(held).require('electron') as ElectronModule }
}

const frameOf = (held: HeldPage, id: number): Element | null => held.document.querySelector(`iframe[${VIEW_MARK}="${String(id)}"]`)

describe('a view\'s empty page at another site\'s origin', () => {
  it('is a context at that origin, which runs executeJavaScript, and a close closes it', async () => {
    const { electron, contexts, held } = await tab()
    const view = new electron.WebContentsView({ webPreferences: { session: electron.session.fromPartition('potoken', { cache: false }) } })
    const { webContents } = view
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    webContents.setAudioMuted(true)
    view.setBounds({ x: 0, y: 0, width: 1920, height: 1080 })
    webContents.debugger.attach()
    await webContents.loadURL(EMPTY, BASE)
    await webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080 })
    expect(contexts.map((context) => [context.origin, context.options])).toEqual([['https://www.youtube.com', { width: 1920, height: 1080 }]])
    expect(frameOf(held, webContents.id)).toBe(null)
    expect(webContents.getURL()).toBe(EMPTY)
    await expect(webContents.executeJavaScript('Promise.resolve(6 * 7)')).resolves.toBe(42)
    await expect(webContents.executeJavaScript('Promise.reject(new Error("no"))')).rejects.toThrow(/^no$/)
    // Two at once, which a context would refuse.
    await expect(Promise.all([webContents.executeJavaScript('new Promise((r) => setTimeout(r, 5, 1))'), webContents.executeJavaScript('2')])).resolves.toEqual([1, 2])
    await expect(webContents.insertCSS('a {}')).rejects.toThrow('web.contexts')
    webContents.close()
    await new Promise((resolve) => setTimeout(resolve, CLOSES_IN * 2))
    expect(contexts[0]?.closed).toBe(true)
    expect(webContents.isDestroyed()).toBe(true)
  })

  it('closes the context of the page before at a new load, and on a view closed before it loaded', async () => {
    const { electron, contexts } = await tab()
    const view = new electron.WebContentsView()
    await view.webContents.loadURL(EMPTY, BASE)
    await view.webContents.loadURL(EMPTY, BASE)
    expect(contexts.map((context) => context.closed)).toEqual([true, false])
    // The one before is closed by the time the next opens, against the limit of how many may be at once.
    expect(contexts.map((context) => (context as { openAtOpen?: number }).openAtOpen)).toEqual([0, 0])
    await view.webContents.loadURL('about:blank')
    await new Promise((resolve) => setTimeout(resolve, CLOSES_IN * 2))
    expect(contexts.map((context) => context.closed)).toEqual([true, true])

    const early = new electron.WebContentsView()
    const loading = early.webContents.loadURL(EMPTY, BASE)
    early.webContents.close()
    await expect(loading).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, CLOSES_IN * 3))
    expect(contexts.every((context) => context.closed)).toBe(true)
  })

  it('tells main that a context ended by itself, as a renderer that is gone', async () => {
    const { electron, contexts } = await tab()
    const view = new electron.WebContentsView()
    await view.webContents.loadURL(EMPTY, BASE)
    const told: string[] = []
    view.webContents.on('render-process-gone', () => { told.push('contents') })
    electron.app.on('render-process-gone', () => { told.push('app') })
    expect(view.webContents.isCrashed()).toBe(false)
    contexts[0]?.end()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect([view.webContents.isCrashed(), told]).toEqual([true, ['contents', 'app']])
  })

  it('closes a context whose session takes a proxy', async () => {
    const { electron, contexts } = await tab()
    const session = electron.session.fromPartition('later')
    const view = new electron.WebContentsView({ webPreferences: { session } })
    await view.webContents.loadURL(EMPTY, BASE)
    proxyOn(session)
    sweepShown(session)
    await new Promise((resolve) => setTimeout(resolve, CLOSES_IN * 2))
    expect([contexts[0]?.closed, view.webContents.isCrashed()]).toEqual([true, true])
    // It is no page of another site, which `clearData` would warn it keeps.
    expect(hasShown(session)).toBe(false)
  })

  it('is a frame for a third view while two contexts are open, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron, contexts, held } = await tab()
    const views = [new electron.WebContentsView(), new electron.WebContentsView(), new electron.WebContentsView()] as const
    for (const view of views) await view.webContents.loadURL(EMPTY, BASE)
    expect(contexts).toHaveLength(2)
    expect(frameOf(held, views[2].webContents.id)).not.toBe(null)
    expect(warn.mock.calls.flat().join()).toContain('no more contexts may be open')
    warn.mockRestore()
  })

  it.each([
    ['a webRequest listener', (session: ReturnType<ElectronModule['session']['fromPartition']>) => { session.webRequest.onBeforeRequest((_details: unknown, callback: (answer: object) => void) => { callback({ cancel: true }) }) }],
    ['a user agent', (session: ReturnType<ElectronModule['session']['fromPartition']>) => { session.setUserAgent('agent/1') }]
  ])('says once that a context takes nothing of %s of its session', async (_what, set) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron } = await tab()
    const session = electron.session.fromPartition('hooked')
    set(session)
    for (let at = 0; at < 2; at++) await new electron.WebContentsView({ webPreferences: { session } }).webContents.loadURL(EMPTY, BASE)
    expect(warn.mock.calls.flat().filter((line) => String(line).includes('do not reach'))).toHaveLength(1)
    warn.mockRestore()
  })

  it('says that a declared grant the person did not give leaves the page a frame', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron } = await tab('declared')
    await new electron.WebContentsView().webContents.loadURL(EMPTY, BASE)
    expect(warn.mock.calls.flat().join()).toContain('is not held')
    warn.mockRestore()
  })

  it.each([
    ['the site lists no web.contexts', 'none', EMPTY, BASE, false],
    ['the grant is not held', 'declared', EMPTY, BASE, false],
    ['the page has a body of its own', 'granted', 'data:text/html,<body><p>hi</p></body>', BASE, false],
    ['the page has a script', 'granted', 'data:text/html,<script></script>', BASE, false],
    ['the base is not the origin\'s root', 'granted', EMPTY, { baseURLForDataURL: 'https://www.youtube.com/embed/' }, false],
    ['the origin is not https', 'granted', EMPTY, { baseURLForDataURL: 'http://www.youtube.com/' }, false],
    ['the session has a proxy', 'granted', EMPTY, BASE, true]
  ] as const)('stays a frame with an origin of its own where %s', async (_why, granted, address, options, proxy) => {
    const { electron, contexts, held } = await tab(granted)
    const session = electron.session.fromPartition('p')
    if (proxy) proxyOn(session)
    const view = new electron.WebContentsView({ webPreferences: { session } })
    await view.webContents.loadURL(address, options)
    expect(contexts).toEqual([])
    expect(frameOf(held, view.webContents.id)?.getAttribute('sandbox')).toMatch(/allow-scripts/)
  })

  it('counts as empty only a document that would lose nothing', async () => {
    const { held } = await tab()
    const empty = (html: string): boolean => isEmptyDocument(held.global, html)
    expect(['', '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title></title></head><body>\n </body></html>', '<!-- c -->'].map(empty)).toEqual([true, true, true])
    expect(['<body onload="x()">', '<title>t</title>', 'text', '<link rel="icon" href="a">', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">', '<div></div>', '<body id="app">', '<head><meta charset="utf-8" http-equiv="refresh" content="0">'].map(empty))
      .toEqual([false, false, false, false, false, false, false, false])
  })
})
