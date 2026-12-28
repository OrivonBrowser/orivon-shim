// A window's page in a frame of the tab, which can be given another document: the seat of a later window, and of the
// first window of an app with more than one page. The frame stays one element; a load navigates it, so the old page
// shows until the new one paints and the frame keeps the history that `goBack` walks. Each document's boot joins the
// app as its runtime script is evaluated (`browser-window.ts`, `adopt`), so a page that leaves by itself, through a
// link, `location.href`, `reload` or the history, arrives the same way.
//
// An address is one of: a listed page, by the path it ends with; `about:blank`, an empty frame; one no listed page has, of
// a scheme `protocol` serves, whose handler's document is written into a frame (`served-page.ts`); another site's, shown in
// a `<webview>` (`shown-page.ts`); a `data:` address of HTML, and a document a handler of `http` or `https` makes, in a frame
// with an origin of its own (`isolated-page.ts`). `answer-source.ts` has the rule that parts the app's own from the rest.

import { guardMessages } from './apart-messages.js'
import { writtenPage, type WrittenPage } from './document-starting.js'
import { refuse } from './errors.js'
import { FRAME_SIZE_ATTRIBUTE, layFrame, paintFrame, zoomFrame } from './frame-box.js'
import { FRAME_MARK, FRAME_SIZE, openHiddenFrame } from './hidden-frame.js'
import type { Emitter, FrameJoin, IpcSide, PageHost, RealmGlobal } from './seams.js'
import type { ShownListener } from './shown-events.js'
import { proxyRefusal } from './proxy-page.js'
import { sessionProxy } from './session.js'
import { openShownPage, refuseUnlisted, type ShownPage } from './shown-page.js'
import { openIsolatedPage, type IsolatedDocument } from './isolated-page.js'
import { mirrorPage } from './tab-mirror.js'
import type { SchemeTable } from './protocol.js'
import type { SystemPlace } from './window-system.js'
import { frameHost, readDataPage } from './view-frame.js'
import type { PostedForm, ServedDocument, ServedPages } from './served-page.js'
import { matchPage, type PageSeat, type PageWindow } from './window-load.js'
import type { Orivon } from '../contracts/capability-api.js'

/** What the frame's `allow` hands on of what the tab may do. */
const ALLOWED = 'camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; geolocation; autoplay; midi; serial; hid; usb; ' +
  'encrypted-media; picture-in-picture; screen-wake-lock'

export interface FramedSeatOptions {
  readonly tab: RealmGlobal
  readonly orivon: Orivon
  /** The window's id. */
  readonly id: number
  /** The first window's page covers the tab; a later window's is laid out at `size` and never painted. */
  readonly full: boolean
  /** `false` where the window's `webPreferences` say `javascript: false`. */
  readonly scripts?: (() => boolean) | undefined
  readonly size?: { readonly width?: unknown, readonly height?: unknown } | undefined
  /** The pages the build lists. */
  readonly pages: ReadonlyArray<{ readonly path: string }>
  /** The listed page an address that names none by its path stands for: the first window's own page, loaded as `app://-/` or from a developer's server. */
  readonly same?: ((address: string) => { readonly path: string } | undefined) | undefined
  readonly window: () => Emitter | undefined
  /** The session of a page that has no window: a `<webview>`'s guest. */
  readonly session?: (() => unknown) | undefined
  /** A window of the system for the listed page at `url`, where this window is to have one (`window-system.ts`). */
  readonly system?: ((url: string) => { readonly place: SystemPlace, readonly refused: () => void, readonly gone: () => void, readonly looked: () => void } | undefined) | undefined
  /** Called with each element made to hold a page, and with `undefined` as it goes. */
  readonly framed?: ((element: HTMLElement | undefined) => void) | undefined
  /** Has the documents of `element` join through `join`; `path` names the page expected there. Answers what forgets it. */
  readonly register: (element: object, path: () => string | undefined, join: (frame: FrameJoin) => void) => () => void
  /** A listed page that loaded and never joined. */
  readonly failed?: ((address: string) => void) | undefined
  /** The page was closed through its `webContents`. */
  readonly closed?: (() => void) | undefined
  /** The page is in another realm than before. */
  readonly moved?: (() => void) | undefined
  /** The schemes the app's `protocol` serves, where it has any. */
  readonly schemes?: (() => SchemeTable | undefined) | undefined
  /** Puts a document `protocol`'s handler serves in a frame. */
  readonly served?: ServedPages | undefined
  /** The address of the runtime script, which an isolated page starts with. */
  readonly runtime?: string | undefined
  /** The window's end of the message bus where its `webPreferences` give the page Node: what a `data:` page has of it. */
  readonly ipc?: (() => IpcSide | undefined) | undefined
  /** Gives a page of `origin` the way its requests take to other sites. */
  readonly network?: ((page: RealmGlobal, origin: string, allows: (url: URL, redirected: boolean) => boolean) => void) | undefined
  readonly report: (error: unknown) => void
}

type Target =
  | { readonly kind: 'listed', readonly path: string, readonly url: string }
  | { readonly kind: 'blank' }
  | { readonly kind: 'isolated', readonly page: IsolatedDocument }
  | { readonly kind: 'shown', readonly url: string }
  | { readonly kind: 'served', readonly url: string, readonly posted?: PostedForm | undefined }
  | { readonly kind: 'extension', readonly page: WrittenPage }

/** Resolves once the document of `realm` is parsed. */
const parsedDocument = async ({ document }: RealmGlobal): Promise<void> => {
  while (document?.readyState === 'loading') await new Promise<void>((resolve) => { document.addEventListener('readystatechange', () => { resolve() }, { once: true }) })
}
const parsed = (address: string): URL | undefined => { try { return new URL(address) } catch { return undefined } }
const bare = (address: string): string => address.replace(/#.*$/s, '')
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/

/** Whether `address` is a page of another site: not the tab's, and not a developer's own server. */
export function otherSite (tab: RealmGlobal, address: string): boolean {
  const url = parsed(address)
  if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:') || LOOPBACK.test(url.hostname)) return false
  return url.origin !== parsed(tab.location?.href ?? '')?.origin
}

/** The listed page `address` names: by its path, or, for the folder address of a scheme `protocol` serves (`app://-`), its `index.html`. */
export function listedPage<P extends { readonly path: string }> (address: string, pages: readonly P[], served: boolean): P | undefined {
  const page = matchPage(address, pages)
  if (page !== undefined || !served) return page
  const path = parsed(address)?.pathname ?? ''
  return path === '' || path.endsWith('/') ? matchPage(`${path.replace(/\/$/, '')}/index.html`, pages) : undefined
}

/** Whether `address` names a document rather than a page to load. */
export const written = (address: string): boolean => /^(about:blank([?#]|$)|data:)/i.test(address)

export function createFramedSeat (options: FramedSeatOptions): PageSeat {
  const { tab, full, report } = options
  let element: HTMLElement | undefined
  /** The window of the system the page is in, in the place of `element`. */
  let out: SystemPlace | undefined
  /** `true` once the page has been given a place: a window of the system is asked for with the first. */
  let placed = false
  let forget = (): void => {}
  let stopMirror = (): void => {}
  let shown: ShownPage | undefined
  let current: { global: RealmGlobal, host: PageHost } | undefined
  let target: Target | undefined
  /** `true` from a load of the app's until its document has joined: that document's going is not the page's own. */
  let expected = false
  let closed = false
  /** `true` once the target's unjoined document has been reported. */
  let told = false
  let zoom = 1
  let served: ServedDocument | undefined
  /** What the handler answered the document shown with, where one did. */
  let status: [number, string] | undefined
  /** `true` from a crash until a load makes a document again. */
  let dead = false
  let color: string | undefined
  let address = ''
  let settle = { resolve: (_host: PageHost): void => {}, reject: (_error: unknown): void => {} }
  let joined: Promise<PageHost>
  const moves: Array<() => void> = []
  const leaving: Array<(to?: string) => void> = []
  const heard: ShownListener[] = []

  const expectDocument = (): void => {
    current = undefined
    joined = new Promise<PageHost>((resolve, reject) => { settle = { resolve, reject } })
    joined.catch(() => {})
  }
  expectDocument()

  const moved = (): void => {
    for (const listener of moves) listener()
    options.moved?.()
  }

  /** The page's document is going without a load asking for it. */
  const left = (to?: string): void => {
    if (closed || expected) return
    stopMirror()
    expectDocument()
    for (const listener of leaving) listener(to)
  }

  const seated = (global: RealmGlobal, host: PageHost): void => {
    expected = false
    current = { global, host }
    if (shown === undefined) guardMessages(global)
    const place = out
    ;(global as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', () => {
      if (place === undefined) { left(); return }
      // A window the person closed goes too, and is not a page leaving: looked at once it has had time to go.
      const later = (tab as unknown as { setTimeout?: (run: () => void, ms: number) => unknown }).setTimeout
      later?.call(tab, () => { if (out === place && !place.closed && current?.host === host) left() }, 100)
    })
    if (full && element !== undefined) stopMirror = mirrorPage(tab, element, global)
    settle.resolve(host)
    moved()
    // After `moved`, so the listeners of `webContents` hear a navigation first and may refuse it.
    if (served !== undefined && element !== undefined) served.watch(element as HTMLIFrameElement, leave)
  }

  /** The served page goes to `url`: a navigation of its own, a form it posts, or a reload. */
  const leave = (url: string, posted?: PostedForm): void => {
    if (closed) return
    left(url)
    try { open(url, posted === undefined ? read(url) : { kind: 'served', url, posted }) } catch (error) { settle.reject(error) }
  }

  const contentWindow = (): (PageWindow & { location: Location }) | undefined =>
    (out?.window ?? (element as HTMLIFrameElement | undefined)?.contentWindow ?? undefined) as (PageWindow & { location: Location }) | undefined

  /** A document that has loaded with no boot of the app's in it. */
  const loaded = (): void => {
    // A served document is seated by the runtime its writing starts.
    if (closed || current !== undefined || shown !== undefined || target?.kind === 'served') return
    const frame = contentWindow()
    let href: string | undefined
    try { href = frame?.location.href } catch {}
    if (href === 'about:blank') return
    if (expected && target?.kind === 'listed') {
      if (told) return
      told = true
      options.failed?.(address)
      report(refuse('BrowserWindow.loadURL', 'desktop-shell',
        `window ${String(options.id)} loaded '${target.path}' in its frame, and the page did not join the app, so it never finishes loading. ` +
        `The page of ${full ? 'a' : 'a later'} window is a file of the Web3site that a build listed and fitted, as is a view's: it starts with the boot, which joins the app from the frame.`))
      return
    }
    // A page the app's own page went to, with no Node: it shows, as any document does.
    if (frame !== undefined && href !== undefined) seated(frame as unknown as RealmGlobal, frameHost(frame, report))
    else settle.resolve({ held: false, release: () => {}, whenDomReady: async () => {}, whenPainted: async () => {}, whenLoaded: async () => {}, paint: () => {}, showError: report })
  }

  const dress = (made: HTMLElement): void => {
    made.setAttribute(FRAME_MARK, String(options.id))
    const { width, height } = options.size ?? {}
    const whole = (value: unknown, otherwise: number): number => typeof value === 'number' && value > 0 ? Math.round(value) : otherwise
    made.setAttribute(FRAME_SIZE_ATTRIBUTE, full ? 'full' : `${String(whole(width, FRAME_SIZE.width))}x${String(whole(height, FRAME_SIZE.height))}`)
    if (zoom !== 1) zoomFrame(made, zoom)
    if (color !== undefined) paintFrame(made, color)
    options.framed?.(made)
  }

  const discard = (): void => {
    stopMirror()
    forget()
    shown?.gone?.()
    const open = out
    out = undefined
    open?.close()
    element?.remove()
    element = undefined
    shown = undefined
    options.framed?.(undefined)
  }

  const keep = (made: HTMLElement): void => {
    element = made
    forget = options.register(made, () => target?.kind === 'listed' ? target.path : undefined, ({ global, page }) => { seated(global, page) })
  }

  /**
   * Puts the listed page at `path` in a window of the system, where this window is to have one. A window the person
   * refused before it showed anything gives way to a frame, which the load goes on in.
   */
  /** The document a window of the system showed as its next one was asked for. */
  let before: unknown
  const openOut = (path: string): boolean => {
    const system = options.system?.(new URL(path, new URL('/', tab.location?.href ?? '')).href)
    if (system === undefined) return false
    const { place } = system
    out = place
    before = undefined
    let allowed = false
    forget = options.register(place.window, () => target?.kind === 'listed' ? target.path : undefined, ({ global, page, close }) => {
      // A later document of the same window: the page left without the tab having heard it.
      if (current !== undefined) left()
      place.join(close)
      seated(global, page)
    })
    place.watch(() => {
      system.looked()
      if (!place.closed && place.committed()) allowed = true
      // A document nothing joined from, which has no load event the tab could hear: one a load asked for, once the
      // document before it has gone, or one the page went to by itself.
      if (out === place && current === undefined && !place.closed && place.elsewhere() && (expected ? place.document() !== before : place.joined)) loaded()
      if (out !== place || !place.closed) return
      if (place.joined || allowed) { system.gone(); return }
      out = undefined
      forget()
      place.close()
      system.refused()
      // The page last asked for, which the load under way waits for.
      if (!closed) keep(addFrame(target?.kind === 'listed' ? target.path : path))
    })
    return true
  }

  const home = (): void => {
    const place = out
    if (place === undefined || closed || target?.kind !== 'listed') return
    left()
    out = undefined
    forget()
    place.close()
    keep(addFrame(target.path))
  }

  /** An iframe of the tab: at `path`, or empty. */
  const addFrame = (path: string | undefined, source?: string): HTMLIFrameElement => {
    const document = tab.document
    if (document?.documentElement == null) {
      throw refuse('BrowserWindow.loadURL', 'desktop-shell', `window ${String(options.id)} cannot load: a window's page runs in a frame of the tab's document, and this realm has no document.`)
    }
    let made: HTMLIFrameElement
    if (!full && path !== undefined) {
      made = openHiddenFrame(tab, { id: options.id, path, width: options.size?.width, height: options.size?.height })
      dress(made)
      made.addEventListener('load', loaded)
      return made
    }
    made = document.createElement('iframe')
    dress(made)
    layFrame(made)
    if (full) {
      made.setAttribute('allow', ALLOWED)
    } else {
      made.setAttribute('aria-hidden', 'true')
      made.setAttribute('tabindex', '-1')
    }
    made.addEventListener('load', loaded)
    if (path !== undefined) made.setAttribute('src', new URL(path, new URL('/', tab.location?.href ?? document.baseURI)).href)
    if (source !== undefined) made.setAttribute('src', source)
    document.documentElement.appendChild(made)
    return made
  }

  const read = (url: string, given?: unknown): Target => {
    if (written(url)) {
      if (/^about:/i.test(url)) return { kind: 'blank' }
      const page = readDataPage(url, given as { baseURLForDataURL?: unknown } | undefined)
      if (page === undefined) {
        throw refuse('webContents.loadURL', 'desktop-shell', `a window cannot load '${url.slice(0, 80)}': of data: addresses it shows HTML.`)
      }
      return { kind: 'isolated', page }
    }
    const extension = writtenPage(tab, url)
    if (extension !== undefined) return { kind: 'extension', page: extension }
    const at = parsed(url)
    const served = at !== undefined && options.schemes?.()?.handles(at) === true
    const page = listedPage(url, options.pages, served) ?? options.same?.(url)
    if (served && (otherSite(tab, url) || page === undefined)) return { kind: 'served', url }
    if (otherSite(tab, url)) return { kind: 'shown', url }
    if (page !== undefined) return { kind: 'listed', path: page.path, url }
    const paths = options.pages.map((listed) => listed.path).join(', ')
    throw refuse('BrowserWindow.loadURL', 'desktop-shell',
      `window ${String(options.id)} cannot load '${url}': ${paths === '' ? 'this app lists no pages' : `that is none of the pages this app lists (${paths})`}. A page is shown when the build lists it, in orivon.json.`)
  }

  /** A page that is not the app's own, in `page`'s element: nothing of the app's realm is in it. */
  const seatShown = (page: ShownPage): void => {
    shown = page
    element = page.element
    ;(page.global as { close?: () => void }).close = () => { (options.window() as { close?: () => void } | undefined)?.close?.() }
    seated(page.global, page.host)
  }

  /** The page of another site, under the `web.embed` grant. */
  const showSite = async (next: Target, url: string): Promise<void> => {
    await refuseUnlisted(options.orivon, url)
    // The browser gives the tab its `<webview>` once the document is parsed.
    await parsedDocument(tab)
    if (closed || target !== next) return
    // Asked here, not before the wait: a proxy set meanwhile covers this page too.
    const session = options.session?.() ?? (options.window() as { webContents?: { session?: unknown } } | undefined)?.webContents?.session
    const proxied = proxyRefusal(session, url)
    if (proxied !== undefined) throw proxied
    const page = openShownPage(tab, url, (made) => { dress(made); layFrame(made) }, session)
    page.listen?.((name, args) => { if (shown === page) for (const listener of heard) listener(name, args) })
    seatShown(page)
  }

  /** A document with an origin of its own; `ipc` for one that has `ipcRenderer`. */
  const showIsolated = (page: IsolatedDocument, ipc?: IpcSide): void => {
    seatShown(openIsolatedPage({
      tab,
      runtime: options.runtime,
      lay: (made) => {
        dress(made)
        layFrame(made)
        if (!full) for (const [name, value] of [['aria-hidden', 'true'], ['tabindex', '-1']] as const) made.setAttribute(name, value)
      },
      network: options.network,
      proxied: () => sessionProxy(options.session?.() ?? (options.window() as { webContents?: { session?: unknown } } | undefined)?.webContents?.session) !== undefined,
      schemes: options.schemes,
      go: leave,
      reload,
      ipc,
      report
    }, { ...page, scripts: page.scripts !== false && options.scripts?.() !== false }))
  }

  /** The handler's document, in a frame that first loads an empty document of its own (`served-page.ts`); one that is not the app's own, apart from it. */
  const writeServed = async (next: Target & { kind: 'served' }): Promise<void> => {
    const schemes = options.schemes?.()
    if (schemes === undefined || options.served === undefined) throw refuse('webContents.loadURL', 'desktop-shell', `no handler serves '${next.url}'.`)
    const document = await options.served.load(next.url, schemes, next.posted)
    if (closed || target !== next) return
    if (document.apart !== undefined) {
      if ('site' in document.apart) return await showSite(next, document.apart.site)
      status = [document.status, document.statusText]
      showIsolated(document.apart)
      return
    }
    const Blobs = tab as unknown as { Blob?: typeof Blob, URL?: typeof URL }
    const Url = Blobs.URL ?? URL
    const empty = Url.createObjectURL(new (Blobs.Blob ?? Blob)(['<!doctype html>'], { type: 'text/html' }))
    const made = addFrame(undefined, empty)
    keep(made)
    await new Promise<void>((resolve) => { made.addEventListener('load', () => { resolve() }, { once: true }) })
    Url.revokeObjectURL(empty)
    if (closed || target !== next) return
    served = document
    status = [document.status, document.statusText]
    await document.write(made)
  }

  const open = (url: string, next: Target): void => {
    dead = false
    address = url
    target = next
    // A served document's frame hears its own navigations: the app's next page gets a frame of its own.
    const wasServed = served !== undefined
    served = undefined
    status = undefined
    stopMirror()
    expectDocument()
    // This load's own promise: what fails late must not fail the load that has replaced it.
    const mine = settle
    expected = true
    told = false
    // The address's query and hash are given to the page while it is held (`window-load.ts`), so the frame's address is the page's path alone.
    if (next.kind === 'listed') {
      const first = !placed
      placed = true
      if ((element === undefined && out === undefined) || shown !== undefined || wasServed) {
        discard()
        if (!first || !openOut(next.path)) keep(addFrame(next.path))
      } else {
        before = out?.document()
        // `href`: of a window showing another site, it is what a page may still set.
        const location = contentWindow()?.location
        if (location !== undefined) location.href = new URL(next.path, new URL('/', tab.location?.href ?? '')).href
      }
      return
    }
    discard()
    if (next.kind === 'blank') {
      const made = addFrame(undefined)
      keep(made)
      const frame = made.contentWindow as unknown as PageWindow | null
      if (frame === null) throw refuse('webContents.loadURL', 'desktop-shell', 'the frame of this window has no page.')
      seated(frame as unknown as RealmGlobal, frameHost(frame, report))
      return
    }
    if (next.kind === 'isolated') {
      showIsolated(next.page, options.ipc?.())
      return
    }
    if (next.kind === 'extension') {
      const made = addFrame(undefined)
      keep(made)
      const frame = made.contentWindow as unknown as PageWindow | null
      if (frame === null) throw refuse('webContents.loadURL', 'desktop-shell', 'the frame of this window has no page to write.')
      void next.page.write(frame).then(() => { if (!closed && target === next) seated(frame as unknown as RealmGlobal, frameHost(frame, report)) })
        .catch((error: unknown) => { mine.reject(error) })
      return
    }
    if (next.kind === 'served') {
      void writeServed(next).catch((error: unknown) => { mine.reject(error) })
      return
    }
    void showSite(next, next.url).catch((error: unknown) => { mine.reject(error) })
  }

  const reload = (): void => {
    if (shown?.reload !== undefined) shown.reload()
    else if (target?.kind === 'served') leave(address)
    else if (target?.kind === 'isolated') {
      left()
      open(address, { ...target })
    } else if (target?.kind === 'blank' || target?.kind === 'extension') open(address, { ...target })
    else contentWindow()?.location.reload()
  }

  return {
    foreign: true,
    home,
    realm: () => current?.global,
    host: () => current?.host,
    whenHost: async () => await joined,
    window: options.window,
    accept: (url, given) => { open(url, read(url, given)) },
    renew: (url) => {
      try { open(url, read(url)) } catch (error) { settle.reject(error) }
    },
    route: (url, from) => {
      const to = parsed(url)
      if (dead) { read(url); return 'document' }
      if (to !== undefined && to.hash !== '' && bare(url) === bare(from)) return 'history'
      const was = parsed(from)
      // An address a handler answers is a document of its own, whatever its name.
      if (to !== undefined && options.schemes?.()?.handles(to) === true && listedPage(url, options.pages, true) === undefined) return 'document'
      // A route of a single page app: the same site, no file the build lists, and no file name at all.
      if (shown === undefined && to !== undefined && was !== undefined && !written(url) && matchPage(url, options.pages) === undefined &&
        options.same?.(url) === undefined && to.protocol === was.protocol && to.host === was.host && !to.pathname.slice(to.pathname.lastIndexOf('/') + 1).includes('.')) return 'history'
      read(url)
      return 'document'
    },
    reload,
    crash: () => {
      stopMirror()
      discard()
      expectDocument()
      dead = true
    },
    zoom: (factor) => {
      zoom = factor
      if (element !== undefined) zoomFrame(element, factor)
      else if (out !== undefined) current?.global.document?.documentElement?.style.setProperty('zoom', String(factor))
    },
    paint: (backgroundColor) => {
      color = backgroundColor
      if (element !== undefined) paintFrame(element, backgroundColor)
      current?.host.paint(backgroundColor)
    },
    style: (css) => shown?.style?.(css),
    answered: () => status,
    onShown: (listener) => { heard.push(listener) },
    onMove: (listener) => { moves.push(listener) },
    onLeave: (listener) => { leaving.push(listener) },
    close: () => {
      if (closed) return
      closed = true
      settle.reject(refuse('webContents.loadURL', 'invalid-usage', 'the window was closed before its page had loaded.'))
      current = undefined
      discard()
      options.closed?.()
    }
  }
}
