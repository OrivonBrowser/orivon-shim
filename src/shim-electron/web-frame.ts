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
import { addStyle } from './insert-css.js'
import { resourceUsage, type ResourceUsage } from './resource-usage.js'
import { FRAME_MARK } from './hidden-frame.js'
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
}

/** A level is a power of this factor, as Chromium's zoom levels are. */
const LEVEL_STEP = 1.2

export function createWebFrame (page: RealmGlobal): ElectronWebFrame {
  const styles = new Map<string, () => void>()
  let inserted = 0
  let zoom = 1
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
      const element = frame()
      if (element !== undefined) zoomFrame(element, factor)
      else page.document?.documentElement?.style.setProperty('zoom', String(factor))
    },
    getZoomFactor: () => { const element = frame(); return element === undefined ? zoom : frameZoom(element) },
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
    clearCache: () => {}
  }
  return refusingProxy(known, (member) => notConsidered(`webFrame.${member}`), REFUSED_MEMBERS.webFrame ?? [])
}
