// A frame of another site in the app's tab. The site's policy frames no other site, so one whose origin `web.embed`
// covers stays in the document, not displayed, and a `<webview>` of its address stands beside it (`shown-page.ts`). A
// `srcdoc` that loads scripts of other sites is shown so too, as a `data:` page, since the policy stops those scripts.

import type { Orivon } from '../contracts/capability-api.js'
import { addStyle } from './insert-css.js'
import { proxyRefusal, warnOnce } from './proxy-page.js'
import { markOf, setMark } from './realm-mark.js'
import type { RealmGlobal } from './seams.js'
import { listed, openShownPage, type ShownPage } from './shown-page.js'
import { OWN_FRAMES } from './web-frame-main.js'

export interface SiteFrameDeps {
  readonly orivon: Orivon
  readonly session: () => unknown
  /** Whether a scheme the app serves takes `url`: its frame is the app's to answer. */
  readonly served: (url: URL) => boolean
  /** Puts the windows a shown page asks for to the window's own handler. */
  readonly opens: (page: RealmGlobal) => void
  readonly report: (error: unknown) => void
}

/** On a frame a `<webview>` stands for, and on that element. */
export const FRAMED_MARK = 'data-orivon-electron-framed'
export const EMBED_MARK = 'data-orivon-electron-embed'

const INSTALLED = Symbol('orivon.electron.siteFrames')
const COPIED = ['class', 'style', 'title', 'width', 'height', 'hidden']
const WATCHED = ['src', 'srcdoc', 'sandbox', 'referrerpolicy', ...COPIED]

interface Wanted { readonly address: string, readonly origins: readonly string[] }
interface Stand { readonly view: HTMLElement, readonly page: ShownPage, address: string }

/** A `width` or `height` attribute as the browser sizes a frame by it. */
const size = (value: string | null, otherwise: string): string => {
  const found = /^\s*(\d+(?:\.\d+)?)(%?)/.exec(value ?? '')
  return found === null ? otherwise : `${found[1]!}${found[2] === '%' ? '%' : 'px'}`
}

export function installSiteFrames (realm: RealmGlobal, deps: SiteFrameDeps): void {
  const view = realm as unknown as Window & typeof globalThis
  const document = view.document as Document | undefined
  if (document === undefined || view.MutationObserver === undefined || markOf(realm, INSTALLED) !== undefined) return
  setMark(realm, INSTALLED)

  const shown = new Map<Element, Stand>()
  const sizes = new Map<Element, { readonly rule: string, readonly remove: (() => void) | undefined }>()
  /** Frames that await the grant, and whether their source changed. */
  const pending = new Map<Element, boolean>()
  /** Frames whose `load` was kept from them while it was not yet known whose it is. */
  const unheard = new Set<Element>()
  const ours = new WeakSet<Event>()
  let origins: readonly string[] | undefined
  let asked = false
  let live: boolean | undefined
  let observer: MutationObserver | undefined
  let hides = false
  let made = 0

  /** Whether the browser gave this page a `<webview>`: it does under the grant alone, and defines it as the page is parsed. */
  const canShow = (): boolean => {
    if (live !== undefined) return live
    const can = typeof (document.createElement('webview') as { loadURL?: unknown }).loadURL === 'function'
    if (can || document.readyState === 'complete') live = can
    return can
  }

  /** `given` as an address of another site, where it is one. */
  const elsewhere = (given: string | null): URL | undefined => {
    if (given === null || given === '') return undefined
    let url: URL
    try { url = new URL(given, document.baseURI) } catch { return undefined }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin === realm.location?.origin || deps.served(url)) return undefined
    return url
  }

  /** What a `<webview>` would show for `frame`, and the origins the grant must cover for it. */
  const wanted = (frame: Element): Wanted | undefined => {
    if (!frame.matches(OWN_FRAMES)) return undefined
    // A frame the app lets run no script is not given a page that runs them.
    const sandbox = frame.getAttribute('sandbox')
    if (sandbox !== null && !sandbox.toLowerCase().split(/\s+/).includes('allow-scripts')) return undefined
    const inline = frame.getAttribute('srcdoc')
    if (inline === null) {
      const url = elsewhere(frame.getAttribute('src'))
      return url === undefined ? undefined : { address: url.href, origins: [url.origin] }
    }
    const scripts = Array.from(new view.DOMParser().parseFromString(inline, 'text/html').querySelectorAll('script[src]'))
    const found = scripts.flatMap((script) => elsewhere(script.getAttribute('src'))?.origin ?? [])
    return found.length === 0 ? undefined : { address: `data:text/html;charset=utf-8,${encodeURIComponent(inline)}`, origins: found }
  }

  const fire = (frame: Element): void => {
    const event = new view.Event('load')
    ours.add(event)
    frame.dispatchEvent(event)
  }

  /** Has `element` look as `frame` does: its attributes, and the size a frame's attributes give it, which a class overrides. */
  const copy = (frame: Element, element: Element): void => {
    for (const name of COPIED) {
      const value = frame.getAttribute(name)
      if (value === null) element.removeAttribute(name)
      else if (element.getAttribute(name) !== value) element.setAttribute(name, value)
    }
    const rule = `:where(webview[${EMBED_MARK}="${element.getAttribute(EMBED_MARK) ?? ''}"]) { width: ${size(frame.getAttribute('width'), '300px')}; height: ${size(frame.getAttribute('height'), '150px')} }`
    const before = sizes.get(element)
    if (before?.rule === rule) return
    before?.remove?.()
    sizes.set(element, { rule, remove: addStyle(realm, rule) })
  }

  const drop = (frame: Element): void => {
    const stand = shown.get(frame)
    if (stand === undefined) return
    shown.delete(frame)
    stand.page.gone?.()
    stand.view.remove()
    sizes.get(stand.view)?.remove?.()
    sizes.delete(stand.view)
    frame.removeAttribute(FRAMED_MARK)
  }

  const show = (frame: Element, want: Wanted): void => {
    if (!hides) {
      hides = true
      addStyle(realm, `iframe[${FRAMED_MARK}] { display: none !important }`)
    }
    let session: unknown
    try { session = deps.session() } catch { /* a page with no session */ }
    const page = openShownPage(realm, want.address, (element) => {
      element.setAttribute(EMBED_MARK, String(++made))
      // A site may check who frames it, and a shown page has no parent to send that from.
      if (frame.getAttribute('referrerpolicy') === 'origin' && !want.address.startsWith('data:')) element.setAttribute('httpreferrer', `${realm.location?.origin ?? ''}/`)
      copy(frame, element)
    }, session, (element) => { frame.after(element) })
    deps.opens(page.global)
    page.element.addEventListener('did-finish-load', () => { fire(frame) })
    frame.setAttribute(FRAMED_MARK, '')
    shown.set(frame, { view: page.element, page, address: want.address })
  }

  /** `true` where the grant and the session's proxy let every origin of `want` be shown. */
  const allowed = (want: Wanted): boolean => {
    const missing = want.origins.find((origin) => !listed(origins ?? [], origin))
    if (missing !== undefined) {
      warnOnce(realm, `A frame of '${missing}' is not shown: it is a page of another site, which the app shows only under the web.embed grant. ` +
        `Add "${missing}" to capabilities.web.embed.origins in orivon.json.`, (message) => { console.warn(message) })
      return false
    }
    let session: unknown
    try { session = deps.session() } catch { return true }
    return want.origins.every((origin) => proxyRefusal(session, origin) === undefined)
  }

  const apply = (frame: Element, sourceChanged: boolean): void => {
    if (!canShow()) return
    const want = wanted(frame)
    if (want === undefined || !allowed(want)) { drop(frame); return }
    let stand = shown.get(frame)
    // One the session's proxy took down.
    if (stand !== undefined && !stand.view.isConnected) { drop(frame); stand = undefined }
    if (stand === undefined) { show(frame, want); return }
    copy(frame, stand.view)
    if (!sourceChanged && stand.address === want.address) return
    stand.address = want.address
    stand.view.setAttribute('src', want.address)
  }

  const granted = (found: readonly string[]): void => {
    origins = found
    for (const [frame, changed] of pending) {
      try { if (frame.isConnected) apply(frame, changed) } catch (error) { deps.report(error) }
      if (unheard.has(frame) && !shown.has(frame)) fire(frame)
    }
    pending.clear()
    unheard.clear()
  }

  const consider = (frame: Element, sourceChanged: boolean): void => {
    try {
      if (origins !== undefined) { apply(frame, sourceChanged); return }
      if (!canShow() || wanted(frame) === undefined) return
      pending.set(frame, sourceChanged || pending.get(frame) === true)
      if (asked) return
      asked = true
      void deps.orivon.app.manifest().then(
        (manifest) => { granted(manifest.capabilities.web?.embed?.origins ?? []) },
        (error: unknown) => { deps.report(error); granted([]) })
    } catch (error) { deps.report(error) }
  }

  const framesIn = (node: Node): Element[] => {
    if (node.nodeType !== 1) return []
    const element = node as Element
    if (element.nodeName === 'IFRAME') return [element]
    return element.firstElementChild === null ? [] : Array.from(element.querySelectorAll('iframe'))
  }

  const changed = (records: MutationRecord[]): void => {
    const found = new Map<Element, boolean>()
    const taken = new Set<Node>()
    for (const record of records) {
      if (record.type === 'attributes') {
        const target = record.target as Element
        if (target.nodeName === 'IFRAME') found.set(target, found.get(target) === true || record.attributeName === 'src' || record.attributeName === 'srcdoc')
        continue
      }
      for (const node of Array.from(record.removedNodes)) taken.add(node)
      for (const node of Array.from(record.addedNodes)) for (const frame of framesIn(node)) found.set(frame, found.get(frame) === true)
    }
    for (const [frame, { view: element }] of shown) {
      if (!frame.isConnected) drop(frame)
      // Moved with its frame alone: a move reloads the page it shows.
      else if ((taken.has(frame) && element.previousSibling !== frame) || element.parentNode !== frame.parentNode) frame.after(element)
    }
    for (const [frame, sourceChanged] of found) if (frame.isConnected) consider(frame, sourceChanged)
  }

  /** One observer, from the first frame the page has. */
  const watch = (): void => {
    if (observer !== undefined) return
    observer = new view.MutationObserver(changed)
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: WATCHED })
  }

  // A frame the policy blocks loads all the same, as every frame does: this is how the first one is found, and what is
  // kept from a frame that is not shown itself.
  document.addEventListener('load', (event) => {
    const frame = event.target as Element | null
    if (frame?.nodeName !== 'IFRAME' || ours.has(event)) return
    watch()
    if (!canShow()) return
    consider(frame, false)
    if (origins === undefined && pending.has(frame)) unheard.add(frame)
    else if (!shown.has(frame)) return
    event.stopImmediatePropagation()
  }, true)

  const scan = (): void => {
    const frames = document.querySelectorAll('iframe')
    if (frames.length === 0) return
    watch()
    for (const frame of Array.from(frames)) consider(frame, false)
  }
  scan()
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan, { once: true })
}
