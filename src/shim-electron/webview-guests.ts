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
import { openShownPage } from './shown-page.js'
import { otherSite } from './tab-page.js'
import type { WebContents } from './web-contents.js'
import { clipPath, inTab, meet, pageScale, type TagBox } from './webview-box.js'
import { TAG_EVENTS, TAG_SAID } from './webview-events.js'
import { installTags, type TagGuest, type TagParams, type Tags } from './webview-tag.js'
import { arrivedAddress, electronEvent, type PageSeat } from './window-load.js'
import type { Area } from './window-stack.js'

/** The attribute of the element that holds a guest, its value the id of its `webContents`. */
export const GUEST_MARK = 'data-orivon-electron-guest'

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
  /** A new `webContents` over `seat`, with the next id, in the session `preferences` name; `popups` is `false` for one that opens none. */
  readonly contents: (seat: PageSeat, preferences: Preferences, popups: boolean) => WebContents
  readonly seat: (guest: GuestSeat) => PageSeat
  /** Where the page of `host` stands in the tab. */
  readonly area: (host: WebContents) => Area | undefined
  /** The page of `host` has the focus, in a guest of it. */
  readonly focused: (host: WebContents) => void
  /** The bundle the build made of the preload script at `path`; throws, naming it, where it made none. */
  readonly preload: (path: string) => BundleRef
  /** Has `contents` run `bundles` before its page's scripts, in the place of the window's own preload. */
  readonly preloadWith: (contents: WebContents, bundles: readonly BundleRef[]) => void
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
      if (shown?.loadURL !== undefined && otherSite(deps.tab, address)) return shown.loadURL(address, options)
      return (Object.getPrototypeOf(contents) as Members).loadURL?.call(contents, address, options)
    }
  }

  const attach = (host: WebContents, realm: RealmGlobal, native: HTMLElement | undefined, params: TagParams, tell: (name: string, details: object) => void): TagGuest | undefined => {
    params.src = appAddress(host, realm, String(params.src ?? ''))
    if (typeof params.preload === 'string' && params.preload !== '') params.preload = appAddress(host, realm, params.preload)
    const preferences = guestPreferences(params, hosts.get(host) ?? {})
    const asked = electronEvent()
    try { host.emit('will-attach-webview', asked, preferences, params) } catch (error) { deps.report(error) }
    if (asked.defaultPrevented) return undefined

    let element: HTMLElement | undefined
    /** `true` once the browser's element answers its methods. */
    let ready = false
    /** `true` once the element was told of the load that opened it. */
    let begun = false
    let gone = false
    let place: { box: TagBox, last: string } | undefined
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
      if (made.nodeName === 'WEBVIEW') follow(made)
      if (place !== undefined) place.last = ''
      lay()
    }
    const closed = (): void => { if (!gone) tell('close', {}) }

    const seat = native === undefined ? deps.seat({ contents: () => contents, preferences, framed, closed }) : overElement(deps.tab, native, framed)
    const contents = deps.contents(seat, preferences, popups)
    dress(contents, host, popups, () => element, () => ready)
    if (typeof params.useragent === 'string' && params.useragent !== '') contents.setUserAgent(params.useragent)
    if (typeof preferences.preload === 'string') {
      let bundles: BundleRef[] = []
      try { bundles = [deps.preload(preferences.preload)] } catch (error) { deps.report(error) }
      deps.preloadWith(contents, bundles)
    } else deps.preloadWith(contents, [])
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
    } else (native as unknown as { getWebContentsId: () => number }).getWebContentsId = () => contents.id

    const close = (): void => {
      if (gone) return
      gone = true
      guests.delete(contents)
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
    /** The elements it is to show nothing in, with the `partition` the page gave each. */
    const kept = new Map<Element, string | null>()
    /** Those just put back in the document here, which their page did not move. */
    const back = new WeakSet<Element>()
    let tags: Tags | undefined
    let stopped = false
    const srcOf = (tag: Element): string => { try { return new URL(tag.getAttribute('src') ?? '', document.baseURI).href } catch { return tag.getAttribute('src') ?? '' } }
    /** Whether the shim made `tag`, to show a page in. */
    const ours = (tag: Element): boolean => Array.from(tag.attributes).some(({ name }) => name.startsWith('data-orivon-electron-'))
    /** Puts `tag` in its place anew, changed by `change` while it is out: the browser reads its attributes as it goes in. */
    const again = (tag: HTMLElement, change: () => void): void => {
      const { parentNode, nextSibling } = tag
      if (parentNode === null) return
      back.add(tag)
      tag.remove()
      change()
      parentNode.insertBefore(tag, nextSibling)
    }
    /** An element whose partition has no name shows nothing in Electron, whatever its address; and its address cannot be taken off it. */
    const withhold = (tag: HTMLElement): void => {
      if (!kept.has(tag)) kept.set(tag, tag.getAttribute('partition'))
      again(tag, () => { tag.removeAttribute('partition'); tag.setAttribute('partition', 'persist:') })
    }
    const native = (tag: HTMLElement): boolean => {
      if (ours(tag)) return true
      if (back.delete(tag) || live.has(tag)) return !kept.has(tag) || !taken.has(tag)
      if (!tag.isConnected || !tag.hasAttribute('src')) return true
      if (kept.has(tag)) {
        withhold(tag)
        return !taken.has(tag)
      }
      const src = srcOf(tag)
      if (!allowed) {
        withhold(tag)
        return true
      }
      if (!otherSite(realm, src) || typeof (tag as { loadURL?: unknown }).loadURL !== 'function') {
        taken.add(tag)
        withhold(tag)
        return false
      }
      const params: TagParams = { ...Object.fromEntries(Array.from(tag.attributes, ({ name, value }) => [name, value === '' ? true : value])), src }
      const guest = attach(host, realm, tag, params, () => {})
      if (guest === undefined) withhold(tag)
      else {
        live.set(tag, guest)
        // One that was there before its page was let go has begun already, and what it said then is gone.
        if (starting || params.src !== src) again(tag, () => { if (params.src !== src) tag.setAttribute('src', String(params.src)) })
      }
      return true
    }
    const taken = new WeakSet<Element>()
    let starting = false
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
      tags = installTags(realm, { attach: (_tag, params, tell) => attach(host, realm, undefined, params, tell), native, partition: (tag) => kept.get(tag) ?? null, report: deps.report })
      starting = false
      leaving.observe(document, { childList: true, subtree: true })
    }
    // The browser defines its element as the document is parsed, which a held page is told of only when it is let go.
    const defined = (): boolean => typeof (document.createElement('webview') as { loadURL?: unknown }).loadURL === 'function'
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
