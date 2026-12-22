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
// An entry's address is read off that list. Its title is the document's as it was left, kept from then on by the
// entry's key; an entry left before this page loaded has `''`. `restore` puts a list back by replacing the current
// entry with the first and pushing the others, then going back to the one asked for.
//
// What a page cannot do through the web is remove an entry or clear the history: those do nothing, as their rows say.

import { refuse } from './errors.js'
import type { RealmGlobal } from './seams.js'

interface EntryLike {
  readonly key?: string
  readonly url?: string | null
}

interface NavigationLike {
  readonly canGoBack?: boolean
  readonly canGoForward?: boolean
  readonly currentEntry?: (EntryLike & { readonly index: number }) | null
  entries?: () => readonly EntryLike[]
  addEventListener?: (type: 'currententrychange', listener: (event: { readonly from?: EntryLike }) => void) => void
}

interface HistoryLike {
  readonly state?: unknown
  pushState?: (state: unknown, unused: string, url: string) => void
  replaceState?: (state: unknown, unused: string, url: string) => void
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

/** One entry as `getEntryAtIndex` and `getAllEntries` answer it. */
export interface NavigationEntry { url: string, title: string }

/** `webContents.navigationHistory`: the moves above, the entries the list gives, and `restore`. */
export interface NavigationHistory extends PageHistory {
  length (): number
  getActiveIndex (): number
  getEntryAtIndex (index: number): NavigationEntry | null
  getAllEntries (): NavigationEntry[]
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

const bare = (address: string): string => address.replace(/#.*$/s, '')

/**
 * `shown` answers `webContents.getURL()`: where the page was loaded under another address than its own, an entry of
 * the current document answers that address with the entry's own hash, as `getURL` does.
 */
export function createNavigationHistory (realm: () => RealmGlobal | undefined, shown: () => string = () => ''): NavigationHistory {
  const moves = createPageHistory(realm)
  const page = (): HistoryRealm => (realm() ?? {}) as HistoryRealm
  const titles = new Map<string, string>()
  let watched: NavigationLike | undefined
  const watch = (): void => {
    const { navigation } = page()
    if (navigation === undefined || watched === navigation) return
    watched = navigation
    navigation.addEventListener?.('currententrychange', (event) => {
      const key = event.from?.key
      if (key !== undefined) titles.set(key, page().document?.title ?? '')
    })
  }
  watch()
  /** An entry's address as the app knows it. */
  const appAddress = (address: string): string => {
    const own = page().location?.href
    const given = shown()
    if (own === undefined || given === '' || bare(address) !== bare(own)) return address
    return bare(given) + address.slice(bare(address).length)
  }
  /** The page's own address for one the app gives, or `undefined` for one of another site. */
  const pageAddress = (address: string): string | undefined => {
    const own = page().location?.href
    const given = shown()
    if (own === undefined) return undefined
    if (given !== '' && bare(address) === bare(given)) return bare(own) + address.slice(bare(address).length)
    try {
      const url = new URL(address)
      const here = new URL(own)
      return url.protocol === here.protocol && url.host === here.host ? url.href : undefined
    } catch {
      return undefined
    }
  }
  const getAllEntries = (): NavigationEntry[] => {
    watch()
    const current = page().navigation?.currentEntry
    const shownEntries: readonly EntryLike[] = page().navigation?.entries?.() ?? [{ url: page().location?.href ?? null }]
    return shownEntries.map((entry, index) => ({
      url: appAddress(String(entry.url ?? '')),
      title: index === (current?.index ?? 0) ? page().document?.title ?? '' : titles.get(entry.key ?? '') ?? ''
    }))
  }
  return {
    ...moves,
    length: () => page().navigation?.entries?.().length ?? 1,
    getActiveIndex: () => { watch(); return page().navigation?.currentEntry?.index ?? 0 },
    getEntryAtIndex: (index) => getAllEntries()[index] ?? null,
    getAllEntries,
    removeEntryAtIndex: () => false,
    clear: () => {},
    restore: async (options) => {
      const api = 'webContents.navigationHistory.restore'
      const { entries, index } = (options ?? {}) as { entries?: unknown, index?: unknown }
      if (!Array.isArray(entries) || entries.length === 0) throw refuse(api, 'invalid-usage', "'entries' must be a list with at least one entry.")
      const at = index === undefined ? entries.length - 1 : index
      if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at >= entries.length) throw refuse(api, 'invalid-usage', "'index' must name one of the entries.")
      watch()
      const { history } = page()
      const to = (entries as Array<{ url?: unknown, title?: unknown }>).map((entry) => ({ address: pageAddress(String(entry.url)), title: String(entry.title ?? '') }))
      if (history?.pushState === undefined || history.replaceState === undefined || to.some((entry) => entry.address === undefined)) {
        throw refuse(api, 'desktop-shell', 'only entries of the page\'s own site can be put into the tab\'s history.')
      }
      for (const [position, entry] of to.entries()) {
        if (position === 0) history.replaceState(history.state ?? null, '', entry.address as string)
        else history.pushState(null, '', entry.address as string)
        const key = page().navigation?.currentEntry?.key
        if (key !== undefined) titles.set(key, entry.title)
      }
      if (at !== to.length - 1) history.go?.(at - (to.length - 1))
      const view = realm() as { dispatchEvent?: (event: Event) => boolean, PopStateEvent?: new (type: string, init: { state: unknown }) => Event } | undefined
      if (at === to.length - 1 && typeof view?.PopStateEvent === 'function') view.dispatchEvent?.(new view.PopStateEvent('popstate', { state: null }))
    }
  }
}
