// `session.cookies`: Electron's promise API and its `changed` event over a cookie jar the session keeps for itself.
//
// In Electron the session has a cookie store that nothing else on the computer shares. This is the same: the jar
// (`cookie-jar.ts`) is the app's own, never the person's browser cookies. A cookie with an expiry is written to a store
// the caller gives (the app's private files, `fs-cookie-storage.ts`) and is back at the next start; one without lasts
// until the page goes. Every member waits for the store to be read once, so a `get` made at start sees what the last
// visit kept.
//
// The members hold their state in closures and not in private fields: `this` is a Proxy when an app calls them
// through the wrapper that refuses unknown members.

import { createCookieJar, keyOf, type Cookie, type CookieChange, type CookieDetails, type CookieFilter } from './cookie-jar.js'
import { EventEmitter } from './emitter.js'

/** Where the cookies with an expiry are kept between visits: one text, read once and written whole. */
export interface CookieStorage {
  /** The text last saved, or `undefined` where there is none. */
  load (): Promise<string | undefined>
  save (text: string): Promise<void>
  /** Runs `run` while no other tab of the site is in the middle of the same. */
  held?<T> (run: () => Promise<T>): Promise<T>
}

export interface CookiesDeps {
  /** Without one nothing outlives the page. */
  readonly storage?: CookieStorage | undefined
  readonly clock?: () => number
  /** Where a store that cannot be written is said, once. */
  readonly warn?: (message: string, error?: unknown) => void
  /** Where an error goes that no caller is left to catch: a listener of `changed` that threw. */
  readonly report?: ((error: unknown) => void) | undefined
}

export interface SessionCookies extends EventEmitter {
  get: (filter?: CookieFilter) => Promise<Cookie[]>
  set: (details: CookieDetails) => Promise<void>
  remove: (url: string, name: string) => Promise<void>
  flushStore: () => Promise<void>
}

/**
 * What the shim's own requests (`net.fetch`, a page without web security) ask of the jar: the header an address
 * carries, and keeping what an answer sets; and what `session.clearStorageData` and `session.clearData` ask: taking
 * every cookie out, those of one host, or those a test picks.
 */
export interface CookieAccess {
  /** With `from`, the header as a request of a page of that origin carries it (`cookie-jar.ts`). */
  header: (url: string, from?: string) => Promise<string>
  keep: (url: string, lines: readonly string[], from?: string) => Promise<void>
  clear: (host?: string) => Promise<void>
  /** Takes out the cookies `matches` answers `true` for, given a test of whether a cookie's domain is a host or a domain over it. */
  clearWhere: (matches: (covers: (host: string) => boolean) => boolean) => Promise<void>
  /**
   * For a page's `document.cookie`, which answers at once: what a script at `url` reads, from what is in memory, and
   * a line it writes. A line is written to the app's files where `keep` says so, or once the app has used the store.
   */
  read: (url: string) => string
  /** The reading of the kept cookies, while it is under way or yet to start; `undefined` once `read` answers them. */
  loading: () => Promise<void> | undefined
  write: (url: string, line: string, keep: boolean) => void
  /** `removed` is told of each cookie the app takes out of the store, not of one a new value replaces. */
  watch: (removed: (cookie: Cookie) => void) => void
}

const byKey = (cookies: readonly Cookie[]): Map<string, Cookie> => new Map(cookies.map((cookie) => [keyOf(cookie), cookie]))

/**
 * The file another tab may have written, with this tab's own changes made to it: what differs between `before`, the
 * cookies this tab last read or wrote, and `now`, those it holds. One that ran out was not taken out by anyone.
 */
function withOwn (file: readonly Cookie[], before: ReadonlyMap<string, Cookie>, now: ReadonlyMap<string, Cookie>, time: number): Cookie[] {
  const out = byKey(file)
  for (const [key, cookie] of before) if (!now.has(key) && (cookie.expirationDate ?? 0) * 1000 > time) out.delete(key)
  for (const [key, cookie] of now) if (JSON.stringify(before.get(key)) !== JSON.stringify(cookie)) out.set(key, cookie)
  return [...out.values()]
}

/** Whether a failed read says nothing is kept (no file, or a text that is not ours), and not that what is kept could not be read. */
export function nothingKept (error: unknown): boolean {
  return error instanceof SyntaxError || (error as { code?: unknown } | null)?.code === 'ENOENT'
}

const ACCESS = Symbol.for('orivon.electron.cookieAccess')
const STORE_VERSION = 1

/** The access a session's `cookies` object gives the shim's requests, or `undefined` for anything else. */
export function cookieAccess (cookies: unknown): CookieAccess | undefined {
  if (typeof cookies !== 'object' || cookies === null) return undefined
  return (cookies as { [ACCESS]?: CookieAccess })[ACCESS]
}

export function createSessionCookies (deps: CookiesDeps = {}): SessionCookies {
  const { storage } = deps
  const jar = createCookieJar(deps.clock)
  const emitter = new EventEmitter()
  const report = deps.report ?? ((error: unknown) => { queueMicrotask(() => { throw error }) })
  const warn = deps.warn ?? ((message: string, error?: unknown) => { console.warn(message, error) })

  let loading: Promise<void> | undefined
  let loaded = false
  /** Set where the first read failed: what is kept is still to be taken into the jar. */
  let unread = false
  /** Whether the app itself has asked the store for anything. */
  let used = false
  const watchers: Array<(cookie: Cookie) => void> = []
  const clock = deps.clock ?? Date.now
  /** The cookies this tab last read from the file or wrote to it. */
  let before = new Map<string, Cookie>()
  /** The clearings not yet made to the file, which take what other tabs saved too. */
  const clears: Array<Parameters<CookieAccess['clearWhere']>[0]> = []
  /** The cookies a text of the store holds, or `undefined` for one that is not ours. */
  const keptIn = (text: string | undefined): Cookie[] | undefined => {
    const kept = text === undefined ? undefined : (JSON.parse(text) as { cookies?: unknown } | null)?.cookies
    if (!Array.isArray(kept)) return undefined
    const file = createCookieJar(clock)
    file.load(kept)
    return file.snapshot()
  }
  const ready = (): Promise<void> => {
    loading ??= (async () => {
      if (storage === undefined) return
      try {
        const kept = keptIn(await storage.load())
        if (kept !== undefined) {
          before = byKey(kept)
          jar.load(kept)
        }
      } catch (error) {
        if (nothingKept(error)) return
        unread = true
        said = true
        warn('session.cookies: the kept cookies could not be read, so they are not seen until they can be. They are left as they are.', error)
      }
    })().then(() => { loaded = true })
    return loading
  }

  let dirty = false
  let saving: Promise<void> | undefined
  let said = false
  /** Writes this tab's changes over what the file holds now. A file that is there and cannot be read is not written over. */
  async function write (store: CookieStorage): Promise<void> {
    let kept: Cookie[] | undefined
    try { kept = keptIn(await store.load()) } catch (error) { if (!nothingKept(error)) throw error }
    if (unread && kept !== undefined) {
      const file = createCookieJar(clock)
      file.load(kept)
      for (const matches of clears) file.clearWhere(matches)
      const held = byKey(jar.snapshot())
      const missed = file.snapshot().filter((cookie) => !held.has(keyOf(cookie)))
      jar.load(missed)
      before = byKey(missed)
    }
    unread = false
    const mine = jar.snapshot()
    const cleared = clears.length
    let cookies = mine
    if (kept !== undefined) {
      const file = createCookieJar(clock)
      file.load(kept)
      for (const matches of clears.slice(0, cleared)) file.clearWhere(matches)
      cookies = withOwn(file.snapshot(), before, byKey(mine), clock())
    } else if (mine.length === 0 && before.size === 0) return
    await store.save(JSON.stringify({ version: STORE_VERSION, cookies }))
    before = byKey(mine)
    clears.splice(0, cleared)
  }
  async function drain (): Promise<void> {
    // One turn first, so the changes of one task are one write.
    await Promise.resolve()
    try {
      while (dirty) {
        dirty = false
        try {
          if (storage !== undefined) await (storage.held === undefined ? write(storage) : storage.held(async () => { await write(storage) }))
        } catch (error) {
          if (!said) { said = true; warn('session.cookies: the cookies with an expiry could not be written, so they last only until this page closes.', error) }
        }
      }
    } finally { saving = undefined }
  }
  const save = (): void => {
    if (storage === undefined) return
    dirty = true
    saving ??= drain()
  }
  const persist = (changes: readonly CookieChange[]): void => {
    if (changes.some((change) => !change.cookie.session)) save()
  }
  /** Clears the jar now and the file at its next write. */
  const clearing = async (matches: Parameters<CookieAccess['clearWhere']>[0]): Promise<void> => {
    await run(() => {
      const changes = jar.clearWhere(matches)
      for (const { cookie } of changes) before.delete(keyOf(cookie))
      if (storage !== undefined) { clears.push(matches); save() }
      return { result: undefined, changes }
    })
  }

  const announce = (changes: readonly CookieChange[]): void => {
    for (const { cookie, cause, removed } of changes) {
      if (removed && cause !== 'overwrite') for (const watcher of watchers) watcher(cookie)
      try { emitter.emit('changed', { defaultPrevented: false, preventDefault () {} }, cookie, cause, removed) } catch (error) { report(error) }
    }
  }

  /** Waits for the store, takes out what has run out, runs `act`, and tells the app and the store of everything that changed. */
  async function run<T> (act: () => { result: T, changes: CookieChange[] }): Promise<T> {
    await ready()
    const expired = jar.purge()
    const { result, changes } = act()
    persist([...expired, ...changes])
    announce([...expired, ...changes])
    return result
  }

  const own = async <T>(act: () => { result: T, changes: CookieChange[] }): Promise<T> => {
    used = true
    return await run(act)
  }

  const cookies = Object.assign(emitter, {
    get: (filter?: CookieFilter) => own(() => ({ result: jar.get(filter ?? {}), changes: [] })),
    set: async (details: CookieDetails): Promise<void> => own(() => ({ result: undefined, changes: jar.set(details) })),
    remove: async (url: string, name: string): Promise<void> => own(() => ({ result: undefined, changes: jar.remove(url, name) })),
    flushStore: async (): Promise<void> => {
      used = true
      await ready()
      await saving
    }
  })

  const access: CookieAccess = {
    header: (url, from) => run(() => ({ result: jar.header(url, { from }), changes: [] })),
    keep: async (url, lines, from) => run(() => ({ result: undefined, changes: jar.setFromResponse(url, lines, from) })),
    clear: async (host) => clearing((covers) => host === undefined || covers(host)),
    clearWhere: clearing,
    loading: () => loaded || storage === undefined ? undefined : ready(),
    read: (url) => {
      void ready()
      return jar.header(url, { scripts: true })
    },
    write: (url, line, keep) => {
      const changes = jar.setFromDocument(url, line)
      const early = !loaded
      void ready().then(() => {
        // A removal made before the store was read is made again, or the kept cookie would be back.
        const again = early ? jar.setFromDocument(url, line) : []
        if (keep || used) persist([...changes, ...again])
      })
      queueMicrotask(() => { announce(changes) })
    },
    watch: (removed) => { watchers.push(removed) }
  }
  // A symbol key: no listing of the object shows it, and the guard of page globals reads no computed `defineProperty`.
  return Object.assign(cookies, { [ACCESS]: access })
}
