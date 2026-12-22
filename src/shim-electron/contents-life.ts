// The members of `webContents` that end, copy or reshape a page: `clone`, `forcefullyCrashRenderer`, `isCrashed`,
// and device emulation.
//
// A crash ends the document of a page in a frame, as a dead renderer does: main hears `render-process-gone`, the page
// runs nothing, and `reload()` loads it anew. The tab's own page runs main too, which cannot be killed without the
// app: that page is hidden and cut from main's messages, its scripts run on, and `reload()` starts the app over.

import { emulate, type Emulation } from './device-emulation.js'

interface HistoryEntry { readonly url: string, readonly title: string }

interface ContentsLike {
  getURL: () => string
  loadURL: (url: string) => Promise<void>
  reload: () => void
  on: (name: string, listener: (...args: any[]) => void) => unknown
  emit: (name: string, ...args: unknown[]) => boolean
  readonly navigationHistory: { getAllEntries: () => HistoryEntry[], getActiveIndex: () => number }
  readonly session?: unknown
}

export interface LifeDeps {
  /** The realm's `electron` module. */
  readonly electron: () => object
  readonly realmOf: (contents: unknown) => object | undefined
  /** Ends the page's document; `false` for the tab's own page, which cannot be ended (`web-contents.ts`). */
  readonly drop: (contents: object) => boolean
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
}

/** What Electron answers for a crash asked for. */
const GONE = { reason: 'killed', exitCode: 2 }

const event = (): { preventDefault: () => void, defaultPrevented: boolean } => ({ preventDefault: () => {}, defaultPrevented: false })

/** The history of a clone: the entries of the contents it copied, kept apart from the tab's own history. */
function ownHistory (contents: ContentsLike, entries: HistoryEntry[], start: number): Record<string, unknown> {
  let index = start
  let moving = false
  const go = (to: number): void => {
    const entry = entries[to]
    if (entry === undefined || to === index) return
    index = to
    moving = true
    void contents.loadURL(entry.url).catch(() => {}).finally(() => { moving = false })
  }
  contents.on('did-navigate', (_event: unknown, url: string) => {
    if (moving || entries[index]?.url === url) return
    entries.splice(index + 1, entries.length, { url, title: '' })
    index = entries.length - 1
  })
  return {
    length: () => entries.length,
    getActiveIndex: () => index,
    getEntryAtIndex: (at: number) => entries[at] === undefined ? null : { ...entries[at] },
    getAllEntries: () => entries.map((entry) => ({ ...entry })),
    canGoBack: () => index > 0,
    canGoForward: () => index < entries.length - 1,
    canGoToOffset: (offset: number) => entries[index + offset] !== undefined,
    goBack: () => { go(index - 1) },
    goForward: () => { go(index + 1) },
    goToOffset: (offset: number) => { go(index + offset) },
    goToIndex: (at: number) => { go(at) },
    clear: () => { entries.splice(0, entries.length, ...(entries[index] === undefined ? [] : [entries[index] as HistoryEntry])); index = 0 },
    removeEntryAtIndex: (at: number) => {
      if (at === index || entries[at] === undefined) return false
      entries.splice(at, 1)
      if (at < index) index--
      return true
    },
    restore: async (given: { entries: HistoryEntry[], index?: number }) => {
      entries.splice(0, entries.length, ...given.entries)
      index = -1
      go(given.index ?? given.entries.length - 1)
    }
  }
}

export function addContentsLife (prototype: Record<string, any>, current: () => LifeDeps): void {
  const crashed = new WeakSet<object>()
  const emulated = new WeakMap<object, { given: Emulation, off: (() => void) | undefined }>()
  const reload = prototype['reload'] as ((this: ContentsLike) => void) | undefined

  prototype['isCrashed'] = function (this: ContentsLike): boolean { return crashed.has(this) }

  prototype['forcefullyCrashRenderer'] = function (this: ContentsLike): void {
    if (crashed.has(this)) return
    current().task(() => {
      if (crashed.has(this)) return
      crashed.add(this)
      if (!current().drop(this)) {
        const page = current().realmOf(this) as { document?: Document } | undefined
        page?.document?.documentElement?.style.setProperty('visibility', 'hidden', 'important')
      }
      try {
        const app = (current().electron() as { app?: { emit: (name: string, ...args: unknown[]) => void } }).app
        this.emit('render-process-gone', event(), { ...GONE })
        app?.emit('render-process-gone', event(), this, { ...GONE })
      } catch (error) {
        current().report(error)
      }
    })
  }

  prototype['reload'] = function (this: ContentsLike): void {
    if (!crashed.has(this)) { reload?.call(this); return }
    crashed.delete(this)
    const page = current().realmOf(this) as { document?: Document } | undefined
    // A page that was only hidden is still there: reloading it starts the app over.
    if (page !== undefined) { page.document?.documentElement?.style.removeProperty('visibility'); reload?.call(this); return }
    void this.loadURL(this.getURL()).catch(current().report)
  }
  prototype['reloadIgnoringCache'] = function (this: ContentsLike): void { this.reload() }

  prototype['clone'] = function (this: ContentsLike): unknown {
    const module = current().electron() as { WebContentsView?: new (options?: object) => { webContents: ContentsLike & Record<string, unknown> } }
    if (module.WebContentsView === undefined) throw new Error('webContents.clone: this page has no views to hold a copy in.')
    const address = this.getURL()
    const copy = new module.WebContentsView().webContents
    const source = this.navigationHistory
    const entries = source.getAllEntries().map((entry) => ({ ...entry }))
    const index = Math.max(0, source.getActiveIndex())
    if (entries[index] !== undefined && address !== '') entries[index] = { ...entries[index], url: address }
    const history = ownHistory(copy, entries.length === 0 ? [{ url: address, title: '' }] : entries, index)
    Object.defineProperty(copy, 'navigationHistory', { configurable: true, enumerable: true, value: history })
    for (const name of ['canGoBack', 'canGoForward', 'canGoToOffset', 'goBack', 'goForward', 'goToOffset', 'goToIndex']) {
      // orivon:locked-global -- `copy` is a `webContents` this module made, never a page global
      Object.defineProperty(copy, name, { configurable: true, value: history[name] })
    }
    if (address !== '') void copy.loadURL(address).catch(current().report)
    return copy
  }

  const apply = (contents: ContentsLike): void => {
    const kept = emulated.get(contents)
    const page = current().realmOf(contents)
    if (kept === undefined || page === undefined) return
    kept.off?.()
    kept.off = emulate(page, kept.given)
  }
  const listening = new WeakSet<object>()

  prototype['enableDeviceEmulation'] = function (this: ContentsLike, parameters?: Emulation): void {
    if (arguments.length === 0) throw new TypeError('Insufficient number of arguments.')
    emulated.get(this)?.off?.()
    emulated.set(this, { given: typeof parameters === 'object' && parameters !== null ? parameters : {}, off: undefined })
    if (!listening.has(this)) {
      listening.add(this)
      // A new document has none of the last one's changes.
      this.on('dom-ready', () => { const kept = emulated.get(this); if (kept !== undefined) { kept.off = undefined; apply(this) } })
    }
    apply(this)
  }

  prototype['disableDeviceEmulation'] = function (this: ContentsLike): void {
    emulated.get(this)?.off?.()
    emulated.delete(this)
  }
}
