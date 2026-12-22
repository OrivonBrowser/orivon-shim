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

import { createCookieJar, type Cookie, type CookieChange, type CookieDetails, type CookieFilter } from './cookie-jar.js'
import { EventEmitter } from './emitter.js'

/** Where the cookies with an expiry are kept between visits: one text, read once and written whole. */
export interface CookieStorage {
  /** The text last saved, or `undefined` where there is none. */
  load (): Promise<string | undefined>
  save (text: string): Promise<void>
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
  header: (url: string) => Promise<string>
  keep: (url: string, lines: readonly string[]) => Promise<void>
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
  /** Whether the app itself has asked the store for anything. */
  let used = false
  const watchers: Array<(cookie: Cookie) => void> = []
  const ready = (): Promise<void> => {
    loading ??= (async () => {
      if (storage === undefined) return
      try {
        const text = await storage.load()
        const kept = text === undefined ? undefined : (JSON.parse(text) as { cookies?: unknown } | null)?.cookies
        if (Array.isArray(kept)) jar.load(kept)
      } catch { /* a store that is missing, unreadable or not ours is an empty one */ }
    })().then(() => { loaded = true })
    return loading
  }

  let dirty = false
  let saving: Promise<void> | undefined
  let said = false
  async function drain (): Promise<void> {
    // One turn first, so the changes of one task are one write.
    await Promise.resolve()
    try {
      while (dirty) {
        dirty = false
        try { await storage?.save(JSON.stringify({ version: STORE_VERSION, cookies: jar.snapshot() })) } catch (error) {
          if (!said) { said = true; warn('session.cookies: the cookies with an expiry could not be written, so they last only until this page closes.', error) }
        }
      }
    } finally { saving = undefined }
  }
  const persist = (changes: readonly CookieChange[]): void => {
    if (storage === undefined || !changes.some((change) => !change.cookie.session)) return
    dirty = true
    saving ??= drain()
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
    header: (url) => run(() => ({ result: jar.header(url), changes: [] })),
    keep: async (url, lines) => run(() => ({ result: undefined, changes: jar.setFromResponse(url, lines) })),
    clear: async (host) => run(() => ({ result: undefined, changes: jar.clear(host) })),
    clearWhere: async (matches) => run(() => ({ result: undefined, changes: jar.clearWhere(matches) })),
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
        if (early) jar.setFromDocument(url, line)
        if (keep || used) persist(changes)
      })
      queueMicrotask(() => { announce(changes) })
    },
    watch: (removed) => { watchers.push(removed) }
  }
  // A symbol key: no listing of the object shows it, and the guard of page globals reads no computed `defineProperty`.
  return Object.assign(cookies, { [ACCESS]: access })
}
