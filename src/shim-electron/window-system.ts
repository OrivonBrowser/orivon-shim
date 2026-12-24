// A later window as a window of the system: the other place a window's page can stand, beside a frame of the tab
// (`tab-page.ts`). In Orivon, `window.open` with window features, called during a click or a key press, answers a window
// at once while the browser asks the person whether to open it. The page loads in it on Open; on Refuse it reads
// `closed`. Its page finds the tab's runtime through `opener` (`tabOf`) and is seated as a frame's page is.
//
// A page can move and size such a window, focus it, and close it; it cannot minimise, maximise, hide or keep it on
// top. The person closes it with the system's button, which the tab learns of by looking.

import { pageFocused } from './focus-order.js'
import { browserOpen } from './window-open.js'
import type { RealmGlobal } from './seams.js'

export interface Bounds { x: number, y: number, width: number, height: number }

/** The window as the tab holds it. */
interface Child {
  readonly closed: boolean
  readonly screenX?: number
  readonly screenY?: number
  readonly innerWidth?: number
  readonly innerHeight?: number
  readonly document?: Document
  close (): void
  focus (): void
  resizeTo (width: number, height: number): void
  moveTo (x: number, y: number): void
  addEventListener?: (type: string, listener: () => void) => void
}

/** How often the tab looks at a window of the system: nothing tells it of a close or a move. */
const LOOK_MS = 250

export interface SystemPlace {
  /** The window, by which its page is matched to the app's window (`frames` in `browser-window.ts`). */
  readonly window: RealmGlobal
  /** `true` once the page has joined: the person allowed the window. */
  readonly joined: boolean
  readonly closed: boolean
  /** The page joined; `close` is the browser's own `close` of its window, kept before the app's replaces it. */
  join (close?: () => void): void
  close (): void
  /** On the screen; `undefined` until the page has joined. */
  bounds (): Bounds | undefined
  move (to: { readonly [K in keyof Bounds]?: number | undefined }): void
  focus (): void
  focused (): boolean
  /** Whether the window holds a document the app's page did not join from: another site's, or one that has loaded. */
  elsewhere (): boolean
  /** Calls `heard` for the focus and size events of the page's `window`, once for each document. */
  listen (realm: RealmGlobal, heard: (event: 'focus' | 'blur' | 'resize') => void): void
  /** Calls `looked` on every look, until the window is closed by this place. */
  watch (looked: () => void): void
}

/**
 * Keeps the page of `view` out of a close the app or the tab makes: its `beforeunload` would have the browser ask the
 * person about a window that is gone for the app. A capture listener is heard before `onbeforeunload` and the rest.
 */
export function silenceUnload (view: unknown): void {
  try {
    (view as { addEventListener?: (type: string, listener: (event: { stopImmediatePropagation?: () => void }) => void, capture: boolean) => void })
      .addEventListener?.('beforeunload', (event) => { event.stopImmediatePropagation?.() }, true)
  } catch { /* the window shows another site, whose page is not the app's */ }
}

/** The windows of each tab that are open, closed as its document goes: their runtime is gone with it. */
const open = new WeakMap<object, Set<SystemPlace>>()

function openOf (tab: RealmGlobal): Set<SystemPlace> {
  let set = open.get(tab)
  if (set !== undefined) return set
  const made = set = new Set<SystemPlace>()
  open.set(tab, made)
  ;(tab as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', () => {
    for (const place of [...made]) place.close()
  })
  return made
}

/** Whether this browser asks before it opens a window of the system: it says nothing of that itself, and its `openDevTools` came with it. */
export function hasSystemWindows (orivon: unknown): boolean {
  return typeof (orivon as { app?: { openDevTools?: unknown } } | undefined)?.app?.openDevTools === 'function'
}

/**
 * Asks the browser for a window showing `url`, of `size`, at `x` and `y` where given. Called from a click or a key
 * press of the tab's; `undefined` where the browser answers none.
 */
export function openSystemWindow (tab: RealmGlobal, url: string, size: { width: number, height: number, x?: number | undefined, y?: number | undefined }): SystemPlace | undefined {
  const features = [`popup`, `width=${String(Math.round(size.width))}`, `height=${String(Math.round(size.height))}`,
    ...(size.x === undefined ? [] : [`left=${String(Math.round(size.x))}`]),
    ...(size.y === undefined ? [] : [`top=${String(Math.round(size.y))}`])].join(',')
  const child = browserOpen(tab, [url, '_blank', features]) as Child | null | undefined
  if (child === null || child === undefined) return undefined

  const view = tab as unknown as { setInterval?: (run: () => void, ms: number) => unknown, clearInterval?: (timer: any) => void }
  const heardIn = new WeakSet<object>()
  let close = (): void => { child.close() }
  let joined = false
  /** The document the page joined from: `close` above is that document's. */
  let own: unknown
  let timer: unknown
  const set = openOf(tab)

  /** Whether the window shows a page the tab can read: another site's answers next to nothing. */
  const here = (): boolean => {
    try { return child.document !== null } catch { return false }
  }

  const documentNow = (): unknown => {
    try { return child.document } catch { return null }
  }

  const place: SystemPlace = {
    window: child as unknown as RealmGlobal,
    get joined () { return joined },
    get closed () { return child.closed },
    join (kept) {
      joined = true
      own = documentNow()
      if (kept !== undefined) close = kept
    },
    close () {
      set.delete(place)
      if (timer !== undefined) view.clearInterval?.(timer)
      timer = undefined
      if (child.closed) return
      silenceUnload(child)
      try { close() } catch { /* the document it was taken from has gone */ }
      // A later document's `close` is the browser's own; the app page's is the app's, which is not asked again.
      if (!child.closed && documentNow() !== own) child.close()
    },
    bounds () {
      // A window showing another site answers none of its size or place.
      if (!joined || child.closed || !here()) return undefined
      const read = (value: number | undefined): number => Math.round(value ?? 0)
      return { x: read(child.screenX), y: read(child.screenY), width: read(child.innerWidth), height: read(child.innerHeight) }
    },
    move (to) {
      const now = place.bounds()
      if (now === undefined) return
      if (to.width !== undefined || to.height !== undefined) child.resizeTo(to.width ?? now.width, to.height ?? now.height)
      if (to.x !== undefined || to.y !== undefined) child.moveTo(to.x ?? now.x, to.y ?? now.y)
    },
    focus () { child.focus() },
    focused () { return joined && !child.closed && here() && pageFocused(child.document) },
    elsewhere () {
      if (child.closed) return false
      if (!here()) return true
      const document = child.document as Document | undefined
      return document?.readyState === 'complete' && document.URL !== 'about:blank'
    },
    listen (realm, heard) {
      const document = realm.document
      if (document === undefined || heardIn.has(document)) return
      heardIn.add(document)
      const page = realm as unknown as { addEventListener?: (type: string, listener: () => void) => void }
      for (const event of ['focus', 'blur', 'resize'] as const) page.addEventListener?.(event, () => { heard(event) })
    },
    watch (looked) {
      timer = view.setInterval?.(looked, LOOK_MS)
    }
  }
  set.add(place)
  return place
}
