// `webContents`: the page of one window, as main reaches it.
//
// Main and the page share a realm, so most members act on the page directly: its title, its address, its styles,
// its `eval`. Messages go through this object's end of the IPC bus. A load is `window-load.ts`'s. The page of a
// later window lives in a hidden frame, a realm that exists only once the frame's boot has joined; until then such a
// `webContents` has no document, and answers as an empty page would.
//
// What other files add to `electron` (`session`, `webFrame`) is read off the realm's `electron` module, which the
// env answers, at each use: a part imports no other file's exports.

import { bindBundledNames } from './preload-file.js'
import { refuseDestroyed } from './destroyed.js'
import type { BundleRef } from './boot-contract.js'
import { documentStarting } from './document-starting.js'
import { cookieAccess } from './session-cookies.js'
import { runEditCommand, type EditCommand } from './edit-commands.js'
import { EventEmitter } from './emitter.js'
import { cannotSeeDevTools, openDevTools, type MarksRealm } from './tab-marks.js'
import { refuse } from './errors.js'
import { pageFocused } from './focus-order.js'
import { addStyle } from './insert-css.js'
import { createNavigationHistory, createPageHistory, type NavigationHistory, type PageHistory } from './navigation-history.js'
import { createContentsEvents, type ContentsEvents } from './web-contents-events.js'
import { createMainFrame, type WebFrameMain } from './web-frame-main.js'
import { createDebugger, type ElectronDebugger } from './web-contents-debugger.js'
import { createPageAudio, type PageAudio } from './page-audio.js'
import type { CreateWindowModel, EventName, IpcMainLike, IpcSide, Listener, RealmGlobal, WebContentsLike } from './seams.js'
import { unimplementedMember } from './unimplemented.js'
import { keepBrowserOpen, OWN_TARGETS, type PageOpens } from './window-open.js'
import { APP_ADDRESS, createPageLoad, fileAddress, type LoadFileOptions, type PageLoad, type PageSeat, type PageWindow } from './window-load.js'

/** What the window model's factory is given. */
export type WindowEnv = Parameters<CreateWindowModel>[0] & {
  /** Makes a window of the app for a page of its own that a page opens (`window-open.ts`); `undefined` for any other address. */
  readonly openPage?: PageOpens['open']
}

type OpenHandler = Parameters<WebContentsLike['setWindowOpenHandler']>[0]
/** What the handler is asked about, without the page that asks: `watchOpens` adds that as `referrer`. */
type OpenRequest = Parameters<OpenHandler>[0]

interface State {
  readonly env: WindowEnv
  readonly contents: WebContents
  readonly seat: PageSeat
  readonly side: IpcSide
  readonly load: PageLoad
  /** `getURL()` of the `webContents`. */
  readonly url: () => string
  /** The moves and counts of the page's history (`navigation-history.ts`). */
  readonly history: PageHistory
  /** What `insertCSS` added, by the key it answered. */
  readonly styles: Map<string, () => void>
  readonly audio: PageAudio
  events: ContentsEvents | undefined
  opener: OpenHandler | undefined
  /** The realm whose `open` and clicks are put to `opener`. */
  watched: RealmGlobal | undefined
  userAgent: string | undefined
  zoom: number
  /** What `session` answers where the runtime has no session: every member of it throws by name. */
  noSession: object | undefined
  /** `true` once `close()` took a view's page away. */
  destroyed: boolean
  /** Cuts the page's side of the IPC bus, as its document goes. */
  readonly leave: () => void
  /** `debugger`, made at the first read. */
  debug: ReturnType<typeof createDebugger> | undefined
  /** What the page of a `<webview>` runs before its scripts, in the place of the window's preload. */
  preloads: readonly BundleRef[] | undefined
  /** `true`: the page's scripts have nothing of Node and no `orivon`. */
  bare?: boolean | undefined
  /** `webPreferences` leave the preloads out of the sandbox, as Electron decides it. */
  nodeModules: boolean
  /** The session the window's `webPreferences` names: `session` itself, or the `partition` it names; neither for the default one. */
  chosen: SessionChoice
}

/** What of a window's `webPreferences` names its session. */
export interface SessionChoice {
  /** With `nodeIntegration`, whether the preloads are sandboxed. */
  readonly sandbox?: unknown
  readonly nodeIntegration?: unknown
  readonly session?: unknown
  readonly partition?: unknown
}

// An ordinary property under a symbol, as the emitter keeps its listeners: a member called through a Proxy around
// the object still finds it, and no key of the object shows it.
const STATE = Symbol('orivon.electron.webContents')

let inserted = 0

/** A zoom level is a power of this factor, as Chromium's and `webFrame`'s are. */
const LEVEL_STEP = 1.2

/** The realm's `electron` module, once the runtime has composed it. */
function electronOf (env: WindowEnv): Record<string, unknown> | undefined {
  try {
    return env.electron()
  } catch {
    return undefined
  }
}

interface WebFrameLike {
  getZoomFactor: () => unknown
  setZoomFactor: (factor: number) => void
}

/**
 * Runs `use` on the `webFrame` of the realm's runtime, so the page's zoom has one keeper. Answers `undefined` where
 * the page is a frame's, where the runtime has no `webFrame` with these two members, and where that one refuses the
 * call by name.
 */
function throughWebFrame<T> (state: State, use: (webFrame: WebFrameLike) => T): T | undefined {
  if (state.seat.foreign) return undefined
  const webFrame = electronOf(state.env)?.webFrame as Partial<WebFrameLike> | null | undefined
  if (typeof webFrame?.getZoomFactor !== 'function' || typeof webFrame.setZoomFactor !== 'function') return undefined
  try {
    return use(webFrame as WebFrameLike)
  } catch (error) {
    if ((error as { name?: unknown } | null)?.name === 'ElectronShimError') return undefined
    throw error
  }
}

/** The features with which `window.open` asks for a window of its own, where a browser would otherwise open a tab. */
const POPUP_FEATURE = /(^|,)\s*(popup|width|height|left|top|innerwidth|innerheight|screenx|screeny)\s*(=|,|$)/i

interface ClickLike {
  readonly defaultPrevented: boolean
  readonly button: number
  readonly target: unknown
  composedPath?: () => unknown[]
  preventDefault: () => void
}

/**
 * Puts the windows the page asks for to the handler main set: a `window.open` that names no target of the page's
 * own, and a click on a link whose target is `_blank` that the page's own listeners let through. `deny` opens
 * nothing (`window.open` answers `null`, the click is cancelled). `allow`, as no handler does, opens a page of the
 * app's own in a `BrowserWindow` (`window-open.ts`) and leaves any other address to the browser, which opens a tab or
 * refuses a popup by its own rule. For a window the handler itself opens while it is being asked
 * (`shell.openExternal(url)`, then `deny`), the browser is asked directly. Installed once per realm: as the page
 * starts where the app has a boot, else on the first handler.
 */
function watchOpens (state: State): void {
  const page = state.seat.realm() as PageWindow | undefined
  if ((state.opener === undefined && state.env.openPage === undefined) || page === undefined || state.watched === page) return
  state.watched = page
  let asking = false
  /** What becomes of a window asked for: `null` is denied, `undefined` is the browser's, and `view` is the `window` of one the app made. */
  const decide = (request: OpenRequest): { readonly view: object | null } | null | undefined => {
    if (asking) return undefined
    const handler = state.opener
    const referrer = { url: state.url(), policy: 'strict-origin-when-cross-origin' }
    let answer: { action?: unknown } | null | undefined
    if (handler !== undefined) {
      asking = true
      try {
        answer = handler({ ...request, referrer } as OpenRequest) as typeof answer
        if (answer?.action !== 'allow') {
          if (answer?.action !== 'deny') console.error("webContents.setWindowOpenHandler: the handler must answer an object whose 'action' is 'allow' or 'deny'. The window was denied.")
          return null
        }
      } catch (error) {
        state.env.report(error)
        return null
      } finally {
        asking = false
      }
    }
    return state.env.openPage?.(state.contents, page, { ...request, referrer, answer: answer as object | undefined })
  }

  const own = page.open
  if (typeof own === 'function') {
    keepBrowserOpen(page, own)
    // A plain assignment: the page may replace it, as it may the browser's own.
    page.open = function (...args: unknown[]): unknown {
      const [url, target, features] = args
      const name = target === undefined || target === null ? '' : String(target)
      if (OWN_TARGETS.has(name.toLowerCase())) return own.apply(page, args)
      const asked = features === undefined || features === null ? '' : String(features)
      let address = 'about:blank'
      if (url !== undefined && url !== null && url !== '') {
        try { address = new URL(String(url), page.document?.baseURI ?? page.location?.href).href } catch { address = String(url) }
      }
      const request: OpenRequest = {
        url: address,
        frameName: name.toLowerCase() === '_blank' ? '' : name,
        features: asked,
        disposition: POPUP_FEATURE.test(asked) ? 'new-window' : 'foreground-tab'
      }
      const decided = decide(request)
      return decided === null ? null : decided === undefined ? own.apply(page, args) : decided.view
    }
  }

  // On the window, in the bubble phase: after every listener of the page, so a click the page handled itself is not asked about.
  page.addEventListener?.('click', (event: ClickLike) => {
    if (event.defaultPrevented || event.button !== 0) return
    const from = (event.composedPath?.()[0] ?? event.target) as { closest?: (selector: string) => { href?: unknown, target?: unknown } | null } | null
    const link = from?.closest?.('a[href], area[href]')
    if (link === null || link === undefined || String(link.target).toLowerCase() !== '_blank') return
    if (decide({ url: String(link.href), frameName: '', features: '', disposition: 'foreground-tab' }) !== undefined) event.preventDefault()
  })
}

/** A session's member for a download one of its pages asks for (`session.ts`). */
const DOWNLOAD_FOR = Symbol.for('orivon.electron.sessionDownloadFor')
/** A `webContents`'s member that hears of a listener that came or went (`contents-pictures.ts`). */
const PAINT_HEARD = Symbol.for('orivon.electron.paintHeard')
/** A `webContents`'s member that makes a PDF of its page, or of a frame of it (`contents-pictures.ts`). */
const PRINT_PDF = Symbol.for('orivon.electron.printPdf')
/** A session's member for the bundles of its preload scripts (`session.ts`). */
const PRELOADS = Symbol.for('orivon.electron.sessionPreloads')

export class WebContents extends EventEmitter implements WebContentsLike {
  /** 1 for the tab's, counting up. */
  readonly id: number
  /** Hears this page's messages before `ipcMain` does. */
  readonly ipc: IpcMainLike
  /** The page as a frame (`web-frame-main.ts`), also `event.senderFrame` of its messages. Its `url` is `getURL()`; each `webContents` is a process of its own. */
  readonly mainFrame: WebFrameMain
  /** The entries of the site in the tab's history, and the moves through them. */
  readonly navigationHistory: NavigationHistory
  readonly [STATE]: State

  constructor (env: WindowEnv, id: number, seat: PageSeat) {
    super()
    const url = (): string => this.getURL()
    this.id = id
    this.mainFrame = createMainFrame({
      id,
      page: () => seat.realm(),
      url,
      destroyed: () => this.isDestroyed(),
      send: (channel, ...args) => { this.send(channel, ...args) },
      postMessage: (channel, message, transfer) => { this.postMessage(channel, message, transfer) },
      ipc: () => this.ipc,
      execute: async (code) => await this.executeJavaScript(code),
      reload: () => { this.reload() },
      videoFrame: (member, x, y, document) => { (this as unknown as Record<typeof member, (x: number, y: number, document?: Document) => void>)[member](x, y, document) },
      print: async (options, frame) => await (this as unknown as { [PRINT_PDF]: (...args: unknown[]) => Promise<unknown> })[PRINT_PDF](options, frame)
    })
    // The page of a later window is in another realm, which the bus asks for each time a message crosses.
    const side = env.ipc.join(this, () => seat.foreign ? seat.realm() : env.global)
    this.ipc = side.ipc
    let opened = false
    const open = (): void => {
      if (opened) return
      opened = true
      side.open()
    }
    const leave = (): void => { opened = false; side.reset() }
    const state: State = {
      env,
      contents: this,
      leave,
      seat,
      side,
      url,
      history: createPageHistory(() => seat.realm()),
      audio: createPageAudio(() => seat.realm()),
      events: undefined,
      load: createPageLoad(env, { contents: this, seat, frame: this.mainFrame, open, leave, starting: () => { state.debug?.newDocument(); watchOpens(state); documentStarting(env.app, this) }, before: () => cookieAccess((this.session as { cookies?: unknown } | undefined)?.cookies)?.loading(), ready: () => { state.events?.loaded() }, preloads: () => [...(this.session as { [PRELOADS]?: () => readonly BundleRef[] } | undefined)?.[PRELOADS]?.() ?? [], ...state.preloads ?? []], windowPreload: () => state.preloads === undefined, bare: () => state.bare === true, nodeModules: () => state.nodeModules === true }),
      styles: new Map(),
      opener: undefined,
      watched: undefined,
      userAgent: undefined,
      zoom: 1,
      noSession: undefined,
      destroyed: false,
      debug: undefined,
      preloads: undefined,
      chosen: {},
      nodeModules: false
    }
    this[STATE] = state
    state.events = createContentsEvents({
      contents: this,
      seat,
      url,
      frame: () => this.mainFrame,
      starting: () => state.load.address === '' || state.load.loading,
      quiet: () => state.load.moving,
      audible: () => state.audio.isAudible(),
      report: env.report
    })
    this.navigationHistory = createNavigationHistory(() => seat.realm(), url)
    seat.onMove?.(() => {
      state.watched = undefined
      watchOpens(state)
      state.audio.moved()
      state.events?.sync()
    })
    // A page nothing holds loads by itself, whether or not main ever loads a window: what it is sent flows from its own DOM ready.
    const host = seat.host()
    if (host !== undefined && !host.held) void host.whenDomReady().then(open)
    // A handler set before the frame of a later window exists takes effect as the frame joins, ahead of the frame's scripts.
    if (seat.foreign) void seat.whenHost().then(() => { watchOpens(state); state.audio.moved() }, () => {})
  }

  // What puts the page's listeners in place as a listener for one of its events comes and goes (`web-contents-events.ts`).
  override on (event: EventName, listener: Listener): this { super.on(event, listener); return heard(this) }
  override addListener (event: EventName, listener: Listener): this { super.addListener(event, listener); return heard(this) }
  override once (event: EventName, listener: Listener): this { super.once(event, listener); return heard(this) }
  override prependListener (event: EventName, listener: Listener): this { super.prependListener(event, listener); return heard(this) }
  override prependOnceListener (event: EventName, listener: Listener): this { super.prependOnceListener(event, listener); return heard(this) }
  override removeListener (event: EventName, listener: Listener): this { super.removeListener(event, listener); return heard(this) }
  override removeAllListeners (...which: [event?: EventName]): this { super.removeAllListeners(...which); return heard(this) }

  /**
   * The address the window was loaded with, as it was given; `''` before the first load. Once the page runs, its
   * own hash replaces the address's: a router that moves the page moves this answer with it.
   */
  getURL (): string {
    const { load, seat } = this[STATE]
    const { address } = load
    // The page of an `about:` or `data:` address answers that address: the `location` of the frame it was written into is not it.
    if (address === '' || /^(about|data):/i.test(address) || seat.host()?.held !== false) return address
    // A served page's history moves its address as Electron's does (`served-page.ts`).
    const realm = seat.realm() as { location?: { href?: string }, [APP_ADDRESS]?: (href: string) => string } | undefined
    const own = realm?.location?.href === undefined ? undefined : realm[APP_ADDRESS]?.(realm.location.href)
    if (own !== undefined) return own
    const hash = seat.realm()?.location?.hash
    if (hash === undefined) return address
    const at = address.indexOf('#')
    return (at === -1 ? address : address.slice(0, at)) + hash
  }

  /** The document's own title. */
  getTitle (): string { return this[STATE].seat.realm()?.document?.title ?? '' }

  /** Reaches the page's `ipcRenderer` listeners, in a later task; queued until the page's `dom-ready`. */
  send (channel: string, ...args: unknown[]): void { this[STATE].side.send(channel, ...args) }

  /** As `send`, with one message and the ports it moves, which the page reads off `event.ports`. */
  postMessage (channel: string, message: unknown, transfer?: readonly unknown[]): void { this[STATE].side.postMessage(channel, message, transfer) }

  /** Keeps `handler`: the windows the page asks for are put to it (`watchOpens`), each with its address, name, features, disposition and referrer. */
  setWindowOpenHandler (handler: OpenHandler): void {
    const state = this[STATE]
    state.opener = typeof handler === 'function' ? handler : undefined
    watchOpens(state)
  }

  /**
   * Loads the window's page under `url`, in the order `LOAD_EVENTS` states. Nothing is fetched for a window. A view
   * reads `baseURLForDataURL` of the options (`view-frame.ts`); no other option is read.
   */
  loadURL (url: string, options?: unknown): Promise<void> {
    return this[STATE].load.load(String(url), options)
  }

  /**
   * `loadURL` of the `file:` address of `path` under the app path, with the `query`, `search` and `hash` of `options`.
   * The app path is what `app.getAppPath()` answers, so the address agrees with one the app builds from it itself.
   */
  loadFile (path: string, options?: unknown): Promise<void> {
    const { env, load } = this[STATE]
    return load.load(fileAddress(env.app.app.getAppPath(), String(path), (options ?? {}) as LoadFileOptions))
  }

  /** A download of `url` in the window's session, as a click on a download link of the page makes one. */
  downloadURL (url: string, options?: { readonly headers?: Record<string, string> }): void {
    const session = this.session as { [DOWNLOAD_FOR]?: (url: string, contents: WebContents, options?: object) => void }
    session[DOWNLOAD_FOR]?.(String(url), this, options)
  }

  /** `true` from the call of `loadURL` until `did-stop-loading`. */
  isLoading (): boolean { return this[STATE].load.loading }

  /** As `isLoading`: the page is one frame, the main one. */
  isLoadingMainFrame (): boolean { return this.isLoading() }

  /** `true` once a view's `webContents` was closed, or a window's window destroyed. */
  isDestroyed (): boolean { return this[STATE].destroyed }

  /**
   * Closes a view's page: its frame goes, `destroyed` fires, and the `webContents` answers `isDestroyed()` with
   * `true` and refuses to load or run anything. The page of a window does nothing: a page cannot close its tab, and a
   * later window's page lives as long as the tab. The options are not read: no page here can stop its close.
   */
  close (_options?: unknown): void {
    const state = this[STATE]
    if (state.seat.close === undefined || state.destroyed) return
    destroyContents(this)
  }

  /** The page's DevTools protocol, as far as a page in a tab carries it out (`web-contents-debugger.ts`). */
  get debugger (): ElectronDebugger {
    const state = this[STATE]
    // The seat is asked at each command: the page may be in another realm by then.
    state.debug ??= createDebugger({ emulate: state.seat.emulate, contents: this, page: () => state.seat.realm() })
    return state.debug.debugger
  }

  /**
   * Runs `code` in the page's global scope with the page's own `eval`, in a later task, and once the page has
   * stopped loading. Resolves with its value, awaited if a promise; rejects with what it throws. There is one
   * world, so the code sees what the preload and the page's scripts defined.
   */
  async executeJavaScript (code: string, _userGesture?: boolean): Promise<unknown> {
    const { env, seat, load } = this[STATE]
    await new Promise<void>((resolve) => { env.task(resolve) })
    // After a load that failed with no page there, no load is coming to wait for.
    const stuck = (): boolean => load.failed && !load.loading && seat.host()?.held !== false
    if (!stuck() && (load.loading || seat.host()?.held !== false)) await new Promise<void>((resolve) => { this.once('did-stop-loading', () => { resolve() }) })
    const page = seat.realm() as PageWindow | undefined
    if (stuck() || typeof page?.eval !== 'function') throw refuse('webContents.executeJavaScript', 'invalid-usage', 'the page of this webContents has no eval to run the code with.')
    const text = String(code)
    bindBundledNames(page, text)
    return await page.eval(text)
  }

  /** Adds `css` to the page, past any policy of its own (`insert-css.ts`), and answers the key that removes it. The options are not read. */
  async insertCSS (css: string, _options?: unknown): Promise<string> {
    const state = this[STATE]
    const remove = state.seat.style?.(String(css)) ?? addStyle(state.seat.realm(), String(css))
    if (remove === undefined) throw refuse('webContents.insertCSS', 'invalid-usage', 'this webContents has no page yet to add the style to.')
    const key = `orivon-css-${String(++inserted)}`
    state.styles.set(key, remove)
    return key
  }

  /** Removes what `insertCSS` added under `key`. A key it never answered removes nothing. */
  async removeInsertedCSS (key: string): Promise<void> {
    const { styles } = this[STATE]
    styles.get(key)?.()
    styles.delete(key)
  }

  /** The editing commands of the page's focused document (`edit-commands.ts`). */
  undo (): void { edit(this, 'undo') }
  redo (): void { edit(this, 'redo') }
  cut (): void { edit(this, 'cut') }
  copy (): void { edit(this, 'copy') }
  paste (): void { edit(this, 'paste') }
  pasteAndMatchStyle (): void { edit(this, 'pasteAndMatchStyle') }
  delete (): void { edit(this, 'delete') }
  selectAll (): void { edit(this, 'selectAll') }
  unselect (): void { edit(this, 'unselect') }

  /** The page's own sound (`page-audio.ts`). */
  setAudioMuted (muted: boolean): void { this[STATE].audio.setMuted(Boolean(muted)) }
  isAudioMuted (): boolean { return this[STATE].audio.isMuted() }
  isCurrentlyAudible (): boolean { return this[STATE].audio.isAudible() }

  /**
   * Opening is the browser's to do, at a click or a key press; a page cannot close its developer tools or see whether
   * they are open, so `isDevToolsOpened` answers `false`.
   */
  openDevTools (_options?: unknown): void { openDevTools(this[STATE].env.global as MarksRealm, 'openDevTools') }
  closeDevTools (): void { cannotSeeDevTools(this[STATE].env.global as MarksRealm, 'closeDevTools') }
  toggleDevTools (): void { openDevTools(this[STATE].env.global as MarksRealm, 'toggleDevTools') }
  isDevToolsOpened (): boolean {
    cannotSeeDevTools(this[STATE].env.global as MarksRealm, 'isDevToolsOpened')
    return false
  }

  /** What `setUserAgent` was given, else the page's own. */
  getUserAgent (): string {
    const { userAgent, seat, env } = this[STATE]
    return userAgent ?? (seat.realm() ?? env.global).navigator?.userAgent ?? ''
  }

  /** Kept, and answered by `getUserAgent`. The header the browser sends is the browser's. */
  setUserAgent (userAgent: string): void { this[STATE].userAgent = String(userAgent) }

  /** Focuses the page, as far as a browser lets a page take focus. */
  focus (): void { (this[STATE].seat.realm() as PageWindow | undefined)?.focus?.() }

  /** Whether the page's document has the focus, as `BrowserWindow.isFocused` answers it: the window and its page are one here. */
  isFocused (): boolean { return pageFocused(this[STATE].seat.realm()?.document) }

  /** The page's history, in the entries of its own site (`navigation-history.ts`): the moves are `navigationHistory`'s. */
  canGoBack (): boolean { return this[STATE].history.canGoBack() }
  canGoForward (): boolean { return this[STATE].history.canGoForward() }
  canGoToOffset (offset: number): boolean { return this[STATE].history.canGoToOffset(offset) }
  goBack (): void { this[STATE].history.goBack() }
  goForward (): void { this[STATE].history.goForward() }
  goToOffset (offset: number): void { this[STATE].history.goToOffset(offset) }
  goToIndex (index: number): void { this[STATE].history.goToIndex(index) }

  /** Reloads the page: main goes on running. The tab's own page cannot be reloaded without it, so there the app starts over. */
  reload (): void {
    const { seat } = this[STATE]
    if (seat.reload !== undefined) seat.reload()
    else seat.realm()?.location?.reload()
  }

  reloadIgnoringCache (): void { this.reload() }

  getZoomFactor (): number {
    const state = this[STATE]
    if (state.seat.zoom !== undefined) return state.zoom
    return throughWebFrame(state, (webFrame) => Number(webFrame.getZoomFactor())) ?? state.zoom
  }

  /** Zooms the page: through the runtime's `webFrame` where it has one, else with CSS `zoom` on the document's root. */
  setZoomFactor (factor: number): void {
    if (typeof factor !== 'number' || !(factor > 0)) throw refuse('webContents.setZoomFactor', 'invalid-usage', "'zoomFactor' must be a double greater than 0.0")
    const state = this[STATE]
    state.zoom = factor
    if (state.seat.zoom !== undefined) { state.seat.zoom(factor); return }
    if (throughWebFrame(state, (webFrame) => { webFrame.setZoomFactor(factor); return true }) === true) return
    state.seat.realm()?.document?.documentElement?.style.setProperty('zoom', String(factor))
  }

  /** The zoom as a level: the factor is 1.2 raised to it. */
  getZoomLevel (): number { return Math.log(this.getZoomFactor()) / Math.log(LEVEL_STEP) }

  /** Sets the zoom the factor sets, to 1.2 raised to `level`. */
  setZoomLevel (level: number): void {
    if (typeof level !== 'number' || !Number.isFinite(level)) throw refuse('webContents.setZoomLevel', 'invalid-usage', "'level' must be a number")
    this.setZoomFactor(LEVEL_STEP ** level)
  }

  /**
   * The window's session, as Electron's: the one `webPreferences.session` is, else the partition
   * `webPreferences.partition` names (`session.fromPartition`), else the default session; the two last read off the
   * realm's `electron` module at each access. Where the module has none, an object whose every member throws by name.
   */
  get session (): unknown {
    const state = this[STATE]
    const found = sessionFor(state.env, state.chosen)
    if (typeof found === 'object' && found !== null) return found
    state.noSession ??= unimplementedMember('webContents.session')
    return state.noSession
  }
}

function edit (contents: WebContents, command: EditCommand): void { runEditCommand(contents[STATE].seat.realm(), command) }

function heard<T extends WebContents> (contents: T): T {
  // The emitter may be called before the constructor has made the state.
  contents[STATE]?.events?.sync()
  ;(contents as { [PAINT_HEARD]?: () => void })[PAINT_HEARD]?.()
  return contents
}

/** `contents` goes, with its view or its window: its page's frame where it has one of its own, then `destroyed`. */
export function destroyContents (contents: WebContents): void {
  const state = contents[STATE]
  if (state.destroyed) return
  state.destroyed = true
  state.events?.stop()
  state.load.close()
  state.seat.close?.()
  try {
    state.debug?.closed()
    // `close()` again stays a call that does nothing.
    refuseDestroyed(contents, ['close'])
    contents.emit('destroyed')
  } catch (error) {
    state.env.report(error)
  }
}

/** Ends the document of `contents`'s page, as a crash does; `false` for the tab's own page, which only loses its messages. */
export function dropDocument (contents: WebContents): boolean {
  const { seat, leave } = contents[STATE]
  leave()
  if (seat.crash === undefined) return false
  seat.crash()
  return true
}

/** The session `choice` names, as `webContents.session` reads it; `undefined` where the runtime has none. */
export function sessionFor (env: WindowEnv, { session, partition }: SessionChoice): unknown {
  if (typeof session === 'object' && session !== null) return session
  const module = electronOf(env)?.session as { defaultSession?: unknown, fromPartition?: unknown } | null | undefined
  return typeof partition === 'string' && partition !== '' && typeof module?.fromPartition === 'function'
    ? (module.fromPartition as (name: string) => unknown)(partition)
    : module?.defaultSession
}

/** Puts `contents` in the session its window's `webPreferences` names (`session` or `partition`), as the window is constructed. */
export function chooseSession (contents: WebContents, preferences: SessionChoice | null | undefined): void {
  contents[STATE].chosen = { session: preferences?.session, partition: preferences?.partition }
  contents[STATE].nodeModules = preferences?.sandbox === false || (preferences?.nodeIntegration === true && preferences.sandbox !== true)
}

/** Has the page of `contents` run `bundles` before its scripts, and not the preload of the app's windows: a `<webview>`'s guest. A `bare` one's scripts have nothing of Node and no `orivon`. */
export function choosePreloads (contents: WebContents, bundles: readonly BundleRef[], bare: boolean): void { Object.assign(contents[STATE], { preloads: bundles, bare }) }

/** A `webContents`'s end of the IPC bus: its `ipcRenderer` is what the code of its page gets. */
export function sideOf (contents: WebContents): IpcSide { return contents[STATE].side }

/** The realm of the page a `webContents` holds, `undefined` while it has none. */
export function realmOf (contents: unknown): RealmGlobal | undefined {
  return (contents as Partial<WebContents>)[STATE]?.seat.realm()
}
