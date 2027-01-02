// A window's page that is another site's: a `<webview>`, which the Web3site's `web.embed` grant lets it show. The page
// has no Node and no preload; what a `webContents` reads of it is answered off the element.

import { refuse } from './errors.js'
import { proxyRefusal } from './proxy-page.js'
import { watchShown } from './proxy-shown.js'
import type { PageHost, RealmGlobal } from './seams.js'
import { hearShown, type ShownListener } from './shown-events.js'
import { APP_ADDRESS } from './window-load.js'
import { OWN_TARGETS, openOutside } from './window-open.js'
import type { Orivon } from '../contracts/capability-api.js'

interface WebviewLike extends HTMLElement {
  loadURL?: (url: string) => Promise<void>
  getURL?: () => string
  getTitle?: () => string
  executeJavaScript?: (code: string) => Promise<unknown>
  stop?: () => void
  insertCSS?: (css: string) => Promise<string>
  removeInsertedCSS?: (key: string) => Promise<void>
  reload?: () => void
}

export interface ShownPage {
  readonly element: HTMLElement
  readonly global: RealmGlobal
  readonly host: PageHost
  /** Absent where the page is made anew to reload it. */
  reload? (): void
  style? (css: string): () => void
  /** Calls `listener` with each event the element tells of (`shown-events.ts`). */
  listen? (listener: ShownListener): void
  /** Called as the page is taken away. */
  gone? (): void
}

/** The `<webview>` elements made here to show a page in: known by what they are, never by an attribute that markup can carry. */
export const shimWebviews = new WeakSet<Element>()

/** Whether `origin` is one the grant lists: exactly, `*`, or a `*.` pattern of a `localhost` name. */
export function listed (origins: readonly string[], origin: string): boolean {
  return origins.some((entry) => entry === '*' || entry === origin ||
    (entry.includes('*.') && new RegExp(`^${entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^./:]+')}$`).test(origin)))
}

export async function refuseUnlisted (orivon: Orivon, address: string): Promise<void> {
  const origin = new URL(address).origin
  const origins = (await orivon.app.manifest()).capabilities.web?.embed?.origins ?? []
  if (listed(origins, origin)) return
  throw refuse('webContents.loadURL', 'desktop-shell',
    `the window cannot load '${address}': it is a page of another site, which the app shows only under the web.embed grant. ` +
    `Add "${origin}" to capabilities.web.embed.origins in orivon.json.`)
}

/** What an element says of where its page goes, after the fact. */
export const MOVES = ['did-start-navigation', 'will-navigate', 'did-redirect-navigation', 'did-navigate']

/** Tells `element` that its page failed to load at `address`, as one a proxy refuses does. */
export function sayProxyFailed (realm: RealmGlobal, element: HTMLElement, address: string): void {
  const Made = (realm as { Event?: typeof Event }).Event ?? Event
  element.dispatchEvent(Object.assign(new Made('did-fail-load'), { errorCode: -130, errorDescription: 'ERR_PROXY_CONNECTION_FAILED', validatedURL: address, isMainFrame: true }))
}

/**
 * Puts a `<webview>` of `address` in the tab, styled by `lay` and placed by `put`; `popup` hears the windows the page asks for. With the
 * `session` it is shown in, it is taken down once that session has a proxy for where it is: as `setProxy` resolves, or
 * as it is heard to have moved there, by when the browser has sent that move's first request.
 */
export function openShownPage (tab: RealmGlobal, address: string, lay: (element: HTMLElement) => void, session?: unknown, put?: (element: HTMLElement) => void): ShownPage {
  const document = tab.document as Document
  const element = document.createElement('webview') as WebviewLike
  // Where the browser gave the page no such element, one of that name loads nothing and says nothing.
  if (typeof element.loadURL !== 'function') {
    throw refuse('webContents.loadURL', 'desktop-shell',
      `the window cannot load '${address}': it is a page of another site, shown in a <webview>, and this page has none that loads.`)
  }
  shimWebviews.add(element)
  lay(element)
  // Until its first `dom-ready` a `<webview>` throws from every method.
  let answers = false
  element.addEventListener('dom-ready', () => { answers = true }, { once: true })
  const once = async (type: string): Promise<void> => await new Promise<void>((resolve, reject) => {
    element.addEventListener(type, () => { resolve() }, { once: true })
    element.addEventListener('did-fail-load', (event) => {
      const failed = event as Event & { isMainFrame?: boolean, errorCode?: number, errorDescription?: string }
      // -3 is a navigation another one replaced.
      if (failed.isMainFrame !== false && failed.errorCode !== -3) reject(new Error(`${failed.errorDescription ?? 'ERR_FAILED'} (${String(failed.errorCode)}) loading '${address}'`))
    })
  })
  const ready = once('dom-ready')
  const loaded = once('did-finish-load')
  ready.catch(() => {})
  loaded.catch(() => {})
  // The element answers only once it is ready.
  const current = (): string => { try { return (answers ? element.getURL?.() : undefined) || address } catch { return address } }
  const at = (): URL => new URL(current())
  const global = {
    [APP_ADDRESS]: (href: string) => href,
    location: {
      get href () { return at().href },
      get pathname () { return at().pathname },
      get search () { return at().search },
      get hash () { return at().hash }
    },
    document: { get title () { return answers ? element.getTitle?.() ?? '' : '' } },
    eval: async (code: string) => { await ready; return await element.executeJavaScript?.(code) },
    open: (address: unknown) => openOutside(tab, address),
    focus: () => { element.focus() },
    // The tab hears no pointer in the page: a press there gives the element the keyboard, which it does hear.
    addEventListener: (type: string, listener: (event: object) => void) => { if (type === 'pointerdown') element.addEventListener('focus', () => { listener({ composedPath: () => [] }) }) }
  } as unknown as RealmGlobal
  element.addEventListener('orivon-popup', (event) => {
    const asked = (event as CustomEvent<{ url: string, frameName: string }>).detail
    const name = OWN_TARGETS.has(asked.frameName.toLowerCase()) ? '' : asked.frameName
    ;(global as unknown as { open: (...args: unknown[]) => unknown }).open(asked.url, name || '_blank')
  })
  element.setAttribute('src', address)
  if (put === undefined) document.documentElement.appendChild(element)
  else put(element)
  let unwatch = (): void => {}
  if (session !== undefined) {
    const takeDown = (at: string): void => {
      if (!element.isConnected || proxyRefusal(session, at) === undefined) return
      unwatch()
      try { if (answers) element.stop?.() } catch { /* an element that answers no longer */ }
      answers = false
      sayProxyFailed(tab, element, at)
      element.remove()
    }
    unwatch = watchShown(session, () => { takeDown(current()) })
    for (const name of MOVES) {
      element.addEventListener(name, (event) => {
        const moved = event as Event & { url?: string, isMainFrame?: boolean }
        if (moved.isMainFrame !== false && typeof moved.url === 'string') takeDown(moved.url)
      })
    }
  }
  return {
    gone: () => { unwatch() },
    element,
    global,
    host: {
      held: false,
      release: () => {},
      whenDomReady: async () => { await ready },
      whenPainted: async () => { await ready },
      whenLoaded: async () => { await loaded },
      paint: () => {},
      showError: (error) => { console.error(error) }
    },
    listen: (listener) => { hearShown(element, listener) },
    reload: () => { if (answers) element.reload?.() },
    style: (css) => {
      const key = ready.then(async () => await element.insertCSS?.(css))
      key.catch(() => {})
      return () => { void key.then(async (made) => { if (made !== undefined) await element.removeInsertedCSS?.(made) }).catch(() => {}) }
    }
  }
}
