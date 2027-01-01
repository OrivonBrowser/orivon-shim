// `View`, `WebContentsView`, and the `contentView` of a window.
//
// In Electron a `WebContentsView` holds a page of its own, its `webContents`, which a window shows at the view's bounds
// once the view is added to the window's `contentView`, and which an app also keeps unattached, as a hidden worker.
// Here the page of a view runs in a frame of the tab (`view-frame.ts` says which pages it can be), and the view is
// drawn over the tab's page at its bounds while it is shown: added, through its parents, to the content view of the
// first window, which is the tab, with it and every view above it visible. A view anywhere else (unattached, removed,
// hidden, or in a later window that is not painted) keeps its page laid out at its bounds and never painted. Views are
// stacked as Electron stacks them: a later child over an earlier one, a child over its parent.
//
// A window's `contentView` is a `WebContentsView` whose `webContents` is the window's, as in Electron; it is laid out
// at the window's content size, and its own page is the window's, which it neither moves nor hides.
//
// A view's `webContents` is a `webContents` as every window's is (`web-contents.ts`), in the session its
// `webPreferences.session` is, or else the partition `webPreferences.partition` names. Its `close()` takes the frame
// away and destroys it. A later load gives the view another frame, but for a listed page, which a load moves by its
// history. A page with no boot gets, before any of it runs, the network the window model is given for it
// (`WindowModelOptions.openToOtherOrigins`): its requests leave as a page of the origin it has in Electron would send
// them, in the view's session. An empty page at another site's https origin that the site holds `web.contexts` for is a
// context of `orivon.web` in place of a frame (`context-page.ts`).

import { guardMessages } from './apart-messages.js'
import { contextOrigin, contextPage, openGrantedContext } from './context-page.js'
import { heardBy } from './scheme-hooks.js'
import { webRequestHooks } from './web-request.js'
import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import type { SchemeTable } from './protocol.js'
import type { BrowserWindowLike, FrameJoin, PageHost, RealmGlobal } from './seams.js'
import { openIsolatedPage } from './isolated-page.js'
import type { PostedForm } from './served-page.js'
import type { ShownListener } from './shown-events.js'
import { proxyRefusal } from './proxy-page.js'
import { appUserAgent, sessionProxy } from './session.js'
import { openShownPage, refuseUnlisted, type ShownPage } from './shown-page.js'
import { otherSite } from './tab-page.js'
import { matchPage } from './window-load.js'
import type { Orivon } from '../contracts/capability-api.js'
import { VIEW_MARK, addViewFrame, clipTo, frameHost, placeFrame, VIEW_PAINT_MARK, readViewAddress, type FramePlace, type ViewLoadOptions, type ViewPage } from './view-frame.js'
import { scriptsOf, type WebContents } from './web-contents.js'
import type { PageSeat, PageWindow } from './window-load.js'
import type { Area } from './window-stack.js'

export interface Rectangle { x: number, y: number, width: number, height: number }

/** What of a view's `webPreferences` is read. */
export interface ViewPreferences {
  readonly session?: unknown
  readonly partition?: unknown
  /** `false`: the page's requests to another origin are read whatever the answer allows, as with a window's. */
  readonly webSecurity?: unknown
}

/** What a view's page in a frame the build lists is joined with. */
export interface ListedFrame {
  readonly element: HTMLIFrameElement
  readonly path: string
  readonly contents: WebContents
  /** What `getCurrentWindow()` answers in the page. */
  readonly owner: BrowserWindowLike
  readonly webSecurity: boolean
}

/** What the window model gives the views. */
export interface ViewDeps {
  /** The page's `orivon`, whose manifest says which other sites a view may show. */
  readonly orivon: Orivon
  /** The tab's realm, whose document holds the frames. */
  readonly tab: RealmGlobal
  /** The pages the build lists hidden after the first. */
  readonly listed: ReadonlyArray<{ readonly path: string }>
  /** A new `webContents` over `seat`, with the next id, in the session `preferences` name. */
  readonly contents: (seat: PageSeat, preferences: ViewPreferences | undefined) => WebContents
  /** The `webContents` that are neither a window's nor a view's. */
  readonly others?: (() => readonly WebContents[]) | undefined
  /** Waits for the boot of a listed page's frame to join the app, as a later window's does. */
  readonly join: (frame: ListedFrame) => Promise<FrameJoin>
  /** Called with the realm of a page no boot holds, before any of it is written: the origin it has in Electron, and whether it keeps web security. */
  readonly openPage?: ((realm: RealmGlobal, contents: WebContents, page: { readonly origin: string, readonly cors: boolean, readonly apart?: boolean, readonly allows?: (url: URL, redirected: boolean) => boolean }) => void) | undefined
  /** The address of the runtime script, which a page with an origin of its own starts with. */
  readonly runtime?: string | undefined
  /** The schemes the app's `protocol` serves. */
  readonly schemes?: (() => SchemeTable | undefined) | undefined
  /** Every window, the first first. */
  readonly windows: () => readonly object[]
  /** Where `window`'s page stands in the tab; `undefined` for one with no painted place. */
  readonly area: (window: object) => Area | undefined
  /** The first window, whose content view is drawn in the tab. */
  readonly first: () => BrowserWindowLike | undefined
  /** The content size of `window`. */
  readonly sizeOf: (window: BrowserWindowLike) => { width: number, height: number }
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  /** Called with each view's `webContents` as it is made: `web-contents-created`. */
  readonly created: (contents: WebContents) => void
}

interface ViewState {
  parent: ViewLike | undefined
  readonly children: ViewLike[]
  bounds: Rectangle
  visible: boolean
  background: string | undefined
  radius: number
  /** What `setBackgroundBlur` was given: how far what lies behind the view is blurred. */
  blur?: number
  /** What an `ImageView` draws. */
  image: ViewImage | undefined
  /** The window whose content view this is. */
  window: BrowserWindowLike | undefined
  /** The frame of a `WebContentsView`'s page, once its first load made one. */
  frame: HTMLElement | undefined
  /** The size the page is laid out at in place of its bounds' (`webContents.debugger`). */
  emulated: { readonly width: number, readonly height: number } | undefined
}

// Under a symbol, as `web-contents.ts` keeps its state: a member called through a Proxy still finds it.
const VIEW = Symbol('orivon.electron.view')
/** The key of the method by which `ImageView` gives a view the picture it draws. */
export const PAINT_IMAGE = Symbol('orivon.electron.view.image')

/** A picture as a view draws it: its pixels as a data URL, and its size in points. */
export interface ViewImage { readonly url: string, readonly width: number, readonly height: number }
/** The options key by which a window's content view is made over the window's own `webContents`. */
const OWN = Symbol('orivon.electron.contentView')

const EMPTY: Rectangle = { x: 0, y: 0, width: 0, height: 0 }

function rectangle (given: unknown): Rectangle {
  if (typeof given !== 'object' || given === null) throw new TypeError(`Error processing argument at index 0, conversion failure from ${String(given)}`)
  const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
  const { x, y, width, height } = given as Partial<Record<keyof Rectangle, unknown>>
  return { x: whole(x), y: whole(y), width: whole(width), height: whole(height) }
}

/** A `View`: what the window model and a test read of one. */
export interface ViewLike extends EventEmitter {
  readonly [VIEW]: ViewState
  readonly children: ViewLike[]
  addChildView (view: ViewLike, index?: number): void
  removeChildView (view: ViewLike): void
  setBounds (bounds: Rectangle): void
  getBounds (): Rectangle
  setVisible (visible: boolean): void
  getVisible (): boolean
  setBackgroundColor (color: string): void
  setBorderRadius (radius: number): void
  setBackgroundBlur (radius: number): void
  [PAINT_IMAGE] (image: ViewImage | undefined): void
}

export interface Views {
  readonly View: new () => ViewLike
  readonly WebContentsView: new (options?: { webPreferences?: ViewPreferences, webContents?: unknown }) => ViewLike & { readonly webContents: WebContents }
  /** The content view of `window`, made at the first ask. */
  contentViewOf: (window: BrowserWindowLike) => ViewLike
  /** Puts `view` in place of `window`'s content view. */
  setContentViewOf: (window: BrowserWindowLike, view: ViewLike) => void
  /** Places every view's frame anew, after a window moved. */
  layout: () => void
  /** The `webContents` of every view made, in order, then the guests' (`webview-guests.ts`). */
  contents: () => readonly WebContents[]
  /** Where the page of the view that holds `contents` stands in the tab, as it was last placed; `undefined` for one placed nowhere. */
  areaOf: (contents: WebContents) => Area | undefined
  /** `true` for a window with views to draw. */
  draws: (window: BrowserWindowLike) => boolean
}

export function createViews (deps: ViewDeps): Views {
  const framed = new Set<ViewLike>()
  /** Views with no page that paint a colour, each with its element. */
  const painters = new Map<ViewLike, HTMLElement>()
  const coloured = new Set<ViewLike>()
  /** Where each view stands, as `layout` left them. */
  let placed = new Map<ViewLike, FramePlace>()
  const made: WebContents[] = []
  /** The contexts being closed: one is open before the next is, against the limit of how many may be at once. */
  let closing: Promise<unknown> = Promise.resolve()
  const also = (closed: Promise<unknown>): void => { closing = Promise.all([closing, closed]) }
  /** Whether it was said that a context takes nothing of its session. */
  let warned = false
  const contentViews = new WeakMap<BrowserWindowLike, ViewLike>()

  /** The element that paints a view with no page. */
  const painter = (view: ViewLike): HTMLElement | undefined => {
    let element = painters.get(view)
    const document = deps.tab.document
    if (element === undefined && document?.documentElement != null) {
      element = document.createElement('div')
      element.setAttribute?.(VIEW_PAINT_MARK, '')
      document.documentElement.appendChild(element)
      painters.set(view, element)
    }
    return element
  }

  /** `views::ImageView`'s fit: the picture at its own size in the middle of the view, cut off at its edges. */
  const drawImage = (element: HTMLElement, image: ViewImage): void => {
    for (const [property, value] of [
      ['background-image', `url("${image.url}")`], ['background-position', 'center'], ['background-repeat', 'no-repeat'],
      ['background-size', `${String(image.width)}px ${String(image.height)}px`]
    ] as const) element.style.setProperty(property, value, 'important')
  }

  /** Places every view's frame: where it is in a window's content view, shown and stacked, or hidden at its own bounds. */
  const layout = (): void => {
    const places = placed = new Map<ViewLike, FramePlace>()
    for (const window of deps.windows()) {
      const root = contentViews.get(window as BrowserWindowLike)
      const area = root === undefined ? undefined : deps.area(window)
      if (root === undefined || area === undefined) continue
      let order = 0
      const whole = { x: area.x, y: area.y, width: area.width, height: area.height }
      const put = (view: ViewLike, x: number, y: number, size: { width: number, height: number }, shown: boolean): void => {
        const { background, radius, blur } = view[VIEW]
        order++
        places.set(view, {
          x, y, ...size, shown, order, z: area.z + Math.min(order, 29), background, radius, blur, opacity: area.opacity, inert: area.inert,
          clip: clipTo({ x, y, ...size }, whole)
        })
      }
      const walk = (view: ViewLike, x: number, y: number, shown: boolean): void => {
        for (const child of view[VIEW].children) {
          const { bounds, visible, emulated } = child[VIEW]
          const left = x + bounds.x
          const top = y + bounds.y
          put(child, left, top, { width: emulated?.width || bounds.width, height: emulated?.height || bounds.height }, shown && visible)
          walk(child, left, top, shown && visible)
        }
      }
      // A view given as the content fills the window; its own page or colour is under its children.
      const shown = area.shown && root[VIEW].visible
      if (root[VIEW].window === undefined) put(root, area.x, area.y, { width: area.width, height: area.height }, shown)
      walk(root, area.x, area.y, shown)
    }
    for (const view of framed) {
      const { frame, bounds, background, radius, blur, emulated } = view[VIEW]
      if (frame === undefined) continue
      const size = { width: emulated?.width || bounds.width, height: emulated?.height || bounds.height }
      placeFrame(frame, places.get(view) ?? { ...bounds, ...size, shown: false, order: 0, background, radius, blur })
    }
    for (const view of coloured) {
      const place = places.get(view)
      const { background, image, frame, blur } = view[VIEW]
      const paints = place?.shown === true && frame === undefined && (background !== undefined || image !== undefined || (blur ?? 0) > 0)
      const element = paints ? painter(view) : painters.get(view)
      if (element === undefined) continue
      if (place !== undefined && paints) {
        placeFrame(element, { ...place, inert: false })
        if (image !== undefined) drawImage(element, image)
      } else {
        element.remove()
        painters.delete(view)
      }
    }
  }

  /** Whether `view` is `ancestor` or below it. */
  const within = (view: ViewLike, ancestor: ViewLike): boolean => {
    for (let at: ViewLike | undefined = view; at !== undefined; at = at[VIEW].parent) if (at === ancestor) return true
    return false
  }

  /** Lets go of the element that paints `view`, and of the view. */
  const unpaint = (view: ViewLike): void => {
    painters.get(view)?.remove()
    painters.delete(view)
    coloured.delete(view)
  }

  class View extends EventEmitter implements ViewLike {
    readonly [VIEW]: ViewState = {
      parent: undefined, children: [], bounds: { ...EMPTY }, visible: true, background: undefined, radius: 0, image: undefined, window: undefined, frame: undefined, emulated: undefined
    }

    /** The views added to this one, the lowest first. */
    get children (): ViewLike[] { return [...this[VIEW].children] }

    /** Adds `view` over the others, or at `index`; a view this one holds already is moved to the top, and one another view holds leaves it. */
    addChildView (view: ViewLike, index?: number): void {
      if (!(view instanceof View)) throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(view))
      if (within(this, view)) throw refuse('View.addChildView', 'invalid-usage', 'a view cannot be added to itself or to a view it holds.')
      const before = view[VIEW].parent?.[VIEW].children
      before?.splice(before.indexOf(view), 1)
      const { children } = this[VIEW]
      const at = typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < children.length ? index : children.length
      children.splice(at, 0, view)
      view[VIEW].parent = this
      layout()
    }

    /** Takes `view` out of this one; a view it does not hold is left as it is. */
    removeChildView (view: ViewLike): void {
      const { children } = this[VIEW]
      const at = children.indexOf(view)
      if (at === -1) return
      children.splice(at, 1)
      view[VIEW].parent = undefined
      if ((view as { webContents?: { isDestroyed?: () => boolean } }).webContents?.isDestroyed?.() === true) unpaint(view)
      layout()
    }

    /** Where the view sits in its parent. A window's content view is at the window's content size. */
    setBounds (bounds: Rectangle): void {
      this[VIEW].bounds = rectangle(bounds)
      layout()
      deps.task(() => { try { this.emit('bounds-changed') } catch (error) { deps.report(error) } })
    }

    getBounds (): Rectangle {
      const { window, bounds } = this[VIEW]
      return window === undefined ? { ...bounds } : { x: 0, y: 0, ...deps.sizeOf(window) }
    }

    setVisible (visible: boolean): void {
      this[VIEW].visible = Boolean(visible)
      layout()
    }

    getVisible (): boolean { return this[VIEW].visible }

    /** The colour of a view, behind its page where it has one. */
    setBackgroundColor (color: string): void {
      this[VIEW].background = String(color)
      // The window's own view is its body: the window paints that.
      if (this[VIEW].window === undefined) coloured.add(this)
      layout()
    }

    /** Blurs what is drawn behind the view, seen where the view is see-through. */
    setBackgroundBlur (radius: number): void {
      this[VIEW].blur = typeof radius === 'number' && radius > 0 && Number.isFinite(radius) ? radius : 0
      if (this[VIEW].window === undefined) coloured.add(this)
      layout()
    }

    [PAINT_IMAGE] (image: ViewImage | undefined): void {
      this[VIEW].image = image
      coloured.add(this)
      layout()
    }

    setBorderRadius (radius: number): void {
      this[VIEW].radius = typeof radius === 'number' && Number.isFinite(radius) ? radius : 0
      layout()
    }
  }

  class WebContentsView extends View {
    readonly webContents: WebContents

    constructor (options: { webPreferences?: ViewPreferences, webContents?: unknown, [OWN]?: BrowserWindowLike } | null = {}) {
      super()
      const own = options?.[OWN]
      if (own !== undefined) {
        this.webContents = own.webContents as WebContents
        this[VIEW].window = own
        return
      }
      if (options?.webContents !== undefined) {
        throw refuse('WebContentsView', 'desktop-shell', 'a view here holds a page of its own, made with it: a webContents made elsewhere cannot move into it.')
      }
      const preferences = options?.webPreferences ?? undefined
      this.webContents = deps.contents(seatOf(this, preferences), preferences)
      made.push(this.webContents)
      deps.created(this.webContents)
    }
  }

  /** The seat of a view's page: empty until its first load opens the frame, and given a frame of its own by each load after. */
  const seatOf = (view: WebContentsView, preferences: ViewPreferences | undefined): PageSeat => {
    let realm: () => RealmGlobal | undefined = () => undefined
    let host: PageHost | undefined
    let opened = (_host: PageHost): void => {}
    let failed = (_error: unknown): void => {}
    let joined: Promise<PageHost>
    let shown: ShownPage | undefined
    /** What the page showing was loaded with. */
    let last: { readonly address: string, readonly options: unknown } | undefined
    const moves: Array<() => void> = []
    const leaving: Array<(to?: string) => void> = []
    const heard: ShownListener[] = []
    const expect = (): void => {
      host = undefined
      joined = new Promise<PageHost>((resolve, reject) => {
        opened = (given) => { host = given; resolve(given) }
        failed = reject
      })
      joined.catch(() => {})
    }
    expect()
    const webSecurity = preferences?.webSecurity !== false

    const seated = (global: RealmGlobal, page: PageHost): void => {
      realm = () => global
      opened(page)
      for (const listener of moves) listener()
    }
    const hold = (made: HTMLElement): void => {
      view[VIEW].frame = made
      framed.add(view)
      layout()
    }
    const discard = (): void => {
      const { frame } = view[VIEW]
      view[VIEW].frame = undefined
      framed.delete(view)
      realm = () => undefined
      shown?.gone?.()
      shown = undefined
      frame?.remove()
    }
    /** The page goes to `address`, or loads again, with no load asking for it. */
    const leave = (address: string, posted?: PostedForm, options?: unknown): void => {
      if (view.webContents.isDestroyed()) return
      expect()
      for (const listener of leaving) listener(address)
      try {
        if (posted !== undefined) throw refuse('webContents.loadURL', 'desktop-shell', `the page of a view posts a form to '${address}', and a view shows no page a handler answers.`)
        open(address, options)
      } catch (error) { failed(error) }
    }
    const reload = (): void => {
      if (shown?.reload !== undefined) shown.reload()
      else if (last === undefined) return
      else if (shown !== undefined) leave(last.address, undefined, last.options)
      else realm()?.location?.reload()
    }

    /** What `address` names, before anything of the page showing is given up; throws for one a view cannot show. */
    const read = (address: string, options?: unknown): ViewPage | undefined =>
      otherSite(deps.tab, address) && !ownPage(address) ? undefined : readViewAddress(address, options as ViewLoadOptions | undefined, deps.listed)
    /** Another site's address is the app's page only where the app answers it itself: a path alone says nothing. */
    const ownPage = (address: string): boolean => matchPage(address, deps.listed) !== undefined && deps.schemes?.()?.handles(new URL(address)) === true

    const open = (address: string, options?: unknown): void => {
      const page = read(address, options)
      const contents = view.webContents
      const mark = (made: HTMLElement): void => { made.setAttribute(VIEW_MARK, String(contents.id)) }
      discard()
      const mine = last = { address, options }
      // A page of another site is a `<webview>` of the tab, under the `web.embed` grant.
      if (page === undefined) {
        if (deps.schemes?.()?.handles(new URL(address)) === true) {
          console.warn(`A view shows '${new URL(address).origin}' from the network: the app's \`protocol\` handler for it is not asked, as it would be for a window.`)
        }
        const mayFail = failed
        void refuseUnlisted(deps.orivon, address).then(() => {
          if (contents.isDestroyed() || last !== mine) return
          const proxied = proxyRefusal((contents as { session?: unknown }).session, address)
          if (proxied !== undefined) throw proxied
          const site = shown = openShownPage(deps.tab, address, mark, (contents as { session?: unknown }).session)
          site.listen?.((name, args) => { if (shown === site) for (const listener of heard) listener(name, args) })
          hold(site.element)
          seated(site.global, site.host)
        }).catch(mayFail)
        return
      }
      if (page.kind === 'isolated') {
        const document = page.page
        const apart = (): void => {
          shown = openIsolatedPage({
            tab: deps.tab,
            runtime: deps.runtime,
            lay: (made) => { mark(made); hold(made) },
            network: (global, origin, allows) => { deps.openPage?.(global, contents, { origin, cors: webSecurity, apart: true, allows }) },
            proxied: () => sessionProxy((contents as { session?: unknown }).session) !== undefined,
            // What the app serves is heard by the hooks of the view's session too, as in a window's page.
            schemes: () => {
              const table = deps.schemes?.()
              return table === undefined ? undefined : heardBy(table, () => webRequestHooks((contents as { session?: { webRequest?: unknown } }).session?.webRequest), contents)
            },
            go: leave,
            reload,
            report: deps.report
          }, { ...document, scripts: scriptsOf(contents) })
          seated(shown.global, shown.host)
        }
        const origin = sessionProxy((contents as { session?: unknown }).session) === undefined ? contextOrigin(deps.tab, document) : undefined
        if (origin === undefined) { apart(); return }
        const mayFail = failed
        // The size the app gave the view, which the document reports.
        const { width, height } = view[VIEW].emulated ?? view[VIEW].bounds
        void closing.then(async () => await openGrantedContext(deps.orivon, origin, width > 0 && height > 0 ? { width, height } : undefined)).then((context) => {
          if (contents.isDestroyed() || last !== mine) {
            if (context !== undefined) also(context.close().catch(() => {}))
            return
          }
          if (context === undefined) { apart(); return }
          const { session } = contents as { session?: { webRequest?: unknown } }
          if (sessionProxy(session) !== undefined) {
            also(context.close().catch(() => {}))
            apart()
            return
          }
          if (!warned && (appUserAgent(session) !== undefined || webRequestHooks(session?.webRequest)?.listens() === true)) {
            warned = true
            console.warn(`A view's page is a context (web.contexts) at ${origin}: the webRequest listeners and the user agent of its session do not reach its requests.`)
          }
          const made: ShownPage = contextPage(deps.tab, context, address, {
            closing: also,
            session,
            ended: () => { if (shown === made && !contents.isDestroyed()) (contents as unknown as { forcefullyCrashRenderer: () => void }).forcefullyCrashRenderer() }
          })
          shown = made
          seated(shown.global, shown.host)
        }).catch(mayFail)
        return
      }
      const element = addViewFrame(deps.tab, contents.id, page.kind === 'listed' ? page.path : undefined)
      hold(element)
      if (page.kind === 'listed') {
        const owner = new ViewWindow(contents)
        void deps.join({ element, path: page.path, contents, owner, webSecurity }).then((frame) => { if (last === mine) seated(frame.global, frame.page) })
        return
      }
      const frame = element.contentWindow as unknown as PageWindow | null
      if (frame === null) throw refuse('webContents.loadURL', 'desktop-shell', 'the frame of this view has no page.')
      guardMessages(frame)
      deps.openPage?.(frame, contents, { origin: 'null', cors: webSecurity })
      seated(frame, frameHost(frame, deps.report))
    }

    return {
      foreign: true,
      realm: () => realm(),
      host: () => host,
      whenHost: async () => await joined,
      window: () => undefined,
      accept: open,
      route: (address, from) => {
        const to = address.replace(/#.*$/s, '')
        if (address !== to && to === from.replace(/#.*$/s, '')) return 'history'
        // A listed page keeps its document, which a load moves by its history (`window-load.ts`).
        if (shown === undefined && last !== undefined && matchPage(last.address, deps.listed) !== undefined && !/^(about|data):/i.test(address) && !otherSite(deps.tab, address)) return 'history'
        read(address)
        return 'document'
      },
      renew: (address, options) => {
        expect()
        try { open(address, options) } catch (error) { failed(error) }
      },
      reload,
      style: (css) => shown?.style?.(css),
      onShown: (listener) => { heard.push(listener) },
      onMove: (listener) => { moves.push(listener) },
      onLeave: (listener) => { leaving.push(listener) },
      emulate: (size) => {
        view[VIEW].emulated = size
        layout()
      },
      close: () => {
        discard()
        const closed = refuse('webContents.loadURL', 'invalid-usage', 'the view was closed before its page had loaded.')
        failed(closed)
        // Nothing of the frame's window is held from here on, nor the view where nothing else holds it.
        host = undefined
        last = undefined
        joined = Promise.reject(closed)
        joined.catch(() => {})
        const at = made.indexOf(view.webContents)
        if (at !== -1) made.splice(at, 1)
        if (view[VIEW].parent === undefined) unpaint(view)
      }
    }
  }

  const contentViewOf = (window: BrowserWindowLike): ViewLike => {
    let view = contentViews.get(window)
    if (view === undefined) {
      // A window with a page holds its views over it; one with none holds them in a plain view.
      if ((window as { webContents?: unknown }).webContents === undefined) {
        view = new View()
        view[VIEW].window = window
      } else view = new WebContentsView({ [OWN]: window })
      contentViews.set(window, view)
    }
    return view
  }

  const setContentViewOf = (window: BrowserWindowLike, view: ViewLike): void => {
    if (!(view instanceof View)) throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(view))
    const before = contentViews.get(window)
    if (before === view) return
    view[VIEW].parent?.removeChildView(view)
    contentViews.set(window, view)
    layout()
  }

  const areaOf = (contents: WebContents): Area | undefined => {
    const place = [...placed].find(([view]) => (view as Partial<WebContentsView>).webContents === contents)?.[1]
    if (place === undefined) return undefined
    const { x, y, width, height, shown, z = 0, opacity = 1, inert = false } = place
    return { x, y, width, height, shown, z, opacity, inert }
  }

  const draws = (window: BrowserWindowLike): boolean => (contentViews.get(window)?.[VIEW].children.length ?? 0) > 0

  return { View, WebContentsView, contentViewOf, setContentViewOf, layout, draws, contents: () => [...made, ...deps.others?.() ?? []], areaOf }
}

/** What `getCurrentWindow()` answers in the page of a view the build lists: a window whose `webContents` is the view's. */
export class ViewWindow extends EventEmitter implements BrowserWindowLike {
  readonly id: number
  readonly webContents: WebContents
  constructor (webContents: WebContents) {
    super()
    this.id = webContents.id
    this.webContents = webContents
  }

  loadURL (url: string, options?: unknown): Promise<void> { return this.webContents.loadURL(url, options) }
  loadFile (path: string, options?: unknown): Promise<void> { return this.webContents.loadFile(path, options) }
}
