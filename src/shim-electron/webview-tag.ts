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

export type View = RealmGlobal & Window & typeof globalThis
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
  /** `true` for an element that is left to the browser. */
  readonly native?: ((tag: HTMLElement) => boolean) | undefined
  readonly report: (error: unknown) => void
}

/** The elements of one page. */
export interface Tags {
  /** The page is gone, and its guests with it. */
  readonly stop: () => void
}

interface TagState {
  guest: TagGuest | undefined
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

/** Marks the element whose shadow tree holds the shim's own relay, which is no `<webview>` of the page's. */
export const RELAY_MARK = 'data-orivon-electron-relay'

/** Every method of the element that is asked of its guest. */
export const TAG_METHODS: readonly string[] = `${METHODS} ${PROMISES}`.split(' ')

const STYLE = ':where(webview){display:flex}:where(webview)::before{content:"";flex:1 1 auto;height:150px}'

const wholeIn = (document: Document, address: string): string => { try { return new URL(address, document.baseURI).href } catch { return address } }
/** The address the attribute `name` of `tag` gives, whole; `''` where it gives none. */
const namedBy = (tag: Element, name: string): string => {
  const given = tag.getAttribute(name) ?? ''
  return given === '' ? '' : wholeIn(tag.ownerDocument, given)
}
const setFlag = (tag: Element, name: string, on: unknown): void => { if (Boolean(on)) tag.setAttribute(name, ''); else tag.removeAttribute(name) }

/** The class of an element whose properties are its attributes, as those of Electron's `<webview>` are. */
export function reflecting (view: View): typeof HTMLElement {
  return class extends view.HTMLElement {
    get src (): string { return namedBy(this, 'src') }
    set src (value: string) { this.setAttribute('src', String(value)) }
    get partition (): string { return this.getAttribute('partition') ?? '' }
    set partition (value: string) { this.setAttribute('partition', String(value)) }
    get preload (): string { return namedBy(this, 'preload') }
    set preload (value: string) { this.setAttribute('preload', String(value)) }
    get useragent (): string { return this.getAttribute('useragent') ?? '' }
    set useragent (value: string) { this.setAttribute('useragent', String(value)) }
    get httpreferrer (): string { return namedBy(this, 'httpreferrer') }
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
  }
}

export function installTags (page: RealmGlobal, host: TagHost): Tags | undefined {
  const view = page as View
  const document = view.document as Document | undefined
  if (document?.documentElement == null || typeof view.HTMLElement !== 'function') return undefined
  const states = new WeakMap<Element, TagState>()
  const live = new Set<HTMLElement>()
  let frame: number | undefined
  let stopped = false
  /** The shadow tree of each element that was given one here, a closed one among them. */
  const closed = new WeakMap<Element, ShadowRoot>()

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

  const whole = (address: string): string => wholeIn(document, address)
  const srcOf = (tag: Element): string => namedBy(tag, 'src')
  const paramsOf = (tag: Element): TagParams => ({
    src: srcOf(tag),
    ...Object.fromEntries(BOOLEANS.map((name) => [name, tag.hasAttribute(name)])),
    ...Object.fromEntries(STRINGS.filter((name) => tag.hasAttribute(name)).map((name) => {
      const value = tag.getAttribute(name) ?? ''
      return [name, name === 'preload' || name === 'httpreferrer' ? whole(value) : value]
    }))
  })

  class WebViewElement extends reflecting(view) {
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
    if (state === undefined || src === '') return
    if (state.guest === undefined) { attach(tag); return }
    void Promise.resolve((state.guest.contents as { loadURL: (address: string) => Promise<void> }).loadURL(src)).catch(() => {})
  }

  const take = (tag: HTMLElement): void => {
    if (!states.has(tag)) {
      states.set(tag, { guest: undefined, asked: false })
      Object.setPrototypeOf(tag, WebViewElement.prototype)
    }
    attach(tag)
  }

  // An observer of the document sees into no shadow tree, so each is watched as it is made.
  const roots = new WeakSet<Node>()
  const watched = { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] }
  /** Whether the page has any shadow tree: until then no added element is searched for one. */
  let shadowed = false
  /** The shadow trees of `node` and of what it holds that can be reached: those of an open mode, and every one made from here on. */
  const shadowsOf = (node: Node): ShadowRoot[] => !shadowed ? [] : [node as Element, ...Array.from((node as Partial<Element>).querySelectorAll?.('*') ?? [])]
    .flatMap((element) => { const root = closed.get(element) ?? element.shadowRoot; return root === null || root === undefined || element.hasAttribute?.(RELAY_MARK) === true ? [] : [root] })
  const inside = (node: Node): HTMLElement[] =>
    [...(node.nodeName === 'WEBVIEW' ? [node as HTMLElement] : []), ...Array.from((node as Partial<Element>).querySelectorAll?.<HTMLElement>('webview') ?? []), ...shadowsOf(node).flatMap(inside)]
  const claim = (tag: HTMLElement): void => {
    try { if (host.native?.(tag) !== true) take(tag) } catch (error) { host.report(error) }
  }
  const observer = new view.MutationObserver((records) => {
    for (const { type, target, addedNodes, removedNodes } of records) {
      if (type === 'attributes') {
        if (states.has(target as Element)) moved(target as HTMLElement)
        else if (target.nodeName === 'WEBVIEW' && target.isConnected) claim(target as HTMLElement)
        continue
      }
      for (const node of Array.from(removedNodes)) for (const tag of inside(node)) if (!tag.isConnected) drop(tag)
      for (const node of Array.from(addedNodes)) {
        for (const root of shadowsOf(node)) watch(root)
        for (const tag of inside(node)) if (tag.isConnected) claim(tag)
      }
    }
  })
  const watch = (root: ShadowRoot): void => {
    shadowed = true
    if (roots.has(root)) return
    roots.add(root)
    observer.observe(root, watched)
    for (const tag of inside(root)) if (tag.isConnected) claim(tag)
  }
  observer.observe(document, watched)
  const elements = view.Element?.prototype
  const attachShadow = elements?.attachShadow
  if (typeof attachShadow === 'function') {
    // orivon:locked-global -- the page's own `Element.prototype`, its method wrapped and left configurable and writable
    Object.defineProperty(elements, 'attachShadow', {
      ...Object.getOwnPropertyDescriptor(elements, 'attachShadow'),
      value: function (this: Element, init: ShadowRootInit): ShadowRoot {
        const root = attachShadow.call(this, init)
        if (!stopped && !this.hasAttribute(RELAY_MARK)) {
          closed.set(this, root)
          watch(root)
        }
        return root
      }
    })
  }
  shadowed = shadowed || Array.from(document.querySelectorAll('*')).some((element) => element.shadowRoot !== null && element.shadowRoot !== undefined)
  for (const root of shadowsOf(document.documentElement)) watch(root)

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
    stop: () => {
      if (stopped) return
      stopped = true
      observer.disconnect()
      if (frame !== undefined) view.cancelAnimationFrame?.(frame)
      for (const tag of [...live]) drop(tag)
    }
  }
}
