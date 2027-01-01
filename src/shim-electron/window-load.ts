// One load of one window: the addresses it deals in, and the order of its events.
//
// A window's `loadURL` fetches nothing by itself. The page is in the tab or in a frame, held by its page host. A load
// keeps the address the app gave, lets the page go, and fires Electron's load events around the host's steps in the
// order `LOAD_EVENTS` of `seams.ts` states. A page in a frame (`tab-page.ts`) can be given another document, so a later
// load opens that document and runs the same order again, and a page that leaves by itself (a link, `location.href`,
// `reload`, the history) is followed the same way. The tab's own page cannot be replaced, so a later load there moves it
// inside the document it has: the history takes the new path, query and hash, the page hears `popstate`, and the load
// events fire again.

import type { BundleRef } from './boot-contract.js'
import { refuse } from './errors.js'
import type { ShownListener } from './shown-events.js'
import type { Emitter, PageHost, RealmGlobal, RuntimeEnv } from './seams.js'

/**
 * A page's `window`, as far as the window model reads it beyond the members `RealmGlobal` names. Every member may
 * be missing: a realm may be a Worker's, or a test's.
 */
export interface PageWindow extends RealmGlobal {
  readonly history?: Pick<History, 'state' | 'pushState' | 'replaceState'>
  readonly screen?: { readonly availWidth: number, readonly availHeight: number }
  readonly innerWidth?: number
  readonly innerHeight?: number
  readonly outerWidth?: number
  readonly outerHeight?: number
  readonly screenX?: number
  readonly screenY?: number
  open?: (...args: any[]) => unknown
  readonly focus?: () => void
  readonly eval?: (code: string) => unknown
  readonly addEventListener?: (type: string, listener: (event: any) => void) => void
  readonly dispatchEvent?: (event: Event) => boolean
  readonly PopStateEvent?: new (type: string, init?: { state: unknown }) => Event
}

/** Where the page of one `webContents` lives. The window model makes one per `webContents`. */
export interface PageSeat {
  /** `true` for a later window: its page runs in a hidden frame, a realm of its own. */
  readonly foreign: boolean
  /** The realm the page runs in: the tab's from the start, a frame's once the frame's boot has joined. */
  realm: () => RealmGlobal | undefined
  /** That page's host, once there is one. */
  host: () => PageHost | undefined
  /** Resolves with the host: at once for the tab, as the frame joins for a later window. */
  whenHost: () => Promise<PageHost>
  /** The window whose page this is, when one has been constructed: `ready-to-show` fires on it. */
  window: () => Emitter | undefined
  /** Called with the address and the options of a first load before any of it is kept. Throws for an address the window has no page for. */
  accept: (address: string, options?: unknown) => void
  /** The response code and status text of the document a handler served, or `undefined` for another. */
  answered?: (() => [number, string] | undefined) | undefined
  /** Takes the page away, where its `webContents` can be closed: a view's. */
  close?: (() => void) | undefined
  /** Lays the page out at a size other than its bounds, or back at them: a view's (`webContents.debugger`). */
  emulate?: ((size: { readonly width: number, readonly height: number } | undefined) => void) | undefined
  /** Calls `listener` with what a page of another site tells of where it goes (`shown-events.ts`). */
  onShown?: ((listener: ShownListener) => void) | undefined
  /** Calls `listener` each time the page moves to another realm. */
  onMove?: ((listener: () => void) => void) | undefined
  /**
   * How a later load reaches `address` from the page showing `from`: another document, or a move within this one.
   * Throws for an address the seat cannot show. Absent: the page cannot be replaced.
   */
  route?: ((address: string, from: string) => 'document' | 'history') | undefined
  /** Puts the document of `address` in the page's place, with the options `loadURL` was given. */
  renew?: ((address: string, options?: unknown) => void) | undefined
  /** Ends the page's document with nothing in its place (`contents-life.ts`): the next load makes it anew. */
  crash?: (() => void) | undefined
  /** Brings a page shown in a window of the system back into a frame of the tab, loaded again; nothing elsewhere. */
  home?: (() => void) | undefined
  /** Reloads the page's document, leaving the app as it is. */
  reload?: (() => void) | undefined
  /** Calls `listener` as the page leaves for a document no load asked for, with its address where the seat knows it. */
  onLeave?: ((listener: (to?: string) => void) => void) | undefined
  /** Zooms the page by laying it out smaller and drawing it larger. */
  zoom?: ((factor: number) => void) | undefined
  /** Paints behind the page, for a window's `backgroundColor`. */
  paint?: ((color: string) => void) | undefined
  /** Adds `css` to a page that has no document here (a `<webview>`), and answers what takes it off. */
  style?: ((css: string) => (() => void) | undefined) | undefined
}

/** A served page's realm answers the address the app knows for a `href` of its own, under this key. */
export const APP_ADDRESS = Symbol.for('orivon.electron.appAddress')

/** What Electron hands a listener first. */
export interface ElectronEvent {
  readonly defaultPrevented: boolean
  preventDefault: () => void
}

export function electronEvent (): ElectronEvent {
  let prevented = false
  return { get defaultPrevented () { return prevented }, preventDefault: () => { prevented = true } }
}

/** The options of `loadFile`. */
export interface LoadFileOptions {
  readonly query?: Readonly<Record<string, unknown>>
  readonly search?: string
  readonly hash?: string
}

const led = (mark: string, text: string): string => text === '' || text.startsWith(mark) ? text : mark + text

/**
 * The address `loadFile(path, options)` loads, as Electron builds it: the `file:` address of `path` resolved
 * against the app path, then `search` (or else `query`), then `hash`.
 */
export function fileAddress (appPath: string, path: string, options: LoadFileOptions = {}): string {
  const segments: string[] = []
  for (const segment of (path.startsWith('/') ? path : `${appPath}/${path}`).split('/')) {
    if (segment === '..') segments.pop()
    else if (segment !== '' && segment !== '.') segments.push(segment)
  }
  const query = Object.entries(options.query ?? {}).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&')
  const search = led('?', options.search ?? query).replace(/#/g, '%23')
  return `file:///${segments.join('/').replace(/[?#]/g, encodeURIComponent)}${search}${led('#', options.hash ?? '')}`
}

function parsed (address: string): URL | undefined {
  try { return new URL(address) } catch { return undefined }
}

/** Scheme and host: what two addresses of one app share. `URL.origin` is no use here, being `null` for `file:` and for an app's own scheme. */
const originOf = (url: URL): string => `${url.protocol}//${url.host}`

/**
 * The page of `pages` whose path `address` ends with, whole segments only and whatever comes before it; the longest
 * path where several match. Query and hash are not part of the path.
 */
export function matchPage<P extends { readonly path: string }> (address: string, pages: readonly P[]): P | undefined {
  let path = parsed(address)?.pathname ?? address.replace(/[?#].*$/s, '')
  try { path = decodeURIComponent(path) } catch {}
  if (!path.startsWith('/')) path = `/${path}`
  let found: P | undefined
  let length = 0
  for (const page of pages) {
    const own = page.path.replace(/^(\.?\/)+/, '')
    if (own.length <= length || !path.endsWith(`/${own}`)) continue
    found = page
    length = own.length
  }
  return found
}

/** The path from the folder of `from` to `to`, both absolute; `''` when they are one path. */
function relativePath (from: string, to: string): string {
  if (from === to) return ''
  const folder = from.split('/').slice(0, -1)
  const target = to.split('/')
  let same = 0
  while (same < folder.length && same < target.length - 1 && folder[same] === target[same]) same++
  return [...folder.slice(same).map(() => '..'), ...target.slice(same)].join('/') || './'
}

/** The address an app knows for a page at `here`, which left the page it knew as `previous` at the address `entry`. */
export function arrivedAddress (previous: string, entry: string, here: { readonly href: string, readonly pathname: string, readonly search: string, readonly hash: string }): string {
  const from = parsed(entry)
  const known = parsed(previous)
  if (from === undefined || known === undefined || known.protocol === 'data:' || known.protocol === 'about:') return here.href
  // Only a page beside the one before it can be named after it: another origin's address is its own.
  if (from.origin !== parsed(here.href)?.origin) return here.href
  const path = relativePath(from.pathname, here.pathname)
  const to = new URL(path === '' ? known.href : path, known)
  to.search = here.search
  to.hash = here.hash
  return to.href
}

/** A load that did not happen, as Electron reports one: `ERR_FAILED`. */
export function failedLoad (contents: Emitter, address: string, frame: LoadTarget['frame'], report: (error: unknown) => void, cause?: unknown): void {
  const { errno, code } = (cause ?? {}) as { errno?: unknown, code?: unknown }
  const [number, name] = typeof errno === 'number' && typeof code === 'string' ? [errno, code] : [-2, 'ERR_FAILED']
  for (const event of ['did-fail-provisional-load', 'did-fail-load']) {
    try { contents.emit(event, electronEvent(), number, name, address, true, frame.processId, frame.routingId) } catch (error) { report(error) }
  }
}

/** The response code and status text `did-navigate` names: there is a response for an address of the web, and for a file as Chromium reads it. */
const answered = (address: string): [number, string] => /^(https?|file):/i.test(address) ? [200, 'OK'] : [-1, '']

/** `address` as Chromium writes it: one of a host alone has the root's slash (`app://-/`). */
const rooted = (address: string): string => address.replace(/^([a-z][a-z\d+.-]*:\/\/[^/?#]+)(?=[?#]|$)/i, '$1/')

/** What a load is driven on: one `webContents`, the seat of its page, and its end of the IPC bus. */
export interface LoadTarget {
  /** The `webContents`: every load event but `ready-to-show` fires on it. */
  readonly contents: Emitter
  readonly seat: PageSeat
  /** What `did-frame-finish-load` says of the frame. */
  readonly frame: { readonly routingId: number, readonly processId: number }
  /** Called as the page reaches `dom-ready`, before the event: `IpcSide.open`. */
  open: () => void
  /** Called as the page's document goes: what was bound to it is dropped, and what main sends waits for the next. */
  leave?: (() => void) | undefined
  /** Called before a load moves the address to another document: `IpcSide.flush`. */
  flush?: (() => void) | undefined
  /** Called as each document is let go, before any script of a held page runs. */
  starting?: (() => void) | undefined
  /** What a held page waits for before it is let go: what it may read at once must be there. */
  before?: (() => Promise<void> | undefined) | undefined
  /** The bundles of the session's preload scripts, asked for as a held page is let go. */
  preloads?: (() => readonly BundleRef[]) | undefined
  /** Whether the page runs the preload the build gave the app's windows. */
  readonly windowPreload?: (() => boolean) | undefined
  /** Whether the page's preloads are not sandboxed. */
  readonly nodeModules?: (() => boolean) | undefined
  /** Whether the page's scripts have none of Node's globals and no `orivon`. */
  readonly bare?: (() => boolean) | undefined
  /** Whether the page's own scripts are left unrun. */
  readonly noScripts?: (() => boolean) | undefined
  /** Called just before `dom-ready` is emitted: what the parsed document says of itself comes first. */
  ready?: (() => void) | undefined
}

export interface PageLoad {
  /** The address of the last load, as it was given; `''` before the first. */
  readonly address: string
  /** `true` from the call of `load` until `did-stop-loading`. */
  readonly loading: boolean
  /** `true` while the load itself moves the page's history. */
  readonly moving: boolean
  /** `true` once the last load failed, and no other has been asked for since. */
  readonly failed: boolean
  /**
   * Loads `address`, with the options `loadURL` was given. One load runs at a time: one asked meanwhile ends the one
   * under way, whose promise rejects with `ERR_ABORTED`, as does one that was still waiting (another hash of the same
   * address waits its turn instead). It rejects, with nothing kept and no event fired, for a first address the seat does not accept, and for a
   * later one the seat has no route to. A seat with no routes keeps one document, so a later address must be on the
   * origin of the first, and an `about:` or `data:` page, which has no origin to move in, takes none.
   */
  load: (address: string, options?: unknown) => Promise<void>
  /** Ends the load under way, whose promise rejects with `ERR_FAILED`: its `webContents` is going, and fires no more of a load. */
  close: () => void
}

/** One load, as a later one ends it. */
interface Run {
  /** Rejects when the run is ended. */
  readonly cut: Promise<never>
  readonly url: string
  aborted: boolean
  /** The page has loaded: nothing is left to end. */
  done: boolean
  abort: (name?: 'ERR_ABORTED' | 'ERR_FAILED') => void
}

function createRun (url: string): Run {
  let end = (_error: unknown): void => {}
  const cut = new Promise<never>((_resolve, reject) => { end = reject })
  cut.catch(() => {})
  const run: Run = {
    cut,
    url,
    aborted: false,
    done: false,
    abort: (name = 'ERR_ABORTED') => {
      if (run.done || run.aborted) return
      run.aborted = true
      const errno = name === 'ERR_ABORTED' ? -3 : -2
      end(Object.assign(new Error(`${name} (${String(errno)}) loading '${run.url.slice(0, 200)}'`), { errno, code: name, url: run.url }))
    }
  }
  return run
}

export function createPageLoad (env: Pick<RuntimeEnv, 'task' | 'report'>, target: LoadTarget): PageLoad {
  const { contents, seat, frame } = target
  let address = ''
  let loading = false
  let moving = false
  /** The address of the first load and where the page itself was then: what a later address is read against. */
  let first: { readonly url: URL | undefined, entry: string } | undefined
  let last: Promise<void> | undefined
  /** The run of the newest load, the one a next load ends. */
  let newest: Run | undefined
  let failed = false
  let closed = false
  /** `true` once the document that is there has been opened to the app. */
  let opened = false

  const nextTask = async (): Promise<void> => { await new Promise<void>((resolve) => { env.task(resolve) }) }
  /** Every event of a load fires from a task of the runtime's own, so a listener's throw has no caller: it is reported. */
  const fire = (emitter: Emitter | undefined, event: string, ...args: unknown[]): void => {
    try { emitter?.emit(event, electronEvent(), ...args) } catch (error) { env.report(error) }
  }
  const started = (url: string, inPlace: boolean): void => {
    try {
      contents.emit('did-start-navigation', Object.assign(electronEvent(), { url, isSameDocument: inPlace, isMainFrame: true }),
        url, inPlace, true, frame.processId, frame.routingId)
    } catch (error) { env.report(error) }
  }
  const navigated = (url: string): void => {
    const status = seat.answered?.() ?? answered(url)
    fire(contents, 'did-frame-navigate', url, ...status, true, frame.processId, frame.routingId)
    fire(contents, 'did-navigate', url, ...status)
  }
  const finish = (run: Run): void => {
    run.done = true
    fire(contents, 'did-frame-finish-load', true, frame.processId, frame.routingId)
    fire(contents, 'did-finish-load')
    loading = false
    fire(contents, 'did-stop-loading')
  }

  /**
   * Notes where the page itself is as its first load begins. A page that is still held is also given the query and
   * the hash the address came with, before any of its code reads them; one the address lacks stays the page's own.
   * A page nothing holds has read its address already and keeps it.
   */
  const place = (url: URL | undefined, held: boolean): void => {
    const page = seat.realm() as PageWindow | undefined
    if (page?.location === undefined || first === undefined) return
    const { pathname, search, hash, href } = page.location
    first.entry = href
    if (!held || url === undefined || page.history === undefined) return
    const wanted = pathname + (url.search === '' ? search : url.search) + (url.hash === '' ? hash : url.hash)
    if (wanted !== pathname + search + hash) page.history.replaceState(page.history.state, '', wanted)
  }

  /** Moves the loaded page to `url`: its path as it lies from the first address, its query and its hash. */
  const move = (url: URL, from: URL): void => {
    const page = seat.realm() as PageWindow | undefined
    if (page?.location === undefined || page.history === undefined) return
    const base = first === undefined || first.entry === '' ? page.location.href : first.entry
    const to = new URL(relativePath(from.pathname, url.pathname), base)
    to.search = url.search
    to.hash = url.hash
    page.history.pushState(null, '', to.pathname + to.search + to.hash)
    moving = false
    if (typeof page.PopStateEvent === 'function') page.dispatchEvent?.(new page.PopStateEvent('popstate', { state: null }))
  }

  /** Counts the documents that have gone: a run that sees it change goes on with the next one. */
  let turn = 0
  let wake = (): void => {}
  let gone = new Promise<void>((resolve) => { wake = resolve })
  /** `ready-to-show` fires once for a window, however many documents it shows. */
  let painted = false
  /** The page's own address when its document began. */
  let entry = ''

  /** Waits for `work`, for the page to leave, or for the run to be ended, which throws. */
  const unlessGone = async <T>(run: Run, work: Promise<T>): Promise<T | undefined> => {
    if (run.aborted) await run.cut
    return await Promise.race<T | undefined>(seat.onLeave === undefined ? [work, run.cut] : [work, run.cut, gone.then(() => undefined)])
  }

  /** Lets the page of the document that is there, or coming, go, and fires its events. */
  async function carry (run: Run, given: URL | undefined, byPage: boolean): Promise<void> {
    for (;;) {
      const at = turn
      const page = seat.host() ?? await unlessGone(run, seat.whenHost())
      if (page === undefined || turn !== at) { byPage = true; continue }
      const location = (seat.realm() as PageWindow | undefined)?.location
      if (byPage && location !== undefined) {
        // A page that knows its own address (one not the app's own, or one served to it) says it.
        const own = (seat.realm() as { [APP_ADDRESS]?: (href: string) => string } | undefined)?.[APP_ADDRESS]?.(location.href)
        address = own ?? arrivedAddress(address, entry, location)
        first = { url: parsed(address), entry: location.href }
      } else {
        moving = true
        try { place(given, page.held) } catch (error) { env.report(error) } finally { moving = false }
      }
      entry = first?.entry ?? ''
      let wanted: Promise<void> | undefined
      try { wanted = page.held ? target.before?.() : undefined } catch (error) { env.report(error) }
      if (wanted !== undefined) {
        await unlessGone(run, wanted.catch(env.report))
        if (turn !== at) { byPage = true; continue }
      }
      try { target.starting?.() } catch (error) { env.report(error) }
      if (target.preloads !== undefined) page.preloads = target.preloads
      if (target.windowPreload?.() === false) page.windowPreload = false
      if (target.nodeModules?.() === true) page.nodeModules = true
      if (target.bare?.() === true) page.bare = true
      if (target.noScripts?.() === true) page.noScripts = true
      page.release()
      await unlessGone(run, page.whenDomReady())
      if (turn !== at) { byPage = true; continue }
      target.open()
      opened = true
      navigated(address)
      target.ready?.()
      fire(contents, 'dom-ready')
      await unlessGone(run, page.whenPainted())
      if (turn !== at) { byPage = true; continue }
      if (!painted) {
        painted = true
        fire(seat.window(), 'ready-to-show')
      }
      await unlessGone(run, page.whenLoaded())
      if (turn !== at) { byPage = true; continue }
      finish(run)
      return
    }
  }

  const queue = async (begin: () => Promise<void>): Promise<void> => {
    const run = last === undefined ? begin() : last.then(begin)
    const settled = run.then(() => {}, () => {})
    last = settled
    void settled.then(() => { if (last === settled) last = undefined })
    return await run
  }

  seat.onShown?.((name, args) => {
    // The page's own address from here on, which the load under way names in its `did-navigate` too.
    // A move inside one of its frames (`isMainFrame` false) is not the page's.
    const own = name === 'address' || name === 'did-navigate' || (name === 'did-navigate-in-page' && args[1] !== false)
    if (own && typeof args[0] === 'string') address = args[0]
    if (name !== 'address') fire(contents, name, ...args)
  })

  /** Says that the load of `url` did not happen; `ended`: the page Electron shows in its place finishes loading as any other. */
  const gaveUp = (url: string, error: unknown, ended: boolean): void => {
    env.task(() => {
      if (closed) return
      failedLoad(contents, url, frame, env.report, error)
      if (ended) for (const event of ['dom-ready', 'did-finish-load', 'did-stop-loading']) fire(contents, event)
    })
  }

  seat.onLeave?.((to) => {
    if (closed) return
    turn++
    target.leave?.()
    wake()
    gone = new Promise<void>((resolve) => { wake = resolve })
    // A load under way goes on with the document that comes; with none, the page's own leaving is one.
    if (loading) return
    loading = true
    const own = createRun(address)
    newest = own
    void queue(async () => {
      await nextTask()
      if (own.aborted) await own.cut
      fire(contents, 'did-start-loading')
      await carry(own, undefined, true)
    }).catch((error: unknown) => {
      if (own.aborted) return
      failed = true
      loading = false
      env.report(error)
      gaveUp(to ?? address, error, true)
    })
  })

  async function firstLoad (run: Run, url: string, options: unknown): Promise<void> {
    seat.accept(url, options)
    const given = parsed(url)
    first = { url: given, entry: '' }
    address = url
    loading = true
    await nextTask()
    if (run.aborted) await run.cut
    fire(contents, 'did-start-loading')
    started(url, false)
    await carry(run, given, false)
  }

  /** A later load in a frame: the document of `url` takes the page's place. */
  async function newDocument (run: Run, url: string, options: unknown): Promise<void> {
    loading = true
    await nextTask()
    // What the page sent is heard while the address is still the one it was sent from.
    target.flush?.()
    if (run.aborted) await run.cut
    fire(contents, 'did-start-loading')
    address = url
    started(url, false)
    const given = parsed(url)
    first = { url: given, entry: '' }
    target.leave?.()
    opened = false
    // The going page hears its own `navigate` here: this load is not one the page asked for.
    moving = true
    try { seat.renew?.(url, options) } finally { moving = false }
    await carry(run, given, false)
  }

  async function laterLoad (run: Run, url: string, from: URL | undefined, options: unknown): Promise<void> {
    if (seat.route !== undefined && seat.route(url, address) === 'document') {
      await newDocument(run, url, options)
      return
    }
    const to = parsed(url)
    if (to === undefined || from === undefined || from.protocol === 'about:' || from.protocol === 'data:' || originOf(to) !== originOf(from)) {
      throw refuse('webContents.loadURL', 'desktop-shell',
        `this window has loaded '${address}' and cannot load '${url}': the page it shows cannot be replaced, so a later ` +
        'load can only move that page to another path, query or hash under the same scheme and host.')
    }
    loading = true
    await nextTask()
    if (run.aborted) await run.cut
    fire(contents, 'did-start-loading')
    const before = address
    address = url
    const inPlace = to.hash !== '' && url.replace(/#.*$/s, '') === before.replace(/#.*$/s, '')
    started(url, inPlace)
    // A load that was ended before its page was opened leaves a page that is still to be let go: this one does it.
    if (!opened) {
      await carry(run, to, false)
      return
    }
    moving = true
    try { move(to, from) } catch (error) { env.report(error) } finally { moving = false }
    await nextTask()
    if (inPlace) fire(contents, 'did-navigate-in-page', url, true, frame.processId, frame.routingId)
    else navigated(url)
    target.ready?.()
    fire(contents, 'dom-ready')
    finish(run)
  }

  return {
    get address () { return address },
    get loading () { return loading },
    get moving () { return moving },
    get failed () { return failed },
    load: async (given, options) => {
      const url = rooted(given)
      const own = createRun(url)
      // A move to another hash of the address under way stays in its document, and waits its turn.
      if (newest === undefined || !url.includes('#') || url.replace(/#.*$/s, '') !== newest.url.replace(/#.*$/s, '')) newest?.abort()
      newest = own
      failed = false
      let ended = false
      // Asked with nothing in progress, the load begins inside this call: the address is kept, or refused, before it returns.
      const run = queue(async () => {
        try {
          if (own.aborted) await own.cut
          await (first === undefined ? firstLoad(own, url, options) : laterLoad(own, url, first.url, options))
        } catch (error) {
          // A load that failed has stopped, as Electron says after `did-fail-load`; one ended by another is that one's.
          if (!own.aborted) {
            failed = true
            ended = loading
            loading = false
          }
          throw error
        }
      })
      void run.catch((error: unknown) => { gaveUp(url, error, ended) })
      return await run
    },
    close: () => {
      closed = true
      loading = false
      newest?.abort('ERR_FAILED')
    }
  }
}
