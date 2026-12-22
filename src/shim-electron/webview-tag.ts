// The `<webview>` of a page: Electron's `WebviewTag` on the page's own element. The browser defines the element in the
// tab's top document and nowhere else, so in a page shown in a frame, and for a guest the browser's own element cannot
// show, the element is given Electron's members here, and the guest itself is laid over it by the tab
// (`webview-guests.ts`).
//
// As in Electron a guest is made when the element is in the document and names an address, goes with the element, and is
// made anew when the element comes back. An element is taken up as the page makes it (`document.createElement`), or as
// soon as the parser or `innerHTML` has put it in the document.

import { addStyle } from './insert-css.js'
import { copyPacket } from './ipc-copy.js'
import type { RealmGlobal } from './seams.js'
import { tagBox, type TagBox } from './webview-box.js'

type View = RealmGlobal & Window & typeof globalThis
type Member = (...args: any[]) => unknown

/** The attributes of the element, as `will-attach-webview` gets them: `src` whole, a boolean as one. */
export type TagParams = Record<string, string | boolean | undefined>

/** A guest as its element reaches it. */
export interface TagGuest {
  /** Its `webContents`. */
  readonly contents: object
  place: (box: TagBox) => void
  focus: () => void
  close: () => void
}

export interface TagHost {
  /** Makes the guest; `undefined` where main refused it. `tell` fires an event at the element. */
  readonly attach: (tag: HTMLElement, params: TagParams, tell: (name: string, details: object) => void) => TagGuest | undefined
  /** `true` for an element that is left to the browser; the address of one that is taken up and no longer names it. */
  readonly native?: ((tag: HTMLElement) => boolean | string) | undefined
  /** Takes the address off an element of the browser's own that is taken up, so that the browser shows nothing in it. */
  readonly strip?: ((tag: HTMLElement) => void) | undefined
  readonly report: (error: unknown) => void
}

/** The elements of one page. */
export interface Tags {
  /** Takes `tag` up, unless it is the browser's. */
  readonly claim: (tag: HTMLElement) => void
  /** The page is gone, and its guests with it. */
  readonly stop: () => void
}

interface TagState {
  guest: TagGuest | undefined
  /** The address where the element does not hold it. */
  kept: string | undefined
  /** `true` once an address was asked for and refused or shown, until the element leaves the document. */
  asked: boolean
}

const NOT_READY = 'The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.'

const BOOLEANS = ['nodeintegration', 'nodeintegrationinsubframes', 'plugins', 'disablewebsecurity', 'allowpopups'] as const
const STRINGS = ['partition', 'preload', 'useragent', 'httpreferrer', 'enableblinkfeatures', 'disableblinkfeatures', 'webpreferences'] as const

/** The methods the element hands to the guest's `webContents`. */
const METHODS = 'adjustSelection canGoBack canGoForward canGoToOffset centerSelection clearHistory closeDevTools copy cut delete downloadURL findInPage getTitle ' +
  'getURL getUserAgent getZoomFactor getZoomLevel goBack goForward goToIndex goToOffset inspectElement inspectServiceWorker inspectSharedWorker isAudioMuted ' +
  'isCrashed isCurrentlyAudible isDevToolsFocused isDevToolsOpened isLoading isLoadingMainFrame isWaitingForResponse openDevTools paste pasteAndMatchStyle redo ' +
  'reload reloadIgnoringCache replace replaceMisspelling scrollToBottom scrollToTop selectAll setAudioMuted setUserAgent setZoomFactor setZoomLevel ' +
  'showDefinitionForSelection stop stopFindInPage undo unselect'
/** Those that answer a promise. */
const PROMISES = 'capturePage executeJavaScript insertCSS insertText loadURL print printToPDF removeInsertedCSS send sendInputEvent sendToFrame setVisualZoomLevelLimits'

const STYLE = ':where(webview){display:flex}:where(webview)::before{content:"";flex:1 1 auto;height:150px}'

export function installTags (page: RealmGlobal, host: TagHost): Tags | undefined {
  const view = page as View
  const document = view.document as Document | undefined
  if (document?.documentElement == null || typeof view.HTMLElement !== 'function') return undefined
  const states = new WeakMap<Element, TagState>()
  const live = new Set<HTMLElement>()
  let frame: number | undefined
  let stopped = false

  /** `value` in objects of the page's own; what cannot be copied (a `NativeImage`) goes as it is. */
  const own = (value: unknown): unknown => {
    if ((typeof value !== 'object' || value === null) && typeof value !== 'function') return value
    try { return copyPacket({ args: [value], ports: [] }, page, page, '').args[0] } catch { return value }
  }
  const ownError = (error: unknown): Error => {
    const made = new view.Error(error instanceof Error || typeof (error as { message?: unknown } | null)?.message === 'string' ? (error as Error).message : String(error))
    const { code, errno, url } = (error ?? {}) as Record<string, unknown>
    return Object.assign(made, ...Object.entries({ code, errno, url }).filter(([, value]) => value !== undefined).map(([name, value]) => ({ [name]: value })))
  }
  const guestOf = (tag: Element): Record<string, Member | undefined> => {
    const guest = states.get(tag)?.guest
    if (guest === undefined) throw new view.Error(NOT_READY)
    return guest.contents as Record<string, Member | undefined>
  }
  const ask = (tag: Element, name: string, args: unknown[]): unknown => {
    const contents = guestOf(tag)
    try { return own(contents[name]?.(...args)) } catch (error) { throw ownError(error) }
  }
  const askLater = (tag: Element, name: string, args: unknown[]): Promise<unknown> => {
    const contents = guestOf(tag)
    return new view.Promise((resolve, reject) => {
      const failed = (error: unknown): void => { reject(ownError(error)) }
      try {
        // `print` of a `webContents` answers through a callback.
        if (name === 'print') contents.print?.(args[0] ?? {}, (done: boolean, reason: string) => { if (done) resolve(undefined); else failed(new Error(reason)) })
        else Promise.resolve(contents[name]?.(...args)).then((value) => { resolve(own(value)) }, failed)
      } catch (error) { failed(error) }
    })
  }

  const whole = (address: string): string => { try { return new URL(address, document.baseURI).href } catch { return address } }
  const srcOf = (tag: Element): string => {
    const given = tag.getAttribute('src') ?? states.get(tag)?.kept ?? ''
    return given === '' ? '' : whole(given)
  }
  const paramsOf = (tag: Element): TagParams => ({
    src: srcOf(tag),
    ...Object.fromEntries(BOOLEANS.map((name) => [name, tag.hasAttribute(name)])),
    ...Object.fromEntries(STRINGS.filter((name) => tag.hasAttribute(name)).map((name) => {
      const value = tag.getAttribute(name) ?? ''
      return [name, name === 'preload' || name === 'httpreferrer' ? whole(value) : value]
    }))
  })
  const setFlag = (tag: Element, name: string, on: unknown): void => { if (Boolean(on)) tag.setAttribute(name, ''); else tag.removeAttribute(name) }

  class WebViewElement extends view.HTMLElement {
    get src (): string { return srcOf(this) }
    set src (value: string) { this.setAttribute('src', String(value)) }
    get partition (): string { return this.getAttribute('partition') ?? '' }
    set partition (value: string) { this.setAttribute('partition', String(value)) }
    get preload (): string { return this.hasAttribute('preload') ? whole(this.getAttribute('preload') ?? '') : '' }
    set preload (value: string) { this.setAttribute('preload', String(value)) }
    get useragent (): string { return this.getAttribute('useragent') ?? '' }
    set useragent (value: string) { this.setAttribute('useragent', String(value)) }
    get httpreferrer (): string { return this.hasAttribute('httpreferrer') ? whole(this.getAttribute('httpreferrer') ?? '') : '' }
    set httpreferrer (value: string) { this.setAttribute('httpreferrer', String(value)) }
    get enableblinkfeatures (): string { return this.getAttribute('enableblinkfeatures') ?? '' }
    set enableblinkfeatures (value: string) { this.setAttribute('enableblinkfeatures', String(value)) }
    get disableblinkfeatures (): string { return this.getAttribute('disableblinkfeatures') ?? '' }
    set disableblinkfeatures (value: string) { this.setAttribute('disableblinkfeatures', String(value)) }
    get webpreferences (): string { return this.getAttribute('webpreferences') ?? '' }
    set webpreferences (value: string) { this.setAttribute('webpreferences', String(value)) }
    get allowpopups (): boolean { return this.hasAttribute('allowpopups') }
    set allowpopups (value: boolean) { setFlag(this, 'allowpopups', value) }
    get disablewebsecurity (): boolean { return this.hasAttribute('disablewebsecurity') }
    set disablewebsecurity (value: boolean) { setFlag(this, 'disablewebsecurity', value) }
    get nodeintegration (): boolean { return this.hasAttribute('nodeintegration') }
    set nodeintegration (value: boolean) { setFlag(this, 'nodeintegration', value) }
    get nodeintegrationinsubframes (): boolean { return this.hasAttribute('nodeintegrationinsubframes') }
    set nodeintegrationinsubframes (value: boolean) { setFlag(this, 'nodeintegrationinsubframes', value) }
    get plugins (): boolean { return this.hasAttribute('plugins') }
    set plugins (value: boolean) { setFlag(this, 'plugins', value) }

    /** The id by which main finds the guest: `webContents.fromId`. */
    getWebContentsId (): number { return (guestOf(this) as unknown as { id: number }).id }
    override focus (): void { states.get(this)?.guest?.focus() }
  }
  const members = WebViewElement.prototype as unknown as Record<string, unknown>
  for (const name of METHODS.split(' ')) members[name] = function (this: Element, ...args: unknown[]) { return ask(this, name, args) }
  for (const name of PROMISES.split(' ')) members[name] = function (this: Element, ...args: unknown[]) { return askLater(this, name, args) }

  /** Places the guests at every frame while there are any: whatever the page does may move an element. */
  const follow = (): void => {
    frame = undefined
    for (const tag of live) {
      try { states.get(tag)?.guest?.place(tagBox(tag, view)) } catch (error) { host.report(error) }
    }
    if (live.size > 0 && !stopped) frame = view.requestAnimationFrame(follow)
  }

  const drop = (tag: HTMLElement): void => {
    const state = states.get(tag)
    live.delete(tag)
    if (state === undefined) return
    const { guest } = state
    state.guest = undefined
    state.asked = false
    guest?.close()
  }

  const attach = (tag: HTMLElement): void => {
    const state = states.get(tag)
    if (stopped || state === undefined || state.asked || !tag.isConnected || srcOf(tag) === '') return
    state.asked = true
    const tell = (name: string, details: object): void => {
      const { isTrusted: _, ...said } = details as Record<string, unknown>
      try { tag.dispatchEvent(Object.assign(new view.Event(name), own(said))) } catch (error) { host.report(error) }
    }
    try { state.guest = host.attach(tag, paramsOf(tag), tell) } catch (error) { host.report(error) }
    if (state.guest === undefined) return
    live.add(tag)
    if (frame === undefined) follow()
  }

  /** The address changed: the first one makes the guest, a later one is a load of it, as is the same one set again. */
  const moved = (tag: HTMLElement): void => {
    const state = states.get(tag)
    const src = srcOf(tag)
    // As in Electron, an address that was set is not taken back by removing it.
    if (state === undefined || src === '' || !tag.hasAttribute('src')) return
    if (host.strip !== undefined) {
      state.kept = src
      host.strip(tag)
    }
    if (state.guest === undefined) { attach(tag); return }
    void Promise.resolve((state.guest.contents as { loadURL: (address: string) => Promise<void> }).loadURL(src)).catch(() => {})
  }

  const take = (tag: HTMLElement, src?: string): void => {
    let state = states.get(tag)
    if (state === undefined) {
      states.set(tag, state = { guest: undefined, kept: undefined, asked: false })
      Object.setPrototypeOf(tag, WebViewElement.prototype)
    }
    if (src !== undefined) state.kept = src
    attach(tag)
  }

  const inside = (node: Node): HTMLElement[] =>
    [...(node.nodeName === 'WEBVIEW' ? [node as HTMLElement] : []), ...Array.from((node as Partial<Element>).querySelectorAll?.<HTMLElement>('webview') ?? [])]
  const claim = (tag: HTMLElement): void => {
    const answer = host.native?.(tag) ?? false
    if (answer !== true) take(tag, answer === false ? undefined : answer)
  }
  const observer = new view.MutationObserver((records) => {
    for (const { type, target, addedNodes, removedNodes } of records) {
      if (type === 'attributes') {
        if (states.has(target as Element)) moved(target as HTMLElement)
        continue
      }
      for (const node of Array.from(removedNodes)) for (const tag of inside(node)) if (!tag.isConnected) drop(tag)
      for (const node of Array.from(addedNodes)) for (const tag of inside(node)) if (tag.isConnected) claim(tag)
    }
  })
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })

  // The browser's own element is what `createElement` makes where it has one, and is left to it.
  const createElement = document.createElement
  if (host.native === undefined) {
    document.createElement = function (this: Document, ...args: Parameters<Document['createElement']>) {
      const made = createElement.apply(this, args)
      if (made.nodeName === 'WEBVIEW') take(made)
      return made
    } as Document['createElement']
    addStyle(page, STYLE)
  }
  for (const tag of inside(document)) claim(tag)

  return {
    claim,
    stop: () => {
      if (stopped) return
      stopped = true
      observer.disconnect()
      if (frame !== undefined) view.cancelAnimationFrame?.(frame)
      for (const tag of [...live]) drop(tag)
    }
  }
}
