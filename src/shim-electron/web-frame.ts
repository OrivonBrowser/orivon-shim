// `webFrame`: the page's zoom, its styles and its `eval`, as a preload reaches them.
//
// The zoom is a CSS `zoom` on the document's root, apart from the zoom the person set for the tab; a level is the
// factor 1.2 raised to it, as in Electron. This object is the one keeper of that zoom: `webContents.setZoomFactor`
// goes through it. `executeJavaScript` runs code with the page's own `eval`. There is one world, so the code sees what
// the preload and the page defined, and `executeJavaScriptInIsolatedWorld` runs its scripts the same way whatever the
// world id. `insertCSS` adds a style the page's own policy does not drop (`insert-css.ts`). `getResourceUsage` is summed from the
// page's resource timings, `setSpellCheckProvider` keeps the provider while the browser checks spelling itself, and `clearCache`
// has no cache of the page's to drop. Any other member throws by name when called.

import { refuse } from './errors.js'
import { frameZoom, zoomFrame } from './frame-box.js'
import { frameToken, windowFrameId } from './frame-ids.js'
import { addStyle } from './insert-css.js'
import { insertInto } from './input-events.js'
import { resourceUsage, type ResourceUsage } from './resource-usage.js'
import { FRAME_MARK } from './hidden-frame.js'
import { OWN_FRAMES } from './web-frame-main.js'
import type { RealmGlobal } from './seams.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

type Callback = (result: unknown, error?: unknown) => void

export interface ElectronWebFrame {
  setZoomFactor: (factor: number) => void
  getZoomFactor: () => number
  setZoomLevel: (level: number) => void
  getZoomLevel: () => number
  /** Resolves with the code's value, awaited if a promise; rejects with what it throws. The user-gesture flag is not applied. */
  executeJavaScript: (code: string, userGesture?: boolean, callback?: Callback) => Promise<unknown>
  /** Runs each script in order and resolves with the value of the last. */
  executeJavaScriptInIsolatedWorld: (worldId: number, scripts: ReadonlyArray<{ readonly code: string }>, userGesture?: boolean, callback?: Callback) => Promise<unknown>
  /** Adds `css` to the page, and answers the key that removes it. */
  insertCSS: (css: string, options?: unknown) => string
  /** Removes what `insertCSS` added under `key`. A key it never answered removes nothing. */
  removeInsertedCSS: (key: string) => void
  setSpellCheckProvider: (language: string, provider: { readonly spellCheck: (words: string[], callback: (misspelled: string[]) => void) => void }) => void
  getResourceUsage: () => ResourceUsage
  clearCache: () => void
  insertText: (text: string) => void
  findFrameByName: (name: string) => ElectronWebFrame | null
  findFrameByRoutingId: (routingId: number) => ElectronWebFrame | null
  findFrameByToken: (frameToken: string) => ElectronWebFrame | null
  getFrameForSelector: (selector: string) => ElectronWebFrame | null
  getWordSuggestions: (word: string) => string[]
  isWordMisspelled: (word: string) => boolean
  setIsolatedWorldInfo: (worldId: number, info: unknown) => void
  readonly routingId: number
  readonly frameToken: string
  readonly top: ElectronWebFrame | null
  readonly parent: ElectronWebFrame | null
  readonly opener: ElectronWebFrame | null
  readonly firstChild: ElectronWebFrame | null
  readonly nextSibling: ElectronWebFrame | null
}

/** One `webFrame` for each frame's window, so the same frame answers the same object. */
const frames = new WeakMap<object, ElectronWebFrame>()

/** The frames of a page that are the app's own, each with its window where the page may read it. */
const childWindows = (realm: RealmGlobal): RealmGlobal[] => Array.from((realm.document?.querySelectorAll?.(OWN_FRAMES) ?? []) as ArrayLike<{ contentWindow?: RealmGlobal | null }>)
  .flatMap((element) => {
    try {
      const window = element.contentWindow
      return window?.document === undefined ? [] : [window]
    } catch {
      return []
    }
  })

/** The frame above `page`, where the app's own page holds it: the page of a window or a view is a main frame. */
function aboveOf (page: RealmGlobal): RealmGlobal | undefined {
  const view = page as { parent?: RealmGlobal, frameElement?: { hasAttribute?: (name: string) => boolean } | null }
  const element = view.frameElement
  if (element === null || element === undefined || element.hasAttribute?.(FRAME_MARK) === true || element.hasAttribute?.('data-orivon-electron-view') === true || element.hasAttribute?.('data-orivon-electron-guest') === true) return undefined
  return view.parent
}

/** A level is a power of this factor, as Chromium's zoom levels are. */
const LEVEL_STEP = 1.2

export function createWebFrame (page: RealmGlobal): ElectronWebFrame {
  const before = frames.get(page)
  if (before !== undefined) return before
  const above = (): RealmGlobal | undefined => aboveOf(page)
  const styles = new Map<string, () => void>()
  let inserted = 0
  let zoom = 1
  /** The document `zoom` was set on: a frame that goes to another has that one unzoomed, and this object lives on. */
  let zoomed: unknown
  /** The element of the frame a window's page runs in, which the zoom lays out: none for the tab's own page. */
  const frame = (): HTMLElement | undefined => {
    const element = (page as { frameElement?: HTMLElement | null }).frameElement
    return element?.hasAttribute?.(FRAME_MARK) === true ? element : undefined
  }

  const evaluate = async (api: string, code: string): Promise<unknown> => {
    const own = (page as { eval?: (code: string) => unknown }).eval
    if (typeof own !== 'function') throw refuse(api, 'invalid-usage', 'this realm has no eval to run the code with.')
    // Called as the page's own `eval` reference is: the code runs in the page's global scope.
    return await own.call(page, String(code))
  }
  const answered = (running: Promise<unknown>, callback?: Callback): Promise<unknown> => {
    if (typeof callback !== 'function') return running
    return running.then((result) => { callback(result); return result }, (error: unknown) => { callback(undefined, error); throw error })
  }

  const known: ElectronWebFrame = {
    setZoomFactor: (factor) => {
      if (typeof factor !== 'number' || !(factor > 0)) throw refuse('webFrame.setZoomFactor', 'invalid-usage', "'zoomFactor' must be a double greater than 0.0")
      zoom = factor
      zoomed = page.document
      const element = frame()
      if (element !== undefined) zoomFrame(element, factor)
      else page.document?.documentElement?.style.setProperty('zoom', String(factor))
    },
    getZoomFactor: () => { const element = frame(); return element !== undefined ? frameZoom(element) : page.document === zoomed ? zoom : 1 },
    setZoomLevel: (level) => { known.setZoomFactor(LEVEL_STEP ** Number(level)) },
    getZoomLevel: () => Math.log(known.getZoomFactor()) / Math.log(LEVEL_STEP),
    executeJavaScript: (code, _userGesture, callback) => answered(evaluate('webFrame.executeJavaScript', code), callback),
    executeJavaScriptInIsolatedWorld: (_worldId, scripts, _userGesture, callback) => answered((async () => {
      let last: unknown
      for (const script of scripts) last = await evaluate('webFrame.executeJavaScriptInIsolatedWorld', script.code)
      return last
    })(), callback),
    insertCSS: (css) => {
      const remove = addStyle(page, String(css))
      if (remove === undefined) throw refuse('webFrame.insertCSS', 'invalid-usage', 'this realm has no document to add the style to.')
      const key = `orivon-frame-css-${String(++inserted)}`
      styles.set(key, remove)
      return key
    },
    removeInsertedCSS: (key) => {
      styles.get(key)?.()
      styles.delete(key)
    },
    setSpellCheckProvider: (language, provider) => {
      if (typeof language !== 'string' || typeof provider?.spellCheck !== 'function') throw new TypeError('setSpellCheckProvider needs a language and a provider with a spellCheck function')
    },
    getResourceUsage: () => resourceUsage((page as { performance?: Parameters<typeof resourceUsage>[0] }).performance),
    clearCache: () => {},
    insertText: (text) => {
      const document = page.document
      if (document !== undefined) insertInto(document, String(text))
    },
    findFrameByName: (name) => search((frame, window) => String((window as { name?: unknown }).name ?? '') === name),
    findFrameByRoutingId: (id) => search((frame) => frame.routingId === id),
    findFrameByToken: (token) => search((frame) => frame.frameToken === token),
    getFrameForSelector: (selector) => {
      const element = page.document?.querySelector(selector) as ({ contentWindow?: RealmGlobal | null }) | null | undefined
      const window = element?.contentWindow
      return window === null || window === undefined || !childWindows(page).includes(window) ? null : createWebFrame(window)
    },
    // The browser checks spelling itself and tells a page nothing of it, as Electron answers with no dictionary loaded.
    getWordSuggestions: () => [],
    isWordMisspelled: () => false,
    // There is one world, the page's own.
    setIsolatedWorldInfo: () => {},
    get routingId () { return windowFrameId(page) },
    get frameToken () { return frameToken(windowFrameId(page)) },
    get top () {
      const parent = known.parent
      return parent === null ? self : parent.top
    },
    get parent () {
      const window = above()
      return window === undefined ? null : createWebFrame(window)
    },
    get opener () { return null },
    get firstChild () {
      const [first] = childWindows(page)
      return first === undefined ? null : createWebFrame(first)
    },
    get nextSibling () {
      const window = above()
      if (window === undefined) return null
      const siblings = childWindows(window)
      const next = siblings[siblings.indexOf(page) + 1]
      return siblings.includes(page) && next !== undefined ? createWebFrame(next) : null
    }
  }
  const search = (matches: (frame: ElectronWebFrame, window: RealmGlobal) => boolean): ElectronWebFrame | null => {
    // Electron finds any frame of the renderer: this one, those above it, and everything under the highest.
    let highest = page
    for (let up = above(); up !== undefined; up = aboveOf(up)) highest = up
    const queue = [highest]
    for (let at = 0; at < queue.length; at++) {
      const window = queue[at]!
      const frame = createWebFrame(window)
      if (matches(frame, window)) return frame
      queue.push(...childWindows(window))
    }
    return null
  }
  const self = refusingProxy(known, (member) => notConsidered(`webFrame.${member}`), REFUSED_MEMBERS.webFrame ?? [])
  frames.set(page, self)
  return self
}
