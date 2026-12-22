// `session`: the app's sessions, as Electron's are.
//
// `defaultSession` is the session of main's `net` and of a window opened with no `partition` or `session`. Each
// partition is a session of its own, as in Electron: `fromPartition(name)` answers the same one for the same name, a
// `persist:` name a persistent one and any other one that lasts the run, and `''` (or `persist:` alone)
// `defaultSession`. `fromPath` answers `defaultSession` whatever it is given.
//
// What each session has of its own: a cookie store (`session-cookies.ts`), which nothing else on the computer shares,
// never the person's browser cookies; the cookies with an expiry of a persistent session are kept in the app's
// private files, the default session's in the session folder and a `persist:` partition's in `Partitions/<name>`
// under it, as Electron keeps them, and a partition without `persist:` keeps none past the run. Its `webRequest`
// hooks (`web-request.ts`), which the requests the shim sends in that session call. The user agent `setUserAgent` is
// given, which `getUserAgent` answers and those requests carry (`appUserAgent`); every other request leaves with the
// browser's own. Its `fetch`, main's network with the session's cookies, hooks and user agent. The connections the
// shim's client holds open in it (`connections.ts`), which `closeAllConnections` closes. `clearStorageData` and
// `clearData`, which empty its own cookie store; every other storage they name is the browser's storage of the site,
// the one storage every page of the app has whatever its window's session, and is left as it is.
//
// Every session's `protocol` is the `protocol` module. A session is an emitter whose events never fire. What does
// nothing, rejects or throws (`setProxy`, the handlers) is a row of `support-rows.ts`, which `inert.ts` puts on the
// sessions' shared prototype, not a member here. Any other member throws by name when called.

import { createConnections, type Connections } from './connections.js'
import { resolveHost, type Lookup, type ResolvedHost } from './resolve-host.js'
import { EventEmitter } from './emitter.js'
import { cookieAccess, createSessionCookies, type CookieStorage, type SessionCookies } from './session-cookies.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { createWebRequest, type ElectronWebRequest } from './web-request.js'

type Fetch = (...args: any[]) => Promise<unknown>

export interface SessionDeps {
  /** The page's user agent, read at each call. */
  readonly userAgent: () => string
  /** The `fetch` of `session`: main's network with that session's cookies, hooks and user agent. Asked once for each session. */
  readonly fetchOf: (session: ElectronSession) => Fetch
  /** The `protocol` module of the realm, read at each access. */
  readonly protocol: () => unknown
  /**
   * Where a persistent session keeps its cookies with an expiry between visits, by the folder of its data under the
   * session folder: `''` for the default session, `Partitions/<name>` for a `persist:` partition. Without it nothing
   * outlives the page.
   */
  readonly storage?: ((folder: string) => CookieStorage) | undefined
  /** Where an error goes that no caller is left to catch (a throwing `changed` or `webRequest` listener). */
  readonly report?: ((error: unknown) => void) | undefined
  /** Told each time a `webRequest` listener is set in any session. */
  readonly listening?: (() => void) | undefined
  /** The realm's `dns`, for `resolveHost`. */
  readonly dns?: (() => Lookup | undefined) | undefined
  /** Where `webRequest` says a filter is written in a deprecated way. */
  readonly warn?: ((message: string) => void) | undefined
  /** The bytes of a request body as a `webRequest` listener reads them: a `Buffer` of the realm's Node layer, where it has one. */
  readonly bytes?: ((data: Uint8Array) => unknown) | undefined
}

export interface ElectronSession extends EventEmitter {
  /** The session's own cookie store, and its `changed` event. */
  readonly cookies: SessionCookies
  /** The app's hooks on the requests the shim sends in this session. */
  readonly webRequest: ElectronWebRequest
  readonly protocol: unknown
  /** `false` for a partition without `persist:`, whose cookies last the run. */
  isPersistent: () => boolean
  /** What `setUserAgent` was given, else the page's own. */
  getUserAgent: () => string
  /** Kept, and answered by `getUserAgent`. The requests the shim sends in this session carry it. */
  setUserAgent: (userAgent: string, acceptLanguages?: string) => void
  fetch: Fetch
  resolveHost: (host: string, options?: { readonly queryType?: unknown }) => Promise<ResolvedHost>
  /**
   * Empties the session's cookie store where `storages` lists `cookies` or is left out; given an `origin`, takes out
   * only the cookies of its host, a domain cookie over that host included. Every other storage is left as it is.
   */
  clearStorageData: (options?: { readonly origin?: unknown, readonly storages?: unknown }) => Promise<void>
  /** Closes the connections the shim's client holds open in this session, failing what is in flight, and resolves once they are closed. */
  closeAllConnections: () => Promise<void>
  /**
   * Clears what the session holds: its cookies, where `dataTypes` lists `cookies` or is left out; with `origins`,
   * those of each origin's host and the domains over it, and with `excludeOrigins` every other. Throws for both.
   */
  clearData: (options?: ClearDataOptions) => Promise<void>
}

/** The options of `clearData` that are read. */
export interface ClearDataOptions {
  readonly dataTypes?: unknown
  readonly origins?: unknown
  readonly excludeOrigins?: unknown
}

export interface ElectronSessionModule {
  readonly defaultSession: ElectronSession
  fromPartition: (partition: string, options?: unknown) => ElectronSession
  fromPath: (path: string, options?: unknown) => ElectronSession
}

const refusing = <T extends object>(known: T, name: string): T => refusingProxy(known, (member) => notConsidered(`${name}.${member}`))

const SET_AGENT = Symbol.for('orivon.electron.sessionUserAgent')
const CONNECTIONS = Symbol.for('orivon.electron.sessionConnections')
// Under a symbol, as the emitter keeps its listeners: a member called through the Proxy around a session still finds it.
const STATE = Symbol('orivon.electron.session')

/** What `setUserAgent` of `session` was given, or `undefined` before it was given anything: the user agent a request the shim sends carries. */
export function appUserAgent (session: unknown): string | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [SET_AGENT]?: () => string | undefined })[SET_AGENT]?.()
}

/** The connections the shim's client holds open in `session`, or `undefined` for anything that is no session of this module. */
export function sessionConnections (session: unknown): Connections | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [CONNECTIONS]?: Connections })[CONNECTIONS]
}

/** The hosts of `origins`, a list of origins; a TypeError names the first that is not one. */
function hostsOf (origins: unknown): string[] {
  if (!Array.isArray(origins)) throw new TypeError('clearData: origins and excludeOrigins are lists of origins')
  return origins.map((origin) => {
    try {
      return new URL(String(origin)).hostname
    } catch {
      throw new TypeError(`clearData: '${String(origin)}' is not an origin`)
    }
  })
}

/** Characters Chromium escapes in a path, and `/` and `\`, so that a partition's name is one folder. */
const ESCAPED = /[^\x21-\x7e]|["#%:<>?[\\\]^`{|}/]/

/**
 * The folder of a `persist:` partition's data, as Electron names it: the name in lower case, with every character
 * Chromium escapes in a path written `%XX` (each byte of one outside ASCII), and `/` and `\` too. A name of dots alone is
 * escaped whole, so no name leaves `Partitions`.
 */
export function partitionFolder (name: string): string {
  const escape = (text: string): string => [...new TextEncoder().encode(text)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')
  const lower = name.toLowerCase()
  if (/^\.+$/.test(lower)) return escape(lower)
  return [...lower].map((character) => ESCAPED.test(character) ? escape(character) : character).join('')
}

export function createSession (deps: SessionDeps): ElectronSessionModule {
  const report = deps.report ?? ((error: unknown) => { queueMicrotask(() => { throw error }) })
  const warn = deps.warn ?? ((message: string) => { console.warn(message) })

  interface State {
    readonly persistent: boolean
    readonly fetch: Fetch
    userAgent: string | undefined
  }

  class Session extends EventEmitter implements ElectronSession {
    readonly cookies: SessionCookies
    readonly webRequest: ElectronWebRequest
    readonly [STATE]: State
    // Under a symbol: no listing of the session shows it, and the shim's client reads it through the Proxy around the session.
    readonly [SET_AGENT] = (): string | undefined => this[STATE].userAgent
    readonly [CONNECTIONS] = createConnections()

    /** `folder`: where under the session folder its cookies with an expiry are kept, or `undefined` for a session that lasts the run. */
    constructor (folder: string | undefined) {
      super()
      const storage = folder === undefined ? undefined : deps.storage?.(folder)
      this.cookies = refusing(createSessionCookies({ storage, report: deps.report }), 'session.cookies')
      this.webRequest = refusing(createWebRequest({ report, warn, bytes: deps.bytes, listening: deps.listening }), 'session.webRequest')
      this[STATE] = { persistent: folder !== undefined, fetch: deps.fetchOf(this), userAgent: undefined }
    }

    get protocol (): unknown { return deps.protocol() }
    isPersistent (): boolean { return this[STATE].persistent }
    getUserAgent (): string { return this[STATE].userAgent ?? deps.userAgent() }
    setUserAgent (value: string, _acceptLanguages?: string): void { this[STATE].userAgent = String(value) }
    fetch (...args: unknown[]): Promise<unknown> { return this[STATE].fetch(...args) }
    async resolveHost (host: string, options?: { readonly queryType?: unknown }): Promise<ResolvedHost> { return await resolveHost(deps.dns?.(), host, options) }
    async clearStorageData (options?: { readonly origin?: unknown, readonly storages?: unknown }): Promise<void> {
      const { origin, storages } = options ?? {}
      if (Array.isArray(storages) && !storages.some((storage) => String(storage).toLowerCase() === 'cookies')) return
      let host: string | undefined
      if (typeof origin === 'string' && origin !== '') {
        try { host = new URL(origin).hostname } catch { return }
      }
      await cookieAccess(this.cookies)?.clear(host)
    }

    async closeAllConnections (): Promise<void> { await this[CONNECTIONS].closeAll() }

    /**
     * Synchronous in what it refuses, as Electron's is. The cookies of an origin are those of its host and of the
     * domains over it: Electron takes the whole registrable domain, which needs the public suffix list this package
     * does not have. Every other data type is the browser's storage of the site, which this session does not hold.
     */
    clearData (options?: ClearDataOptions): Promise<void> {
      const { dataTypes, origins, excludeOrigins } = options ?? {}
      if (origins !== undefined && excludeOrigins !== undefined) throw new Error("Cannot provide both 'origins' and 'excludeOrigins'")
      const only = origins === undefined ? undefined : hostsOf(origins)
      const except = excludeOrigins === undefined ? undefined : hostsOf(excludeOrigins)
      const cookies = dataTypes === undefined || (Array.isArray(dataTypes) && dataTypes.some((type) => String(type) === 'cookies'))
      if (!cookies) return Promise.resolve()
      const access = cookieAccess(this.cookies)
      if (access === undefined) return Promise.resolve()
      if (only === undefined && except === undefined) return access.clear()
      return access.clearWhere((covers) => only !== undefined ? only.some(covers) : !(except ?? []).some(covers))
    }
  }

  const defaultSession = refusing(new Session(''), 'session')
  /** The partitions asked for, by `persist:` and name or by name alone. */
  const partitions = new Map<string, ElectronSession>()

  const fromPartition = (partition: string, _options?: unknown): ElectronSession => {
    if (typeof partition !== 'string') throw new TypeError(`session.fromPartition: the partition must be a string, not ${typeof partition}.`)
    const persistent = partition.startsWith('persist:')
    const name = persistent ? partition.slice('persist:'.length) : partition
    if (name === '') return defaultSession
    const key = `${persistent ? 'persist:' : 'run:'}${name}`
    let found = partitions.get(key)
    if (found === undefined) {
      found = refusing(new Session(persistent ? `Partitions/${partitionFolder(name)}` : undefined), 'session')
      partitions.set(key, found)
    }
    return found
  }

  return refusing({ defaultSession, fromPartition, fromPath: () => defaultSession }, 'session')
}
