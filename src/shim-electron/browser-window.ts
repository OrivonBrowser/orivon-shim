// `BrowserWindow`, and the windows of an app.
//
// The first window an app constructs is the tab. It wraps the tab's own `webContents`, which exists from the start
// whether or not main ever constructs a window, and its load lets the tab's page go. What it answers about itself
// comes from the document: its size is the page's, its title the document's, and it is focused when the document
// is. Closing it gives `close` and `closed` as Electron does, and leaves the tab blank under the other windows
// (`first-window.ts`). The last window to close quits the app where nothing listens for `window-all-closed`
// (`app-quit.ts`); the tab stays, under a screen that says so.
//
// The first window's page is the tab's own unless the app has more pages than one: the build lists more than one that is
// not hidden, or the first load asks for another page than the tab's, for `about:blank` or a `data:` address, or for
// another site's. It is then a frame over the tab (`tab-page.ts`), which every later load and every navigation of the
// page's own replaces, and the tab's own page stays held, main running behind it.
//
// A later window that loads a page of the app's is matched to it when it loads, by the path its address ends with,
// among the pages the boot config lists, the first window's among them. The page is then given a frame in the tab's
// document, and the window waits for it: the frame's boot finds the app running in the tab, starts no main, and joins
// through `adopt`, and the window's load then runs on the frame's page. So two windows of one page run two copies of
// it, over one main. With no such page the load is refused. A page of the app that `window.open` or a link asks for is
// a window too (`window-open.ts`).
//
// A later window that is shown is painted over the tab (`window-stack.ts`); one made with `show: false` is not until
// `show`, and one whose first load is refused never is. `BaseWindow` (`base-window.ts`) is the same window with no
// page, which draws its views.
//
// A window constructed with `webPreferences.webSecurity: false` has a page without the same-origin policy, as in
// Electron: the model hands that page's realm, with the window's `webContents`, to `openToOtherOrigins`, which it is
// given beside its env, before any script of the page runs. The tab's as the first window is constructed; a later
// window's frame as it joins.
//
// A window's `webPreferences.session`, or else its `webPreferences.partition`, puts its `webContents` in that session:
// the first window's choice is the tab's.
//
// The views of the app (`View`, `WebContentsView`) are the model's too (`web-contents-view.ts`): a window's
// `contentView` holds them, a view's `webContents` counts on from the windows' ids, and a view that loads a page the
// build lists joins through `adopt` as a later window's page does. `viewsOf` answers them for the `electron` module.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { STATE, createBaseWindow, readSettings, type BaseWindow, type State } from './base-window.js'
import { keepPictureOptions } from './contents-picture-options.js'
import { blankFirstPage } from './first-window.js'
import { createFullScreen } from './full-screen.js'
import type { LayerTheme } from './page-layer.js'
import { WindowStack, type Area, type PaintedWindow, type Rectangle } from './window-stack.js'
import { tabFocusMoved } from './tab-window-events.js'
import { addStyle } from './insert-css.js'
import { siteUrl } from './page-hold.js'
import { tellPageOrigin } from './page-origin.js'
import { createReplaceableSeat } from './page-seat.js'
import { heardBy } from './scheme-hooks.js'
import type { ServedPages } from './served-page.js'
import { webRequestHooks } from './web-request.js'
import type { BundleRef } from './boot-contract.js'
import type { BrowserWindowLike, CreateWindowModel, FrameJoin, FrameSeat, PageHost, RealmGlobal, WindowModel } from './seams.js'
import type { SchemeTable } from './protocol.js'
import { createFramedSeat, listedPage, otherSite, written } from './tab-page.js'
import { WebContents, choosePreloads, chooseSession, destroyContents, scriptsOf, sessionFor, sideOf, type WindowEnv } from './web-contents.js'
import { createViews, ViewWindow, type ViewLike, type Views } from './web-contents-view.js'
import { createGuests, type Guests, type Preferences } from './webview-guests.js'
import { arrivedAddress, electronEvent, failedLoad, matchPage, type PageSeat, type PageWindow } from './window-load.js'
import { createPageOpens } from './window-open.js'
import { ASK_PAGE, pageRefuses } from './unload-ask.js'
import { PARTITION_ROOT } from './session-storage.js'
import { hasSystemWindows, openSystemWindow, type UnloadAnswer } from './window-system.js'

/** What a window does once the person has closed its window of the system. */
const GONE = Symbol('orivon.electron.windowGone')
const UNLOADING = Symbol('unloading')
const STAYED = Symbol('stayed')

/** The options a window reads. Every other one is accepted and has no effect: there is no window to shape. */
interface WindowOptions {
  /** Painted while the page is held. */
  readonly backgroundColor?: unknown
  /** `false`: `isVisible()` answers `false` until `show()`. */
  readonly show?: unknown
  /** Named in the error of a window that cannot open. The title shown is the document's. */
  readonly title?: unknown
  /** The size of a later window's hidden frame. The first window's size is the tab's. */
  readonly width?: unknown
  readonly height?: unknown
  /**
   * `webSecurity: false` takes the same-origin policy off the window's page; any other value keeps it. `session`, or
   * else the partition `partition` names, is the window's session.
   */
  readonly webPreferences?: {
    readonly preload?: unknown
    readonly webSecurity?: unknown
    readonly session?: unknown
    readonly partition?: unknown
    readonly offscreen?: unknown
    readonly nodeIntegration?: unknown
    readonly contextIsolation?: unknown
    readonly sandbox?: unknown
    /** `true`: the page's `<webview>` elements have guests (`webview-guests.ts`). */
    readonly webviewTag?: unknown
  } | null
  /** Its page's pictures keep what the page leaves clear (`contents-pictures.ts`). */
  readonly transparent?: unknown
}

/** What the window model is given beside its env. */
export interface WindowModelOptions {
  /**
   * Called once with the realm of the page of each window constructed with `webPreferences.webSecurity: false`, and
   * that window's `webContents`, before any script of that page runs: the tab's, as the first window is constructed;
   * a frame's, as it joins. Called too with the page of a view that no boot holds (`about:blank`, a `data:` address),
   * before any of it runs, and `page`: the origin that page has in Electron, whether it keeps web security, and whether
   * it runs apart from the app, `realm` being what the tab holds of it (`isolated-page.ts`).
   */
  readonly openToOtherOrigins?: (realm: RealmGlobal, contents: WebContents, page?: { readonly origin: string, readonly cors: boolean, readonly apart?: boolean, readonly allows?: (url: URL, redirected: boolean) => boolean }) => void
  /** A window's page has a realm: the first window's, or a later window's or view's once it joins. */
  readonly pageRealm?: (realm: RealmGlobal, contents: WebContents) => void
  /** The schemes the app's `protocol` serves. */
  readonly schemes?: () => SchemeTable | undefined
  /** Puts a document a handler of `protocol` serves in a frame. */
  readonly served?: ServedPages
  /** The bundle the build made of the preload script at `path`, for a `<webview>` that names one; throws where it made none. */
  readonly preload?: (path: string) => BundleRef
  /** What a window runs in the place of the build's preload for `webPreferences.preload`, where that is a file read at run time. */
  readonly windowPreload?: (path: string) => BundleRef | undefined
}

/** Whether `preferences` give the page itself `require`, as Electron decides it: isolation from the preload, or a sandbox, leaves it none. */
const pageHasNode = (preferences: WindowOptions['webPreferences'], sandboxed: boolean): boolean =>
  !sandboxed && preferences?.nodeIntegration === true && preferences.contextIsolation === false && preferences.sandbox !== true

/** Where the windows are painted, for what the shim draws over one: a menu, a message box. */
export interface WindowPlaces {
  /** `true` once the first window has closed, and the tab's page with it. */
  readonly tabClosed: () => boolean
  /** `true` for a window of the system, whose `place` is in its own document. */
  readonly own?: (window: unknown) => boolean
  /** The painted window that has the focus; `undefined` while the first window has it. */
  readonly active: () => object | undefined
  /** The box of a painted window's page in the tab; `null` while the window is not on screen. */
  readonly place: (window: unknown) => Rectangle | null
  /** The realm of a painted window's page, where its document can be drawn over. */
  readonly realm: (window: unknown) => RealmGlobal | undefined
  /** Calls `listener` after every change of the focus, of a place or of what is shown. */
  readonly onChange: (listener: () => void) => void
}

const PLACES = new WeakMap<object, WindowPlaces>()

/** The places of the windows of the window model `model`. */
export function placesOf (model: WindowModel): WindowPlaces | undefined { return PLACES.get(model) }

/** The views of each window model, for the `electron` module. */
const VIEWS = new WeakMap<object, Views>()

/** `View` and `WebContentsView` of the window model `model`, its windows' content views, and every view's `webContents`. */
export function viewsOf (model: WindowModel): Views | undefined { return VIEWS.get(model) }

export type { Rectangle } from './window-stack.js'

/** The options `window` was constructed with; `undefined` for what is no window of a model here. */
export function windowOptions (window: unknown): object | undefined {
  return (window as { [STATE]?: State } | null | undefined)?.[STATE]?.options
}

/** The window model's own answers beside `WindowModel`: its windows of either class. */
export interface PaintedModel {
  readonly BaseWindow: new (options?: object) => object
}

export const createWindowModel = ((env: WindowEnv, beside: WindowModelOptions = {}) => {
  const listed = env.config?.pages ?? []
  /** `true` for a build whose first window has more than one page. */
  const manyPages = env.config?.pageFrames ?? listed.filter((page) => !page.hidden).length > 1
  const windows: BaseWindow[] = []
  let windowsMade = 0
  /** The frames of windows, by their element: each document that joins from one is that window's page. */
  const frames = new Map<object, {
    readonly owner: BrowserWindowLike
    readonly contents: WebContents
    readonly webSecurity: boolean
    readonly path: () => string | undefined
    readonly join: (frame: FrameJoin) => void
  }>()
  /**
   * The pages of later windows and views that have loaded a listed page and wait for its frame, oldest first, each
   * with the frame's element: `owner` is what `getCurrentWindow()` answers in the page.
   */
  const waiting: Array<{
    readonly owner: BrowserWindowLike
    readonly contents: WebContents
    readonly webSecurity: boolean
    readonly path: string
    readonly element: unknown
    readonly join: (frame: FrameJoin) => void
  }> = []
  let contentsMade = 1

  const tabHost = Promise.resolve(env.page)
  /** The first window's frame, once it has one. */
  let tabFrame: PageSeat | undefined
  // The first window's page, which `replace` can move to another seat.
  const tabSeat = createReplaceableSeat({
    foreign: false,
    realm: () => env.global,
    host: () => env.page,
    whenHost: () => tabHost,
    window: () => windows.find((each) => each.id === 1),
    accept: (address, options) => {
      if (!framesFirst(address)) return
      const window = windows[0] as BrowserWindow
      const seat = framedSeat(window, true, {})
      tabFrame = seat
      tabSeat.replace(seat)
      // The tab's own page never runs from here on: main runs behind the frame.
      env.page.discard?.()
      seat.onMove?.(() => {
        const realm = seat.realm()
        if (realm !== undefined) stack.bindTab(realm)
      })
      addStyle(env.global, 'html > body { display: none !important }')
      const { color } = window[STATE]
      if (color !== undefined) seat.paint?.(color)
      seat.accept(address, options)
    }
  })

  /** `address` with no query and no hash. */
  const bare = (address: string): string => address.replace(/[?#].*$/s, '')
  /** The tab's own page, for the address it was loaded with and the one it is at, which need not end with its path. */
  const tabPage = (address: string): { readonly path: string } | undefined => {
    if (tabFrame !== undefined) return undefined
    return [tab.getURL(), env.global.location?.href ?? ''].some((own) => own !== '' && bare(own) === bare(address)) ? listed[0] : undefined
  }

  const opens = createPageOpens({
    pageOf: (url, opener, page) => {
      let at: URL
      try { at = new URL(url) } catch { return undefined }
      const here = page.location?.href ?? ''
      // The page knows the site's address, and main the app's: the window gets the one its opener has.
      if (at.origin !== 'null' && at.origin === (env.global.location as { origin?: string } | undefined)?.origin) {
        return matchPage(url, listed) === undefined && tabPage(url) === undefined ? undefined : arrivedAddress((opener as WebContents).getURL(), here, at)
      }
      return otherSite(env.global, url) || written(url) || matchPage(url, listed) === undefined ? undefined : url
    },
    create: (options) => new BrowserWindow(options),
    ownerOf: (opener) => {
      const window = BrowserWindow.fromWebContents(opener)
      return window === null ? undefined : { window, webPreferences: (window[STATE].options as WindowOptions).webPreferences ?? {} }
    },
    viewOf: (window) => {
      const half = (window as BrowserWindow)[STATE].painted
      return half?.system?.window ?? (half?.frame as HTMLIFrameElement | undefined)?.contentWindow ?? undefined
    },
    report: env.report
  })
  const pageEnv: WindowEnv = env.config === null ? env : { ...env, openPage: opens.open }
  const tab = new WebContents(pageEnv, 1, tabSeat)

  /** Whether the first window's page runs in a frame of the tab, for its first load of `address`. */
  const framesFirst = (address: string): boolean => {
    if (env.config === null || env.page.held !== true || env.global.document === undefined) return false
    if (written(address) || otherSite(env.global, address)) return true
    let at: URL | undefined
    try { at = new URL(address) } catch {}
    const served = at !== undefined && beside.schemes?.()?.handles(at) === true
    const page = listedPage(address, listed, served)
    if (served && page === undefined) return true
    return page !== undefined && (manyPages || page !== listed[0])
  }

  /** The pages this site's windows keep in the tab: ones a window of the system could not serve (`hide`, a kept `close`, views). */
  const KEPT = `${PARTITION_ROOT}painted-windows`
  const kept = (): string[] => {
    try {
      const list = JSON.parse((env.global as { localStorage?: Storage }).localStorage?.getItem(KEPT) ?? '[]') as unknown
      return Array.isArray(list) ? list as string[] : []
    } catch { return [] }
  }
  const keepPainted = (url: string): void => {
    const path = new URL(url).pathname
    try { (env.global as { localStorage?: Storage }).localStorage?.setItem(KEPT, JSON.stringify([...new Set([...kept(), path])])) } catch {}
  }
  /** Set once the person refused a window: none is asked for again until the tab is loaded anew. */
  let unasked = false

  /**
   * A window of the system for `window`'s first page, at `url`, where it is one a person would be shown apart: made
   * during a click or a key press, with a frame, not modal, and large enough to read. One made hidden counts only
   * where it waits for `ready-to-show`: an app also loads pages in windows it never shows.
   */
  const systemFor = (window: BrowserWindow) => (url: string) => {
    const half = window[STATE].painted
    const given = window[STATE].options as { show?: unknown, frame?: unknown, transparent?: unknown, focusable?: unknown }
    if (half === undefined || unasked || !hasSystemWindows(env.orivon) || (env.global.navigator as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation?.isActive !== true ||
      (given.show === false && window.listenerCount('ready-to-show') === 0) ||
      given.frame === false || given.transparent === true || given.focusable === false || half.settings.modal ||
      half.settings.width < 360 || half.settings.height < 240 || kept().includes(new URL(url).pathname)) return undefined
    const { width, height, x, y } = half.settings
    const place = openSystemWindow(env.global, url, { width, height, x, y })
    if (place === undefined) {
      unasked = true
      return undefined
    }
    half.system = place
    stack.paint()
    return {
      place,
      looked: () => { window[STATE].painted?.looked() },
      refused: () => {
        unasked = true
        half.system = undefined
        stack.paint()
      },
      gone: () => { window[GONE]() }
    }
  }

  /** The window's page leaves its window of the system for a frame, and stays in the tab from then on. */
  const home = (window: BaseWindow): void => {
    const half = window[STATE].painted
    const seat = window[STATE].seat
    if (half?.system === undefined) return
    let at: string | undefined
    // Unreadable where the window shows another site: that page is not one to keep.
    try { at = (half.system.window as unknown as { location?: Location }).location?.href } catch {}
    if (at !== undefined && at !== 'about:blank') keepPainted(at)
    half.system = undefined
    seat?.home?.()
    stack.paint()
  }

  /** The script a page that is not the app's own starts with. */
  const runtimeAddress = env.config === null ? undefined : siteUrl(env.global, env.config.runtime)

  /** The seat of a window's page in a frame: empty until the window's first address is accepted. */
  /** The app's schemes as a page of `contents` asks them: heard by the hooks of its session, which it may choose after this. */
  const heardSchemes = (contents: () => WebContents) => (): SchemeTable | undefined => {
    const table = beside.schemes?.()
    return table === undefined ? undefined : heardBy(table, () => webRequestHooks((contents() as { session?: { webRequest?: unknown } }).session?.webRequest), contents())
  }

  const framedSeat = (window: BrowserWindow, full: boolean, size: Pick<WindowOptions, 'width' | 'height'>): PageSeat => createFramedSeat({
    tab: env.global,
    orivon: env.orivon,
    id: window.id,
    full,
    size,
    scripts: () => scriptsOf(window.webContents),
    pages: listed,
    same: tabPage,
    window: () => window,
    // The served page's own requests are heard by the hooks of the window's session, which it may choose after this.
    schemes: heardSchemes(() => window.webContents),
    served: beside.served,
    runtime: runtimeAddress,
    ipc: () => pageHasNode((window[STATE].options as WindowOptions).webPreferences, env.app.sandboxed()) ? sideOf(window.webContents) : undefined,
    network: (page, origin, allows) => { beside.openToOtherOrigins?.(page, window.webContents, { origin, cors: window[STATE].webSecurity, apart: true, allows }) },
    register: (element, path, join) => {
      frames.set(element, { owner: window, contents: window.webContents, webSecurity: window[STATE].webSecurity, path, join })
      return () => { frames.delete(element) }
    },
    closed: () => { window.destroy() },
    system: full ? undefined : systemFor(window),
    framed: full
      ? (element) => {
          tabElement = element
          stack.paint()
        }
      : (element) => { window[STATE].painted?.attach(element) },
    failed: (address) => { failedLoad(window.webContents, address, window.webContents.mainFrame, env.report) },
    moved: full ? () => { if (tabFrame !== undefined) tabSeat.replace(tabFrame) } : undefined,
    report: env.report
  })

  /**
   * Reports a frame whose document has loaded with no boot in it having joined: the page is not a file of the site,
   * or is not one the build fitted. A boot joins as it is evaluated, before its document can have loaded, so a
   * document that has loaded unjoined never joins, and its window or view goes on waiting. The empty document a frame
   * begins with is not its page yet.
   */
  const watchFrame = (element: HTMLIFrameElement, who: string, path: string, joined: () => boolean, failed: () => void): void => {
    let told = false
    element.addEventListener('load', () => {
      if (told || joined()) return
      try {
        if (element.contentWindow?.location.href === 'about:blank') return
      } catch {
        // A document of another origin stands where the page should be: it is not the app's, and cannot join.
      }
      told = true
      failed()
      env.report(refuse('BrowserWindow.loadURL', 'desktop-shell',
        `${who} loaded '${path}' in its frame, and the page did not join the app, so it never finishes loading. ` +
        'The page of a later window is a file of the Web3site that a build listed and fitted, as is a view\'s: it starts with the boot, which joins the app from the frame.'))
    })
  }

  /** The first window's frame, once its page is in one. */
  let tabElement: HTMLElement | undefined

  const placed: Array<() => void> = []
  const stack = new WindowStack({
    tab: env.global,
    theme: () => env.electron().nativeTheme as LayerTheme | undefined,
    task: env.task,
    report: env.report,
    appEvent: (name, window) => { try { env.app.app.emit(name, electronEvent(), window) } catch (error) { env.report(error) } },
    changed: () => {
      views.layout()
      for (const listener of placed) listener()
    },
    tabFocus: () => { if (windows[0]?.id === 1) tabFocusMoved(windows[0]) },
    // A modal child of the first window takes the pointer and the keys from its page.
    tabElements: () => [tabElement ?? (env.global.document as { body?: Element } | undefined)?.body]
  })

  const appName = (): string => {
    try { return (env.app.app as { getName?: () => string }).getName?.() ?? '' } catch { return '' }
  }

  const BaseWindow = createBaseWindow({
    tab: env.global,
    views: () => views,
    tabBlurred: () => stack.active !== null,
    focusTab: () => { stack.focus(null) },
    parentOf: (window) => {
      const parent = window[STATE].painted?.parent
      if (parent === undefined) return null
      return windows.find((each) => parent === 'tab' ? each.id === 1 : each[STATE].painted === parent) ?? null
    },
    childrenOf: (window) => windows.filter((each) => {
      const parent = each[STATE].painted?.parent
      return parent !== undefined && (window.id === 1 ? parent === 'tab' : parent === window[STATE].painted)
    }),
    setParentOf: (window, parent) => { window[STATE].painted?.setParent(parentFor(parent)) },
    defaultTitle: (options) => {
      const { title } = options as WindowOptions
      return typeof title === 'string' ? title : appName()
    },
    forget: (window) => {
      windows.splice(windows.indexOf(window), 1)
      for (let at = waiting.length - 1; at >= 0; at--) if (waiting[at]?.owner === window as unknown) waiting.splice(at, 1)
      if (window instanceof BrowserWindow) destroyContents(window.webContents)
    },
    closingTab: (window) => closeTab(window),
    // Only a `BrowserWindow` was announced as created.
    closed: (window) => { if (window instanceof BrowserWindow) env.app.windowClosed(window) }
  })

  const parentFor = (parent: unknown): PaintedWindow | 'tab' | undefined => {
    if (!(parent instanceof BaseWindow) || parent[STATE].destroyed) return undefined
    return parent[STATE].painted ?? 'tab'
  }

  /** The icon a window shows: the one its options or `setIcon` gave, where it can be read as an image, else its page's. */
  const iconOf = (window: BaseWindow): string | undefined => {
    const given = (window[STATE].options as { icon?: { toDataURL?: () => string } | string }).icon
    const own = typeof given === 'object' ? given?.toDataURL?.() : undefined
    if (own !== undefined && own.length > 30) return own
    const document = window[STATE].seat?.realm()?.document as Document | undefined
    return document?.querySelector?.<HTMLLinkElement>('link[rel~="icon" i]')?.href
  }

  /** Whether the app said how large its window is or where it stands. */
  const unplaced = (given: Record<string, unknown>): boolean => ['width', 'height', 'x', 'y', 'center'].every((name) => given[name] === undefined)

  /** `true` once the first window has closed: the tab's page is blank and every window left is painted. */
  let tabClosed = false

  /** A splash screen, as its options tell it: one with no frame of a window's, or never shown. */
  const splash = (window: BaseWindow): boolean => {
    const given = window[STATE].options as { frame?: unknown, transparent?: unknown }
    return given.frame === false || given.transparent === true
  }

  /** The first window goes: before its page does, the tab is left blank; after it, the other windows have the tab. */
  const closeTab = (window: BaseWindow): (() => void) => {
    tabClosed = true
    blankFirstPage(env.global, window[STATE].seat?.realm(), appName())
    return () => { stack.closeTab(splash(window)) }
  }

  /** Makes a later window's painted half, over what its options say. */
  const painted = (window: BaseWindow): PaintedWindow => {
    const state = window[STATE]
    const given = state.options as WindowOptions & Record<string, unknown>
    const made = stack.create({
      id: window.id,
      window,
      title: () => window.getTitle(),
      icon: () => iconOf(window),
      close: () => { window.close() },
      home: () => { home(window) },
      document: () => window[STATE].seat?.realm()?.document as Document | undefined,
      unplaced: unplaced(given),
      frameless: given.frame === false || (given.titleBarStyle !== undefined && given.titleBarStyle !== 'default')
    }, readSettings(given), state.shown, parentFor(given.parent))
    state.painted = made
    // A window opened on a tab nothing else is in is shown as the tab's own page was: filling it.
    if (tabClosed && windows.every((each) => each === window || each[STATE].painted === undefined)) made.fill()
    if (given.fullscreen === true || given.kiosk === true) made.setFullScreen(true)
    // As a new window of a desktop does, a shown one takes the focus, once its maker has its listeners.
    if (state.shown) env.task(() => { if (!made.destroyed && made.visible) stack.focus(made) })
    return made
  }

  /** What a painted window does with each document its page shows: the pointer, and the title the page gives itself. */
  const follow = (window: BrowserWindow, seat: PageSeat): void => {
    const seen = new WeakSet<object>()
    seat.onMove?.(() => {
      const realm = seat.realm()
      const half = window[STATE].painted
      if (realm === undefined || half === undefined) return
      // By document: a window keeps its `window` object from one page to the next, and loses the listeners.
      const loaded = (realm.document as object | undefined) ?? realm
      if (seen.has(loaded)) return
      seen.add(loaded)
      // What `close` answered for the page before is not this page's.
      window[STAYED]()
      stack.bindPage(half, realm)
      half.system?.hearUnload(realm, () => window[UNLOADING](), () => { window[STAYED]() })
      const document = realm.document as Document | undefined
      const Observer = (realm as { MutationObserver?: typeof MutationObserver }).MutationObserver
      let last = ''
      const titled = (): void => {
        const title = document?.title ?? ''
        if (title === '' || title === last) { half.change(() => {}); return }
        const shown = window.getTitle()
        last = title
        const event = electronEvent()
        try { window.emit('page-title-updated', event, title, true) } catch (error) { env.report(error) }
        window[STATE].title = event.defaultPrevented ? shown : undefined
        half.change(() => {})
      }
      if (Observer !== undefined && document?.documentElement != null) {
        new Observer(titled).observe(document.documentElement, { subtree: true, childList: true, characterData: true })
      }
      // A page with an origin of its own says its title (`isolated-page.ts`).
      for (const type of ['DOMContentLoaded', 'orivon-title']) (realm as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.(type, titled)
      titled()
    })
  }

  class BrowserWindow extends BaseWindow implements BrowserWindowLike {
    /** Every `BrowserWindow` constructed, in order. */
    static getAllWindows (): BrowserWindow[] { return windows.filter((window) => window instanceof BrowserWindow) as BrowserWindow[] }
    /** The window that has the focus, or `null`. */
    static getFocusedWindow (): BrowserWindow | null { return BrowserWindow.getAllWindows().find((window) => window.isFocused()) ?? null }
    static fromWebContents (contents: unknown): BrowserWindow | null { return BrowserWindow.getAllWindows().find((window) => window.webContents === contents) ?? null }
    static fromId (id: number): BrowserWindow | null { return BrowserWindow.getAllWindows().find((window) => window.id === id) ?? null }

    declare readonly id: number
    readonly webContents: WebContents

    constructor (options: object | null = {}) {
      super()
      const given = (options ?? {}) as WindowOptions
      const ordinal = ++windowsMade
      const preload = given.webPreferences?.preload
      const webSecurity = given.webPreferences?.webSecurity !== false
      Object.assign(this, { id: ordinal })
      const seat = ordinal === 1 ? tabSeat : framedSeat(this, false, given)
      this.webContents = ordinal === 1 ? tab : new WebContents(pageEnv, ++contentsMade, seat)
      // What Electron kept there up to 11, and an app of that age tells its windows apart by.
      // orivon:locked-global -- the window's own webContents, made above, never a page global
      Object.defineProperty(this.webContents, 'browserWindowOptions', { value: given, configurable: true, enumerable: false, writable: true })
      chooseSession(this.webContents, given.webPreferences, env.app.sandboxed())
      keepPictureOptions(this.webContents, given.webPreferences, given.transparent === true)
      guests.host(this.webContents, given.webPreferences as Preferences | null | undefined)
      if (typeof preload === 'string' && preload.startsWith('/')) {
        const own = beside.windowPreload?.(preload)
        if (own !== undefined) choosePreloads(this.webContents, [own], false)
      }
      Object.assign(this, {
        [STATE]: {
          seat: ordinal === 1 ? seat : refusable(this, seat),
          preload: typeof preload === 'string' ? preload : undefined,
          webSecurity,
          options: given,
          painted: undefined,
          shown: given.show !== false,
          destroyed: false,
          color: undefined,
          title: undefined,
          screen: ordinal === 1 ? createFullScreen(() => seat.foreign ? env.global : seat.realm(), () => seat.realm()) : undefined,
          simple: false,
          kiosk: false,
          normal: undefined
        } satisfies State
      })
      windows.push(this)
      if (ordinal > 1) {
        follow(this, seat)
        painted(this)
      }
      // The page's own `window.close()` closes its window, as in Electron; a browser refuses it for a tab.
      if (ordinal === 1 && env.global.document !== undefined) (env.global as { close?: () => void }).close = () => { if (!this.isDestroyed()) this.close() }
      if (!webSecurity && ordinal === 1) beside.openToOtherOrigins?.(env.global, this.webContents)
      if (ordinal === 1) beside.pageRealm?.(env.global, this.webContents)
      // A page with no boot was not built from an app whose windows say what their pages have.
      if (ordinal === 1 && (env.config !== null || given.webPreferences?.webviewTag === true)) {
        // Main has its listeners by the time its page is let go.
        this.webContents.once('did-start-loading', () => { if (tabFrame === undefined) guests.join(env.global, this.webContents) })
      }
      if (typeof given.backgroundColor === 'string') this.setBackgroundColor(given.backgroundColor)
      env.app.windowCreated(this)
    }

    /** What `close` answered as the person's close was about to take the page. */
    #heard: { readonly prevented: boolean } | undefined

    /** Emits `close` for the person's own close, and answers whether it was prevented; a listener that throws is reported. */
    #saysClose (): boolean {
      const event = electronEvent()
      try { this.emit('close', event) } catch (error) { env.report(error) }
      return event.defaultPrevented
    }

    /** The person is closing the window of the system, and its page is still alive: what becomes of the page. */
    [UNLOADING] (): UnloadAnswer {
      if (this[STATE].destroyed || this.listenerCount('close') === 0) return undefined
      const prevented = this.#saysClose()
      // Destroyed or hidden by the listener: the page has nothing left to ask about.
      if (this[STATE].destroyed || this[STATE].painted?.system === undefined) return 'go'
      this.#heard = { prevented }
      return prevented ? 'stay' : undefined
    }

    /** The person kept the page: the next close is heard anew. */
    [STAYED] (): void { this.#heard = undefined }

    /**
     * The person closed the window of the system: it is gone. Where the page's going said `close`, it is not said
     * again, and a page the browser asked about and the person left closes the window. A window that went without a
     * word says it now, and a listener that keeps it gets it back in the tab, hidden.
     */
    [GONE] (): void {
      if (this[STATE].destroyed) return
      // `#heard` is left only where the page went after `close`: not prevented, or prevented and then left by the person.
      const prevented = this.#heard === undefined && this.#saysClose()
      this.#heard = undefined
      if (this[STATE].destroyed) return
      if (!prevented) { this.closed(); return }
      // `hide` from the listener has done this already.
      const half = this[STATE].painted
      if (half?.system !== undefined) {
        this[STATE].shown = false
        half.shown = false
        stack.leave(half)
        home(this)
      }
    }

    override getTitle (): string {
      if (this[STATE].painted === undefined) return this.webContents.getTitle()
      return this[STATE].title ?? (this.webContents.getTitle() || super.getTitle())
    }

    override setTitle (title: string): void {
      const half = this[STATE].painted
      if (half !== undefined) {
        super.setTitle(title)
        const own = half.system === undefined ? undefined : this[STATE].seat?.realm()?.document
        if (own !== undefined) own.title = String(title)
        return
      }
      const document = this[STATE].seat?.realm()?.document
      if (document !== undefined) document.title = String(title)
    }

    override focus (): void {
      super.focus()
      if (this[STATE].painted === undefined) this.webContents.focus()
    }

    // What a window forwards to its `webContents`.
    send (channel: string, ...args: unknown[]): void { this.webContents.send(channel, ...args) }
    loadURL (url: string, options?: unknown): Promise<void> { return this.webContents.loadURL(url, options) }
    loadFile (path: string, options?: unknown): Promise<void> { return this.webContents.loadFile(path, options) }
    getURL (): string { return this.webContents.getURL() }
    reload (): void { this.webContents.reload() }
    reloadIgnoringCache (): void { this.webContents.reload() }
    openDevTools (options?: unknown): void { this.webContents.openDevTools(options) }
    closeDevTools (): void { this.webContents.closeDevTools() }
    toggleDevTools (): void { this.webContents.toggleDevTools() }
    isDevToolsOpened (): boolean { return this.webContents.isDevToolsOpened() }

    /** `close`, which a listener may prevent, then the page's `beforeunload`, then the window goes and `closed` fires. */
    override close (): void {
      if (this[STATE].destroyed) return
      const event = electronEvent()
      this.emit('close', event)
      if (!event.defaultPrevented && this[ASK_PAGE]()) this.closed()
    }

    /** Whether the page lets the window go. One that asks to stay is overruled by `preventDefault()` on `will-prevent-unload`, as in Electron. */
    [ASK_PAGE] (): boolean {
      const state = this[STATE]
      if (state.destroyed || !pageRefuses(state.seat?.realm())) return true
      const event = electronEvent()
      this.webContents.emit('will-prevent-unload', event)
      return event.defaultPrevented
    }
  }

  /** A later window's seat: one whose first address is refused is not painted, as it has no page to show. */
  const refusable = (window: BrowserWindow, seat: PageSeat): PageSeat => {
    const accept = seat.accept.bind(seat)
    return Object.assign(seat, {
      accept: (address: string, options?: unknown): void => {
        try { accept(address, options) } catch (error) {
          const half = window[STATE].painted
          if (half !== undefined && half.frame === undefined) {
            half.refused = true
            stack.paint()
          }
          throw error
        }
      }
    })
  }

  /** A `BaseWindow` made by the app itself: the first is the tab, a later one is painted with no page. */
  class Plain extends BaseWindow {
    constructor (options: object | null = {}) {
      super()
      const given = (options ?? {}) as WindowOptions
      const ordinal = ++windowsMade
      Object.assign(this, {
        id: ordinal,
        [STATE]: {
          seat: undefined,
          preload: undefined,
          webSecurity: true,
          options: given,
          painted: undefined,
          shown: given.show !== false,
          destroyed: false,
          color: typeof given.backgroundColor === 'string' ? given.backgroundColor : undefined,
          title: undefined,
          screen: undefined,
          simple: false,
          kiosk: false,
          normal: undefined
        } satisfies State
      })
      windows.push(this)
      if (ordinal > 1) painted(this)
    }

    static getAllWindows (): BaseWindow[] { return [...windows] }
    static getFocusedWindow (): BaseWindow | null { return windows.find((window) => window.isFocused()) ?? null }
    static fromId (id: number): BaseWindow | null { return windows.find((window) => window.id === id) ?? null }
  }
  Object.defineProperty(Plain, 'name', { value: 'BaseWindow' })
  Object.defineProperty(BaseWindow, 'name', { value: 'BaseWindow' })
  Object.defineProperty(BrowserWindow, 'name', { value: 'BrowserWindow' })

  /** Where the page of `window` stands in the tab; `undefined` for a later window painted nowhere. */
  const areaOf = (window: BaseWindow): Area | undefined => {
    const { id, [STATE]: state } = window
    if (id === 1 && !state.destroyed) {
      const view = env.global as { innerWidth?: number, innerHeight?: number }
      return { x: 0, y: 0, width: view.innerWidth ?? 0, height: view.innerHeight ?? 0, shown: true, z: 2147483000, opacity: 1, inert: stack.blocked('tab') }
    }
    const half = state.painted
    // A view is drawn in the tab: a window that has one is painted there.
    if (half?.system !== undefined && views.draws(window as unknown as BrowserWindowLike)) env.task(() => { home(window) })
    return half === undefined ? undefined : stack.area(half)
  }

  const windowOf = (contents: WebContents): BrowserWindow | undefined => BrowserWindow.getAllWindows().find((window) => window.webContents === contents)

  const guests: Guests = createGuests({
    tab: env.global,
    session: (preferences) => sessionFor(pageEnv, preferences),
    contents: (seat, preferences, popups) => {
      const contents = new WebContents(popups ? pageEnv : { ...pageEnv, openPage: () => ({ view: null }) }, ++contentsMade, seat)
      chooseSession(contents, preferences, env.app.sandboxed())
      guests.host(contents, preferences)
      return contents
    },
    seat: ({ contents, preferences, framed, closed }) => createFramedSeat({
      tab: env.global,
      orivon: env.orivon,
      id: contentsMade + 1,
      full: false,
      scripts: () => scriptsOf(contents()),
      pages: listed,
      same: tabPage,
      window: () => undefined,
      session: () => (contents() as { session?: unknown }).session,
      schemes: heardSchemes(contents),
      served: beside.served,
      runtime: runtimeAddress,
      ipc: () => pageHasNode(preferences, env.app.sandboxed()) ? sideOf(contents()) : undefined,
      network: (page, origin, allows) => { beside.openToOtherOrigins?.(page, contents(), { origin, cors: preferences.webSecurity !== false, apart: true, allows }) },
      register: (element, path, join) => {
        frames.set(element, { owner: new ViewWindow(contents()), contents: contents(), webSecurity: preferences.webSecurity !== false, path, join })
        return () => { frames.delete(element) }
      },
      framed,
      closed,
      failed: (address) => { failedLoad(contents(), address, contents().mainFrame, env.report) },
      report: env.report
    }),
    area: (host) => {
      const window = windowOf(host)
      // A `<webview>`'s guest is drawn in the tab too.
      if (window?.[STATE].painted?.system !== undefined) env.task(() => { home(window) })
      return window === undefined ? views.areaOf(host) : areaOf(window)
    },
    focused: (host) => { stack.focus(windowOf(host)?.[STATE].painted ?? null) },
    preload: (path) => {
      if (beside.preload === undefined) throw refuse('<webview preload>', 'desktop-shell', `'${path}': this page was not built from an app's main process, so no file of it was bundled as a preload script.`)
      return beside.preload(path)
    },
    preloadWith: choosePreloads,
    created: (contents) => { announce(contents) },
    report: env.report
  })

  const announce = (contents: WebContents): void => { try { env.app.app.emit('web-contents-created', electronEvent(), contents) } catch (error) { env.report(error) } }

  const views = createViews({
    orivon: env.orivon,
    tab: env.global,
    listed,
    contents: (seat, preferences) => {
      const contents = new WebContents(pageEnv, ++contentsMade, seat)
      chooseSession(contents, preferences, env.app.sandboxed())
      keepPictureOptions(contents, preferences as { offscreen?: unknown } | undefined)
      guests.host(contents, preferences as Preferences | undefined)
      return contents
    },
    others: () => guests.contents(),
    join: async ({ element, path, contents, owner, webSecurity }) => await new Promise<FrameJoin>((resolve) => {
      waiting.push({ owner, contents, webSecurity, path, element, join: resolve })
      watchFrame(element, `the view of webContents ${String(contents.id)}`, path, () => !waiting.some((entry) => entry.element === element),
        () => { failedLoad(contents, contents.getURL(), contents.mainFrame, env.report) })
    }),
    openPage: beside.openToOtherOrigins === undefined ? undefined : (realm, contents, page) => { beside.openToOtherOrigins?.(realm, contents, page) },
    windows: () => windows,
    area: (window) => areaOf(window as BaseWindow),
    runtime: runtimeAddress,
    schemes: beside.schemes,
    first: () => windows[0] as unknown as BrowserWindowLike | undefined,
    sizeOf: (window) => {
      const [width = 0, height = 0] = (window as unknown as BaseWindow).getContentSize()
      return { width, height }
    },
    task: env.task,
    report: env.report,
    created: announce
  })

  /**
   * The frame is the window's whose element it says it is in (`frameElement`). A realm that names no element is
   * matched by its page, as a window's address is: by the listed path its own address ends with, oldest first.
   */
  const adopt = (frame: FrameJoin): FrameSeat => {
    const { href, pathname } = frame.global.location ?? { href: '', pathname: '' }
    // A window of the system is matched by itself, as a frame is by its element.
    const element = frame.global.frameElement ?? (frames.has(frame.global) ? frame.global : null)
    let entry = element == null ? undefined : frames.get(element)
    if (entry === undefined) {
      const at = waiting.findIndex((waited) => element == null ? matchPage(href, [waited]) !== undefined : waited.element === element)
      const waited = waiting[at]
      if (waited !== undefined) waiting.splice(at, 1)
      entry = waited === undefined ? undefined : { ...waited, path: () => waited.path }
    }
    if (entry === undefined && element == null) {
      entry = [...frames.values()].find((each) => { const path = each.path(); return path !== undefined && matchPage(href, [{ path }]) !== undefined })
    }
    if (entry === undefined) {
      throw refuse('BrowserWindow', 'invalid-usage',
        `a frame at '${pathname}' asked to join the app, and no window that loaded that page is waiting for one.`)
    }
    if (!entry.webSecurity) beside.openToOtherOrigins?.(frame.global, entry.contents)
    // What the page's own `window.close()` closes is its window, as in Electron.
    const owner = entry.owner as BrowserWindowLike & { close?: () => void }
    const browserClose = (frame.global as { close?: () => void }).close?.bind(frame.global)
    if (owner.close !== undefined) (frame.global as { close?: () => void }).close = () => { if ((entry.owner as { isDestroyed?: () => boolean }).isDestroyed?.() !== true) owner.close?.() }
    const opener = opens.openerOf(entry.owner)
    const realm = frame.global
    // A window main made has no opener in Electron, and a window of the system has the tab for one until told.
    if (opener !== undefined || element === frame.global) Object.defineProperty(realm, 'opener', { configurable: true, enumerable: true, writable: true, value: opener ?? null })
    beside.pageRealm?.(frame.global, entry.contents)
    guests.join(frame.global, entry.contents)
    entry.join(element === frame.global && browserClose !== undefined ? { ...frame, close: browserClose } : frame)
    return { window: entry.owner, ipcRenderer: sideOf(entry.contents).ipcRenderer }
  }

  const model = {
    BrowserWindow,
    BaseWindow: Plain,
    tab,
    ipcRenderer: sideOf(tab).ipcRenderer,
    all: (): readonly BrowserWindow[] => BrowserWindow.getAllWindows(),
    adopt,
    expects: (global: RealmGlobal) => frames.has(global)
  }
  VIEWS.set(model, views)
  const half = (window: unknown): PaintedWindow | undefined => (window as { [STATE]?: State } | null | undefined)?.[STATE]?.painted
  const onScreen = (window: unknown): PaintedWindow | undefined => {
    const painted = half(window)
    return painted?.visible === true && !painted.minimized ? painted : undefined
  }
  PLACES.set(model, {
    own: (window) => half(window)?.system !== undefined,
    tabClosed: () => tabClosed,
    active: () => stack.active?.source.window,
    place: (window) => {
      const painted = onScreen(window)
      if (painted?.system === undefined) return painted?.local() ?? null
      // Measured in its own document, not the tab's.
      const { width, height } = painted.local()
      return { x: 0, y: 0, width, height }
    },
    realm: (window) => {
      if (onScreen(window) === undefined) return undefined
      const realm = (window as { [STATE]: State })[STATE].seat?.realm()
      return (realm?.document as { documentElement?: unknown } | undefined)?.documentElement == null ? undefined : realm
    },
    onChange: (listener) => { placed.push(listener) }
  })
  tellPageOrigin(env.global, () => model.all()[0]?.webContents.getURL())
  return model
}) satisfies CreateWindowModel
