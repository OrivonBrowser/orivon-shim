// The guests of the `<webview>` elements the app's pages have, and the `webContents` main has of each.
//
// A guest is a page of the tab as a window's is (`tab-page.ts`): another site's in the browser's own `<webview>`, under
// the `web.embed` grant, a page of the app's own in a frame, a `data:` address apart. It is laid over the element that
// asked for it, where that is in its page (`webview-box.ts`), and stacked with the window: over its page, under the views
// the app put on it, under every window above. What the page draws over the element is cut out of the guest.
//
// In the tab's own document the browser gives the element itself, and a guest of another site stays the browser's: main
// has a `webContents` over the page's element. Any other guest there is shown as in a framed page.
//
// As in Electron, a page has guests only where its `webPreferences` say `webviewTag: true`, main is asked first
// (`will-attach-webview`, which may refuse the guest or change what it gets), a guest is never given more than the page
// that holds it, and its windows are refused unless the element says `allowpopups`.

import type { BundleRef } from './boot-contract.js'
import type { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { CLIP_ATTRIBUTE, PLACE_ATTRIBUTE, layFrame } from './frame-box.js'
import { FRAME_MARK } from './hidden-frame.js'
import type { RealmGlobal } from './seams.js'
import { proxyRefusal } from './proxy-page.js'
import { watchShown } from './proxy-shown.js'
import { MOVES, openShownPage, sayProxyFailed, shimWebviews } from './shown-page.js'
import { otherSite } from './tab-page.js'
import type { WebContents } from './web-contents.js'
import { clipPath, inTab, meet, pageScale, type TagBox } from './webview-box.js'
import { TAG_EVENTS, TAG_SAID } from './webview-events.js'
import { RELAY_MARK, TAG_METHODS, installTags, reflecting, type TagGuest, type TagParams, type Tags, type View } from './webview-tag.js'
import { arrivedAddress, electronEvent, type PageSeat } from './window-load.js'
import type { Area } from './window-stack.js'

/** The attribute of the element that holds a guest, its value the id of its `webContents`. */
export const GUEST_MARK = 'data-orivon-electron-guest'
/** What the attributes of the shim's own elements in the tab begin with. */

export type Preferences = Readonly<Record<string, unknown>>

/** What the seat of a guest's page is made with. */
export interface GuestSeat {
  readonly contents: () => WebContents
  readonly preferences: Preferences
  /** Called with each element made to hold the page, and with `undefined` as it goes. */
  readonly framed: (element: HTMLElement | undefined) => void
  readonly closed: () => void
}

export interface GuestDeps {
  readonly tab: RealmGlobal
  /** The session `preferences` name, read before a guest is made. */
  readonly session: (preferences: Preferences) => unknown
  /** A new `webContents` over `seat`, with the next id, in the session `preferences` name; `popups` is `false` for one that opens none. */
  readonly contents: (seat: PageSeat, preferences: Preferences, popups: boolean) => WebContents
  readonly seat: (guest: GuestSeat) => PageSeat
  /** Where the page of `host` stands in the tab. */
  readonly area: (host: WebContents) => Area | undefined
  /** The page of `host` has the focus, in a guest of it. */
  readonly focused: (host: WebContents) => void
  /** The bundle the build made of the preload script at `path`; throws, naming it, where it made none. */
  readonly preload: (path: string) => BundleRef
  /** Has `contents` run `bundles` before its page's scripts, in the place of the window's own preload; `bare` scripts have nothing of Node and no `orivon`. */
  readonly preloadWith: (contents: WebContents, bundles: readonly BundleRef[], bare: boolean) => void
  readonly created: (contents: WebContents) => void
  readonly report: (error: unknown) => void
}

export interface Guests {
  /** Keeps the `webPreferences` of a page that may hold the element. */
  readonly host: (contents: WebContents, preferences: Preferences | null | undefined) => void
  /** The page of `contents` is in `realm`, none of its scripts having run. */
  readonly join: (realm: RealmGlobal, contents: WebContents) => void
  /** The `webContents` of the guests there are. */
  readonly contents: () => readonly WebContents[]
}

/** What the browser's own element does that a `webContents` here has no document to do it on. */
const ELEMENT_DOES = 'canGoBack canGoForward canGoToOffset clearHistory goBack goForward goToIndex goToOffset reload reloadIgnoringCache stop findInPage ' +
  'stopFindInPage undo redo cut copy paste pasteAndMatchStyle delete selectAll unselect replace replaceMisspelling adjustSelection centerSelection ' +
  'scrollToTop scrollToBottom insertText sendInputEvent isAudioMuted setAudioMuted isCurrentlyAudible isCrashed isWaitingForResponse getUserAgent ' +
  'setUserAgent getZoomFactor getZoomLevel setZoomFactor setZoomLevel setVisualZoomLevelLimits capturePage printToPDF'

type Members = Record<string, ((...args: any[]) => any) | undefined>

/** The `webPreferences` a guest is asked for with, as Electron makes them of the element's attributes and of the page that holds it. */
export function guestPreferences (params: TagParams, host: Preferences): Record<string, unknown> {
  const said: Record<string, unknown> = {}
  for (const part of String(params.webpreferences ?? '').split(',')) {
    const [name = '', value] = part.split('=').map((each) => each.trim())
    if (name === '') continue
    said[name] = value === undefined || value === 'yes' || value === '1' || value === 'true' ? true : value === 'no' || value === '0' || value === 'false' ? false : value
  }
  const given: Record<string, unknown> = {
    nodeIntegration: params.nodeintegration === true,
    nodeIntegrationInSubFrames: params.nodeintegrationinsubframes === true,
    plugins: params.plugins === true,
    disablePopups: params.allowpopups !== true,
    webSecurity: params.disablewebsecurity !== true,
    enableBlinkFeatures: params.enableblinkfeatures,
    disableBlinkFeatures: params.disableblinkfeatures,
    partition: params.partition,
    ...said
  }
  if (typeof params.preload === 'string' && params.preload !== '') {
    given.preload = /^file:/i.test(params.preload) ? decodeURIComponent(new URL(params.preload).pathname) : params.preload
  }
  // A guest is held to what its page is held to, whatever its element says.
  const held: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['contextIsolation', true, true], ['javascript', false, true], ['nodeIntegration', false, false], ['sandbox', true, true], ['nodeIntegrationInSubFrames', false, false]
  ]
  for (const [name, value, otherwise] of held) if ((host[name] ?? otherwise) === value) given[name] = value
  return given
}

export function createGuests (deps: GuestDeps): Guests {
  const hosts = new WeakMap<WebContents, Preferences>()
  const pages = new Map<WebContents, Tags>()
  const guests = new Set<WebContents>()

  /** `src` of the page of `host` as the app knows the address: a page has the site's, and main the app's. */
  const appAddress = (host: WebContents, realm: RealmGlobal, src: string): string => {
    const here = realm.location
    let at: URL
    try { at = new URL(src) } catch { return src }
    if (here === undefined || at.origin === 'null' || at.origin !== (deps.tab.location as { origin?: string } | undefined)?.origin) return src
    return arrivedAddress(host.getURL(), here.href, at)
  }

  /** What a guest's `webContents` has that a window's does not. */
  const dress = (contents: WebContents, host: WebContents, popups: boolean, element: () => HTMLElement | undefined, ready: () => boolean): void => {
    const members = contents as unknown as Members
    members.getType = () => 'webview'
    Object.defineProperty(contents, 'hostWebContents', { configurable: true, enumerable: true, value: host })
    // As in Electron, a page that may open no window has none asked about.
    if (!popups) members.setWindowOpenHandler = () => {}
    const own = (): Members | undefined => {
      const at = element()
      return at?.nodeName === 'WEBVIEW' && ready() ? at as unknown as Members : undefined
    }
    for (const name of ELEMENT_DOES.split(' ')) {
      members[name] = (...args: unknown[]) => {
        const shown = own()
        if (typeof shown?.[name] === 'function') return shown[name]?.(...args)
        const found = (Object.getPrototypeOf(contents) as Members)[name]
        return found?.apply(contents, args)
      }
    }
    // The browser's element goes to another page of the web itself, which keeps its history.
    members.loadURL = (url: string, options?: unknown) => {
      const shown = own()
      const address = String(url)
      const proxied = otherSite(deps.tab, address) ? proxyRefusal((contents as { session?: unknown }).session, address) : undefined
      if (proxied !== undefined) return Promise.reject(proxied)
      if (shown?.loadURL !== undefined && otherSite(deps.tab, address)) return shown.loadURL(address, options)
      return (Object.getPrototypeOf(contents) as Members).loadURL?.call(contents, address, options)
    }
  }

  const attach = (host: WebContents, realm: RealmGlobal, native: HTMLElement | undefined, params: TagParams, tell: (name: string, details: object) => void): TagGuest | undefined => {
    params.src = appAddress(host, realm, String(params.src ?? ''))
    if (typeof params.preload === 'string' && params.preload !== '') params.preload = appAddress(host, realm, params.preload)
    const preferences = guestPreferences(params, hosts.get(host) ?? {})
    const asked = electronEvent()
    // A handler that throws has not said yes.
    try { host.emit('will-attach-webview', asked, preferences, params) } catch (error) {
      deps.report(error)
      return undefined
    }
    if (asked.defaultPrevented) return undefined
    // The browser would load another site around the session's proxy. Refused before anything is made: the browser's own element must not be written to.
    const address = String(params.src ?? '')
    if (otherSite(deps.tab, address) && proxyRefusal(deps.session(preferences), address) !== undefined) {
      tell('did-fail-load', { errorCode: -130, errorDescription: 'ERR_PROXY_CONNECTION_FAILED', validatedURL: address, isMainFrame: true })
      return undefined
    }
    let element: HTMLElement | undefined
    /** `true` once the browser's element answers its methods. */
    let ready = false
    /** `true` once the element was told of the load that opened it. */
    let begun = false
    let gone = false
    let place: { box: TagBox, last: string } | undefined
    let unlisted = (): void => {}
    const popups = preferences.disablePopups !== true

    const lay = (): void => {
      if (element === undefined || native !== undefined || place === undefined) return
      const { box } = place
      const area = deps.area(host)
      const { place: at, clip, inert } = placeOf(box, area, pageScale(realm as unknown as Window & typeof globalThis))
      const now = `${at ?? ''}|${clip ?? ''}|${String(inert)}`
      if (now === place.last && element.hasAttribute(GUEST_MARK) && element.hasAttribute('aria-hidden') === (at === undefined)) return
      place.last = now
      for (const [name, value] of [[PLACE_ATTRIBUTE, at], [CLIP_ATTRIBUTE, clip]] as const) {
        if (value === undefined) element.removeAttribute(name)
        else element.setAttribute(name, value)
      }
      element.toggleAttribute('inert', inert)
      if (at === undefined) element.setAttribute('aria-hidden', 'true')
      else element.removeAttribute('aria-hidden')
      element.setAttribute('tabindex', at === undefined ? '-1' : '0')
      element.setAttribute(GUEST_MARK, String(contents.id))
      layFrame(element)
    }

    /** Has the page's element say what the browser's own says. */
    const follow = (made: HTMLElement): void => {
      ready = false
      made.addEventListener('dom-ready', () => { ready = true })
      made.addEventListener('focus', () => { deps.focused(host) })
      if (native !== undefined) return
      for (const name of TAG_EVENTS) {
        made.addEventListener(name, (event) => {
          if (name === 'did-start-loading' && begun) { begun = false; return }
          tell(name, { ...event })
        })
      }
    }

    const framed = (made: HTMLElement | undefined): void => {
      element = made
      if (made === undefined) return
      // A guest is not a window's page, and what reads the frames of the tab knows it by its own mark.
      made.removeAttribute(FRAME_MARK)
      if (native === undefined) made.setAttribute(GUEST_MARK, String(contents.id))
      if (made.nodeName === 'WEBVIEW') follow(made)
      if (place !== undefined) place.last = ''
      lay()
    }
    const closed = (): void => { if (!gone) tell('close', {}) }

    const seat = native === undefined ? deps.seat({ contents: () => contents, preferences, framed, closed }) : overElement(deps.tab, native, framed)
    const contents = deps.contents(seat, preferences, popups)
    dress(contents, host, popups, () => element, () => ready)
    if (typeof params.useragent === 'string' && params.useragent !== '') contents.setUserAgent(params.useragent)
    let bundles: BundleRef[] = []
    if (typeof preferences.preload === 'string') {
      try { bundles = [deps.preload(preferences.preload)] } catch (error) { deps.report(error) }
    }
    deps.preloadWith(contents, bundles, preferences.nodeIntegration !== true || preferences.contextIsolation !== false)
    guests.add(contents)
    deps.created(contents)

    if (native === undefined) {
      const emitter = contents as unknown as EventEmitter
      for (const [name, read] of Object.entries(TAG_SAID)) {
        emitter.on(name, (event: object, ...args: unknown[]) => {
          const theirs = element?.nodeName === 'WEBVIEW'
          // The browser's element says its own; until it is there, that the load began or failed is all there is to say.
          if (theirs || otherSite(deps.tab, contents.getURL())) {
            if (theirs || !['did-start-loading', 'did-stop-loading', 'did-fail-load'].includes(name)) return
            begun = name === 'did-start-loading'
          }
          for (const [said, details] of read(event as Record<string, unknown>, args)) tell(said, details)
        })
      }
      emitter.on('focus', () => { if (element?.nodeName !== 'WEBVIEW') deps.focused(host) })
    } else unlisted = renumber(native, contents.id)

    const close = (): void => {
      if (gone) return
      gone = true
      guests.delete(contents)
      unlisted()
      contents.close()
      tell('destroyed', {})
    }
    // The element has its guest once this returns, and main has its listeners once it has heard of it.
    queueMicrotask(() => {
      if (gone) return
      try { host.emit('did-attach-webview', electronEvent(), contents) } catch (error) { deps.report(error) }
      if (native === undefined) tell('did-attach', {})
      const { src, httpreferrer } = params
      void contents.loadURL(String(src), httpreferrer === undefined ? undefined : { httpReferrer: httpreferrer }).catch(() => {})
    })
    return {
      contents,
      close,
      place: (box) => {
        place = { box, last: place?.last ?? '' }
        lay()
      },
      focus: () => {
        element?.focus()
        ;(element as Partial<HTMLIFrameElement> | undefined)?.contentWindow?.focus()
      }
    }
  }

  const join = (realm: RealmGlobal, host: WebContents): void => {
    pages.get(host)?.stop()
    pages.delete(host)
    const shown = realm === deps.tab
    const tags = hosts.get(host)?.webviewTag === true
    if (!shown && !tags) return
    const installed = shown ? joinTab(realm, host, tags) : installTags(realm, { attach: (_tag, params, tell) => attach(host, realm, undefined, params, tell), report: deps.report })
    if (installed === undefined) return
    pages.set(host, installed)
    const stop = (): void => {
      installed.stop()
      if (pages.get(host) === installed) pages.delete(host)
    }
    if (!shown) (realm as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', stop)
    host.once('destroyed', stop)
  }

  /** The tab's own page, whose elements are the browser's: one with a guest of another site stays so, and any other is kept from the browser. */
  const joinTab = (realm: RealmGlobal, host: WebContents, allowed: boolean): Tags | undefined => {
    const document = realm.document as Document | undefined
    const Observer = (realm as { MutationObserver?: typeof MutationObserver }).MutationObserver
    if (document?.documentElement == null || Observer === undefined) return undefined
    /** The elements the browser shows a guest in. */
    const live = new Map<HTMLElement, TagGuest>()
    /** The elements the browser is to show nothing in, with the `partition` the page gave each. */
    const quiet = new Map<Element, string | null>()
    /** Those whose guest is a page of the app's own. */
    const taken = new WeakSet<Element>()
    /** Those just put back in the document here, which their page did not move. */
    const back = new WeakSet<Element>()
    /** Those main was asked about in this turn. */
    const asked = new Set<Element>()
    let tags: Tags | undefined
    let starting = false
    let stopped = false
    const srcOf = (tag: Element): string => { try { return new URL(tag.getAttribute('src') ?? '', document.baseURI).href } catch { return tag.getAttribute('src') ?? '' } }
    /** Puts `tag` in its place anew, changed by `change` while it is out: the browser reads its attributes as it goes in. */
    const again = (tag: HTMLElement, change: () => void): void => {
      const { parentNode, nextSibling } = tag
      if (parentNode === null) { change(); return }
      back.add(tag)
      tag.remove()
      change()
      parentNode.insertBefore(tag, nextSibling)
    }
    /** Has the browser show nothing in `tag`, which its page does not see: an element whose partition has no name has no guest in Electron, whatever its address. */
    const quieten = (tag: HTMLElement, defined: boolean): void => {
      if (quiet.has(tag)) return
      const element = Object.getPrototypeOf(tag) as HTMLElement
      quiet.set(tag, tag.getAttribute('partition'))
      const mine = (name: unknown): boolean => quiet.has(tag) && String(name).toLowerCase() === 'partition'
      Object.assign(tag, {
        getAttribute: (name: string) => mine(name) ? quiet.get(tag) ?? null : element.getAttribute.call(tag, name),
        hasAttribute: (name: string) => mine(name) ? quiet.get(tag) != null : element.hasAttribute.call(tag, name),
        setAttribute: (name: string, value: string) => {
          if (mine(name)) { quiet.set(tag, String(value)); return }
          // One the shim makes to show a page in is not the page's: the browser forgets as it leaves the document that it was to show nothing.
          if (quiet.has(tag) && !tag.isConnected && shimWebviews.has(tag)) {
            document.documentElement.appendChild(tag)
            tag.remove()
            wake(tag)
          }
          element.setAttribute.call(tag, name, value)
        },
        removeAttribute: (name: string) => { if (mine(name)) quiet.set(tag, null); else element.removeAttribute.call(tag, name) }
      })
      const mute = (): void => { element.removeAttribute.call(tag, 'partition'); element.setAttribute.call(tag, 'partition', 'persist:') }
      if (defined) again(tag, mute)
      else mute()
    }
    /** The browser may show a guest in `tag`, of the partition the page gave it. */
    const wake = (tag: HTMLElement): void => {
      const partition = quiet.get(tag)
      if (partition === undefined) return
      quiet.delete(tag)
      tag.removeAttribute('partition')
      if (partition !== null) tag.setAttribute('partition', partition)
    }
    const native = (tag: HTMLElement): boolean => {
      if (shimWebviews.has(tag)) return true
      if (back.delete(tag) || live.has(tag) || asked.has(tag)) return !taken.has(tag)
      if (!tag.isConnected || !tag.hasAttribute('src')) return true
      const src = srcOf(tag)
      const own = !otherSite(realm, src) || typeof (tag as { loadURL?: unknown }).loadURL !== 'function'
      if (!allowed || own) {
        quieten(tag, true)
        if (allowed) taken.add(tag)
        return !allowed
      }
      asked.add(tag)
      queueMicrotask(() => { asked.delete(tag) })
      const params: TagParams = { ...Object.fromEntries(tag.getAttributeNames().filter((name) => tag.hasAttribute(name)).map((name) => {
        const value = tag.getAttribute(name) ?? ''
        return [name, value === '' ? true : value]
      })), src }
      let guest: TagGuest | undefined
      // What cannot be judged is refused: the browser's own element has begun a guest it would otherwise keep.
      try { guest = attach(host, realm, tag, params, () => {}) } catch (error) { deps.report(error) }
      if (guest === undefined) {
        quieten(tag, true)
        return true
      }
      live.set(tag, guest)
      // One that was there before its page was let go has begun already, and what it said then is gone.
      if (starting || quiet.has(tag) || params.src !== src) {
        again(tag, () => {
          wake(tag)
          if (params.src !== src) tag.setAttribute('src', String(params.src))
        })
      }
      hold(tag, guest)
      return true
    }
    /** A proxy set since the guest was shown: its element, which the browser loads itself, is sent to no other site. */
    const hold = (tag: HTMLElement, guest: TagGuest): void => {
      const session = (): unknown => (guest.contents as { session?: unknown }).session
      const refused = (address: unknown): Error | undefined => {
        if (!live.has(tag)) return undefined
        let href: string
        try { href = new URL(String(address), document.baseURI).href } catch { return undefined }
        return otherSite(realm, href) ? proxyRefusal(session(), href) : undefined
      }
      const unwatch = watchShown(session(), () => {
        let at = srcOf(tag)
        try { at = (tag as unknown as { getURL?: () => string }).getURL?.() || at } catch { /* not ready: it is where it was sent */ }
        if (!live.has(tag)) unwatch()
        else takeDown(at)
      })
      /** Ends the guest where the proxy takes `at`, leaving the element with nothing, as one refused from the start. */
      const takeDown = (at: string): void => {
        if (refused(at) === undefined) return
        live.delete(tag)
        unwatch()
        try { (tag as unknown as { stop?: () => void }).stop?.() } catch { /* not ready: there is nothing to stop */ }
        sayProxyFailed(realm, tag, at)
        quieten(tag, true)
        guest.close()
      }
      for (const name of MOVES) {
        tag.addEventListener(name, (event) => {
          const moved = event as Event & { url?: string, isMainFrame?: boolean }
          if (moved.isMainFrame !== false && typeof moved.url === 'string') takeDown(moved.url)
        })
      }
      const element = tag as unknown as { loadURL: (url: unknown, options?: unknown) => Promise<void> }
      const load = element.loadURL
      const set = tag.setAttribute
      Object.assign(tag, {
        loadURL: (url: unknown, options?: unknown) => {
          const error = refused(url)
          return error === undefined ? load.call(tag, url, options) : Promise.reject(error)
        },
        setAttribute: (name: string, value: string) => {
          if (String(name).toLowerCase() !== 'src' || refused(value) === undefined) set.call(tag, name, value)
        }
      })
      // The browser's own element defines its `src` for good, and its setter goes through `setAttribute`, the one above.
      if (Object.getOwnPropertyDescriptor(tag, 'src')?.configurable === false) return
      Object.defineProperty(tag, 'src', { configurable: true, enumerable: true, get: () => srcOf(tag), set: (value: unknown) => { tag.setAttribute('src', String(value)) } })
    }
    const leaving = new Observer(() => {
      for (const [tag, guest] of live) {
        if (tag.isConnected) continue
        live.delete(tag)
        guest.close()
      }
    })
    const begin = (): void => {
      document.removeEventListener('readystatechange', wait)
      if (stopped) return
      starting = true
      tags = installTags(realm, { attach: (_tag, params, tell) => attach(host, realm, undefined, params, tell), native, report: deps.report })
      starting = false
      leaving.observe(document, { childList: true, subtree: true })
    }
    const createElement = document.createElement
    let Undefined: typeof HTMLElement | undefined
    // The browser defines its element as the document is parsed, which a held page is told of only when it is let go.
    const defined = (): boolean => typeof (createElement.call(document, 'webview') as { loadURL?: unknown }).loadURL === 'function'
    // Main is asked before the browser has begun anything, but for an element that `innerHTML` made.
    if (!defined()) for (const tag of Array.from(document.querySelectorAll<HTMLElement>('webview'))) quieten(tag, false)
    document.createElement = function (this: Document, ...args: Parameters<Document['createElement']>) {
      const made = createElement.apply(this, args)
      if (made.nodeName !== 'WEBVIEW' || stopped) return made
      // One made before the browser defines its own would lose what its page sets on it by name.
      if (typeof (made as { loadURL?: unknown }).loadURL !== 'function') Object.setPrototypeOf(made, (Undefined ??= reflecting(realm as unknown as View)).prototype)
      quieten(made, false)
      return made
    } as Document['createElement']
    const wait = (): void => { if (defined() || document.readyState === 'complete') begin() }
    if (defined()) begin()
    else document.addEventListener('readystatechange', wait)
    return {
      stop: () => {
        stopped = true
        document.removeEventListener('readystatechange', wait)
        leaving.disconnect()
        tags?.stop()
        for (const guest of live.values()) guest.close()
      }
    }
  }

  return {
    host: (contents, preferences) => { hosts.set(contents, preferences ?? {}) },
    join,
    contents: () => [...guests]
  }
}

/**
 * Has the browser's own `element` answer `id`, by which main finds the guest here. The browser's methods find it by the
 * browser's number, which each reads off the element as it begins; and the browser's word of a window or a download the
 * guest asks for goes to the `<webview>` of the document that answers that number, which is one out of the page's sight
 * that passes it on. Returns what takes that one away.
 */
function renumber (element: HTMLElement, id: number): () => void {
  const members = element as unknown as Members
  const theirs = Object.getPrototypeOf(element) as Members
  let inside = false
  members.getWebContentsId = () => inside ? theirs.getWebContentsId?.call(element) : id
  for (const name of TAG_METHODS) {
    const method = theirs[name]
    if (method === undefined) continue
    members[name] = (...args: unknown[]) => {
      const outer = inside
      inside = true
      try { return method.apply(element, args) } finally { inside = outer }
    }
  }
  const document = element.ownerDocument
  const holder = document.createElement('div')
  holder.setAttribute(RELAY_MARK, '')
  holder.style.display = 'none'
  const relay = document.createElementNS('http://www.w3.org/1999/xhtml', 'webview') as HTMLElement
  ;(relay as unknown as Members).getWebContentsId = () => theirs.getWebContentsId?.call(element)
  for (const name of ['orivon-popup', 'orivon-download']) {
    relay.addEventListener(name, (event) => {
      event.stopPropagation()
      const { CustomEvent } = document.defaultView as Window & typeof globalThis
      element.dispatchEvent(new CustomEvent(name, { detail: (event as CustomEvent<unknown>).detail, bubbles: true, composed: true }))
    })
  }
  holder.attachShadow({ mode: 'open' }).appendChild(relay)
  document.documentElement.appendChild(holder)
  return () => { holder.remove() }
}

/** Where a guest lies in the tab: the value of its place, what is cut off it, and whether a modal window keeps it from input. */
function placeOf (box: TagBox, area: Area | undefined, scale: number): { readonly place: string | undefined, readonly clip: string | undefined, readonly inert: boolean } {
  if (area === undefined || !area.shown || !box.shown) return { place: undefined, clip: undefined, inert: false }
  const whole = inTab(box, area, scale)
  const visible = meet(inTab(box.visible, area, scale), area)
  if (visible.width === 0 || visible.height === 0) return { place: undefined, clip: undefined, inert: false }
  return {
    place: [whole.x, whole.y, whole.width, whole.height, area.z, area.opacity * box.opacity, box.through ? 1 : 0].join(','),
    clip: clipPath(whole, visible, box.covers.map((cover) => inTab(cover, area, scale)), 1),
    inert: area.inert
  }
}

/** The seat of a guest the browser shows in the page's own `element`. */
function overElement (tab: RealmGlobal, element: HTMLElement, framed: (element: HTMLElement) => void): PageSeat {
  framed(element)
  // The page is read as any other site's (`shown-page.ts`), over the element that is there already.
  const document = { createElement: () => element, documentElement: { appendChild: () => element } }
  const shown = openShownPage({ location: tab.location, document } as unknown as RealmGlobal, element.getAttribute('src') ?? '', () => {})
  const ready = Promise.resolve(shown.host)
  return {
    foreign: true,
    realm: () => shown.global,
    host: () => shown.host,
    whenHost: () => ready,
    window: () => undefined,
    accept: () => {},
    route: () => { throw refuse('webContents.loadURL', 'desktop-shell', 'this page of a <webview> cannot be shown yet: its element has not answered.') },
    reload: () => { shown.reload?.() },
    style: (css) => shown.style?.(css),
    onShown: (listener) => { shown.listen?.(listener) },
    close: () => {}
  }
}
