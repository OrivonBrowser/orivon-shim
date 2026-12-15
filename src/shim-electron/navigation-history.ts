// `webContents.navigationHistory` and the moves `webContents` has of its own (`goBack`, `canGoToOffset`, ...), over
// the page's `history`.
//
// The tab's history is the browser's, and so are its entries before and after the site. What a page can read of it
// is the Navigation API's list: the entries of the page's own site, in order, and the position of the current one.
// A move is `history.back()`, `history.forward()` or `history.go(offset)`, made only where that list has the entry,
// so a page never leaves its site by Electron's `goBack`: Electron's window has no entry before its first page, and
// nothing happens there. An offset of 0 does nothing, where `history.go(0)` would reload the page and start the app
// over. A realm with no Navigation API (a Worker, a test's) has one entry, the page itself, and moves nowhere.
//
// What a page cannot do through the web is read another entry's title, remove an entry, clear the history or give it
// a list to restore: those do nothing, answer nothing or reject, as their rows say.

import { refuse } from './errors.js'
import type { RealmGlobal } from './seams.js'

interface NavigationLike {
  readonly canGoBack?: boolean
  readonly canGoForward?: boolean
  readonly currentEntry?: { readonly index: number } | null
  entries?: () => readonly unknown[]
}

interface HistoryLike {
  back?: () => void
  forward?: () => void
  go?: (delta: number) => void
}

/** The members of a page's `window` that the history reads, each of which may be missing. */
interface HistoryRealm extends RealmGlobal {
  readonly navigation?: NavigationLike
  readonly history?: HistoryLike
}

/** What `webContents` has of its own for the history, and `navigationHistory` has too. */
export interface PageHistory {
  canGoBack (): boolean
  canGoForward (): boolean
  canGoToOffset (offset: number): boolean
  goBack (): void
  goForward (): void
  goToOffset (offset: number): void
  goToIndex (index: number): void
}

/** `webContents.navigationHistory`: the moves above, the counts the list gives, and the members the web gives no way to do. */
export interface NavigationHistory extends PageHistory {
  length (): number
  getActiveIndex (): number
  getEntryAtIndex (index: number): null
  getAllEntries (): never[]
  removeEntryAtIndex (index: number): boolean
  clear (): void
  restore (options?: unknown): Promise<void>
}

/** The moves of the page `realm` answers, read at each call: the page of a later window is in a realm that joins late. */
export function createPageHistory (realm: () => RealmGlobal | undefined): PageHistory {
  const page = (): HistoryRealm => (realm() ?? {}) as HistoryRealm
  const count = (): number => page().navigation?.entries?.().length ?? 1
  const active = (): number => page().navigation?.currentEntry?.index ?? 0
  const canGoToOffset = (offset: number): boolean => {
    if (typeof offset !== 'number' || !Number.isInteger(offset) || page().navigation?.entries === undefined) return false
    const at = active() + offset
    return at >= 0 && at < count()
  }
  const goToOffset = (offset: number): void => {
    if (offset !== 0 && canGoToOffset(offset)) page().history?.go?.(offset)
  }
  return {
    canGoBack: () => page().navigation?.canGoBack === true,
    canGoForward: () => page().navigation?.canGoForward === true,
    canGoToOffset,
    goBack: () => { if (page().navigation?.canGoBack === true) page().history?.back?.() },
    goForward: () => { if (page().navigation?.canGoForward === true) page().history?.forward?.() },
    goToOffset,
    goToIndex: (index) => { goToOffset(Number(index) - active()) }
  }
}

export function createNavigationHistory (realm: () => RealmGlobal | undefined): NavigationHistory {
  const moves = createPageHistory(realm)
  const page = (): HistoryRealm => (realm() ?? {}) as HistoryRealm
  return {
    ...moves,
    length: () => page().navigation?.entries?.().length ?? 1,
    getActiveIndex: () => page().navigation?.currentEntry?.index ?? 0,
    getEntryAtIndex: () => null,
    getAllEntries: () => [],
    removeEntryAtIndex: () => false,
    clear: () => {},
    restore: async () => {
      throw refuse('webContents.navigationHistory.restore', 'desktop-shell',
        "webContents.navigationHistory.restore is not supported in an Orivon tab: the tab's history is the browser's.")
    }
  }
}
