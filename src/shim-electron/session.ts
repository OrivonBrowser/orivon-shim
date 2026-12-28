// `session`: the app's sessions, as Electron's are.
//
// `defaultSession` is the session of main's `net` and of a window opened with no `partition` or `session`. Each
// partition is a session of its own, as in Electron: `fromPartition(name)` answers the same one for the same name, a
// `persist:` name a persistent one and any other one that lasts the run, and `''` (or `persist:` alone)
// `defaultSession`. `fromPath` answers the persistent session of a folder, by its path.
//
// What each session has of its own: a cookie store (`session-cookies.ts`), which nothing else on the computer shares,
// never the person's browser cookies; the cookies with an expiry of a persistent session are kept in the app's
// private files, the default session's in the session folder, a `persist:` partition's in `Partitions/<name>` under it,
// as Electron keeps them, and a `fromPath` session's in its folder. Its `webRequest` hooks (`web-request.ts`), which
// the requests the shim sends in that session call. The user agent `setUserAgent` is given, which `getUserAgent`
// answers and those requests carry (`appUserAgent`). Its `fetch`, main's network with the session's cookies, hooks and
// user agent. The connections the shim's client holds open in it (`connections.ts`). The browser storage of the pages
// in it and its permission handlers, which `session-pages.ts` gives each page. Its `will-download`, which fires for
// the download links of its pages and `downloadURL` (`download-item.ts`).
//
// Every session's `protocol` is the `protocol` module. A session is an emitter; `will-download` is the one event a tab
// has for it. What does nothing, rejects or throws is a row of `support-rows.ts`, which `inert.ts` puts on the
// sessions' shared prototype, not a member here. Any other member throws by name when called.

import { createConnections, type Connections } from './connections.js'
import { resolveHost, type Lookup, type ResolvedHost } from './resolve-host.js'
import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { readInterrupted, type Interrupted, type InterruptedOptions } from './interrupted-download.js'
import type { PermissionHandlers } from './permission-handlers.js'
import type { ProxyRoute, RouteEnv } from './proxy-route.js'
import { hasShown, sweepShown } from './proxy-shown.js'
import { createSessionProxy, type SessionProxy } from './session-proxy.js'
import type { SessionContents } from './session-pages.js'
import { createServiceWorkerWatch, type ServiceWorkerWatch } from './session-service-workers.js'
import { createPreloadScripts, type FindPreload, type PreloadRegistration, type PreloadScript, type PreloadScripts } from './session-preloads.js'
import { STORAGE_KINDS, type StorageKind } from './session-storage.js'
import { cookieAccess, createSessionCookies, type CookieStorage, type SessionCookies } from './session-cookies.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { createSpellWords, type SpellWords } from './spell-words.js'
import { createWebRequest, type ElectronWebRequest } from './web-request.js'
import { disableEmulation, enableEmulation } from './net-emulation.js'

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
  /** Where a persistent session keeps the words of its spell checker dictionary, by the same folder. */
  readonly wordStorage?: ((folder: string) => CookieStorage) | undefined
  /** What the pages of the app do for a session (`session-pages.ts`); a realm with no window model has none. */
  readonly pages?: (() => SessionPagesLike | undefined) | undefined
  /** `app.getPath('sessionData')`, read at each use. */
  readonly sessionData?: (() => string) | undefined
  /** The origin of the site, which is the one whose storage the pages hold. */
  readonly ownOrigin?: (() => string | undefined) | undefined
  /** Where an error goes that no caller is left to catch (a throwing `changed` or `webRequest` listener). */
  readonly report?: ((error: unknown) => void) | undefined
  /** The bundle of a preload script's path (`BootConfig.preloads`); a page with no build has none. */
  readonly preload?: FindPreload | undefined
  /** Told of every session as it is made, the default one excepted. */
  readonly created?: ((session: ElectronSession) => void) | undefined
  /** Told each time a `webRequest` listener is set in any session. */
  readonly listening?: (() => void) | undefined
  /** The site's service workers, shared by the sessions; without it none is listed. */
  readonly serviceWorkers?: (() => ServiceWorkerWatch) | undefined
  /** The realm's `dns`, for `resolveHost`. */
  readonly dns?: (() => Lookup | undefined) | undefined
  /** What a session reaches a proxy with; without it `setProxy` takes no proxy. */
  readonly proxy?: ((session: ElectronSession) => RouteEnv) | undefined
  /** Where `webRequest` says a filter is written in a deprecated way. */
  readonly warn?: ((message: string) => void) | undefined
  /** The bytes of a request body as a `webRequest` listener reads them: a `Buffer` of the realm's Node layer, where it has one. */
  readonly bytes?: ((data: Uint8Array) => unknown) | undefined
}

/** What a session asks of the app's pages. */
export interface SessionPagesLike {
  download: (session: unknown, url: string, contents?: SessionContents, options?: { readonly headers?: Record<string, string> | undefined }) => void
  clear: (session: unknown, kinds: readonly StorageKind[], cookies: boolean) => Promise<void>
  interrupted: (session: unknown, from: Interrupted) => void
  armPermissions: () => void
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
  /** The folder of the session's data, or `null` for one kept in memory. */
  getStoragePath: () => string | null
  readonly storagePath: string | null
  /** Empties the storages listed, or all: the session's cookie store and the browser storage of its pages. */
  clearStorageData: (options?: { readonly origin?: unknown, readonly storages?: unknown }) => Promise<void>
  /** Closes the connections the shim's client holds open in this session, failing what is in flight, and resolves once they are closed. */
  closeAllConnections: () => Promise<void>
  /**
   * Clears what the session holds, of the `dataTypes` listed or all; with `origins`, those of each origin, and with
   * `excludeOrigins` every other. Throws for both.
   */
  clearData: (options?: ClearDataOptions) => Promise<void>
  /** Resolve at once: the browser owns its caches. */
  clearCache: () => Promise<void>
  clearAuthCache: () => Promise<void>
  clearHostResolverCache: () => Promise<void>
  clearCodeCaches: () => Promise<void>
  /** Downloads `url` in the session, as `webContents.downloadURL` does in its page's. */
  downloadURL: (url: string, options?: { readonly headers?: Record<string, string> }) => void
  /** Hands `will-download` a download of an earlier run as `interrupted`; `resume()` asks for the rest. */
  createInterruptedDownload: (options: InterruptedOptions) => void
  setDownloadPath: (path: string) => void
  getDownloadPath: () => string | undefined
  /** The session's requests the shim sends go through the proxy named; `direct` and `system` leave the ordinary route. */
  setProxy: (config?: ProxyConfig) => Promise<void>
  forceReloadProxyConfig: () => Promise<void>
  resolveProxy: (url: string) => Promise<string>
  setPermissionRequestHandler: (handler: PermissionHandlers['request'] | null) => void
  setPermissionCheckHandler: (handler: PermissionHandlers['check'] | null) => void
  /** Adds a script that runs in each page of the session before the window's preload, and answers its id. */
  registerPreloadScript: (script: PreloadRegistration) => string
  unregisterPreloadScript: (id: string) => void
  getPreloadScripts: () => PreloadScript[]
  /** Deprecated: replaces the `frame` scripts with these paths. */
  setPreloads: (preloads: readonly string[]) => void
  /** Deprecated: the paths of the `frame` scripts. */
  getPreloads: () => string[]
}

export interface ProxyConfig {
  readonly mode?: unknown
  readonly proxyRules?: unknown
  readonly pacScript?: unknown
  readonly proxyBypassRules?: unknown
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

/** `known` as the object Electron names `name`; `list` for one whose members are not the module's, as a partition's session. */
const refusing = <T extends object>(known: T, name: string, list: string = name): T => refusingProxy(known, (member) => notConsidered(`${name}.${member}`), REFUSED_MEMBERS[list] ?? [])

const SET_AGENT = Symbol.for('orivon.electron.sessionUserAgent')
const CONNECTIONS = Symbol.for('orivon.electron.sessionConnections')
const DOWNLOAD_FOR = Symbol.for('orivon.electron.sessionDownloadFor')
const PROXY = Symbol.for('orivon.electron.sessionProxy')
const PARTITION = Symbol.for('orivon.electron.sessionPartition')
const HANDLERS = Symbol.for('orivon.electron.sessionPermissionHandlers')
const PRELOADS = Symbol.for('orivon.electron.sessionPreloads')

/** Where a session keeps what is its own: `folder` under `Partitions` or `Sessions`, or `undefined` for the default session. */
export interface SessionPartition {
  readonly folder: string | undefined
  readonly persistent: boolean
}

export function sessionPartition (session: unknown): SessionPartition | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [PARTITION]?: () => SessionPartition })[PARTITION]?.()
}

export function sessionHandlers (session: unknown): PermissionHandlers | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [HANDLERS]?: () => PermissionHandlers })[HANDLERS]?.()
}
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

/** The proxy `setProxy` gave `session`, or `undefined` while it takes the ordinary route. */
export function sessionProxy (session: unknown): ProxyRoute | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [PROXY]?: SessionProxy })[PROXY]?.route()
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

/** `path` with no `.`, `..` or doubled and trailing slashes, so that one folder is one session. */
function normalizedPath (path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** The kinds of browser storage a list of `clearStorageData`'s `storages` or `clearData`'s `dataTypes` names. */
function kindsOf (listed: readonly unknown[], names: Readonly<Record<string, readonly StorageKind[]>>): StorageKind[] {
  return [...new Set(listed.flatMap((entry) => names[String(entry).toLowerCase()] ?? []))]
}

const STORAGES: Readonly<Record<string, readonly StorageKind[]>> = Object.fromEntries(STORAGE_KINDS.map((kind) => [kind, [kind]]))
const DATA_TYPES: Readonly<Record<string, readonly StorageKind[]>> = {
  localstorage: ['localstorage'], indexeddb: ['indexdb'], serviceworkers: ['serviceworkers', 'cachestorage'], filesystems: ['filesystem']
}

/** No call of the browser's clears what it keeps for a shown page, so a clearing that covers one says so. */
const SHOWN_KEPT = 'Security warning: this session has shown pages of other sites. Their cookies and storage are the browser\'s and are NOT cleared: ' +
  'a person signed in on one of them stays signed in.'

export function createSession (deps: SessionDeps): ElectronSessionModule {
  const report = deps.report ?? ((error: unknown) => { queueMicrotask(() => { throw error }) })
  const warn = deps.warn ?? ((message: string) => { console.warn(message) })

  interface State {
    readonly persistent: boolean
    readonly fetch: Fetch
    userAgent: string | undefined
    readonly partition: SessionPartition
    readonly path: () => string | null
    downloadPath: string | undefined
    handlers: PermissionHandlers
    readonly preloads: PreloadScripts
    /** The words added to the spell checker's dictionary of the session. */
    readonly words: SpellWords
    spellCheck: boolean
    serviceWorkers: unknown
  }

  const workers = deps.serviceWorkers?.() ?? createServiceWorkerWatch({ container: () => undefined, report })

  class Session extends EventEmitter implements ElectronSession {
    readonly cookies: SessionCookies
    readonly webRequest: ElectronWebRequest
    readonly [STATE]: State
    // Under a symbol: no listing of the session shows it, and the shim's client reads it through the Proxy around the session.
    readonly [SET_AGENT] = (): string | undefined => this[STATE].userAgent
    readonly [CONNECTIONS] = createConnections()
    // Made as a session is, so that the requests of the shim read it through the Proxy around the session.
    readonly [PROXY]: SessionProxy = createSessionProxy(deps.proxy?.(this), () => { deps.listening?.() })
    readonly [DOWNLOAD_FOR] = (url: string, contents: SessionContents, options?: { readonly headers?: Record<string, string> }): void => {
      deps.pages?.()?.download(this, url, contents, options)
    }

    readonly [PARTITION] = (): SessionPartition => this[STATE].partition
    readonly [HANDLERS] = (): PermissionHandlers => this[STATE].handlers
    readonly [PRELOADS] = () => this[STATE].preloads.bundles()

    /**
     * `folder`: where its cookies with an expiry are kept, under the session folder unless it begins with `/`, or
     * `undefined` for a session that lasts the run. `partition`: the folder its pages' storage is named by.
     */
    constructor (folder: string | undefined, partition: string | undefined) {
      super()
      const storage = folder === undefined ? undefined : deps.storage?.(folder)
      this.cookies = refusing(createSessionCookies({ storage, report: deps.report }), 'session.cookies')
      this.webRequest = refusing(createWebRequest({ report, warn, bytes: deps.bytes, listening: deps.listening }), 'session.webRequest')
      const persistent = folder !== undefined
      const path = (): string | null => {
        if (folder === undefined) return null
        if (folder.startsWith('/')) return folder
        const root = deps.sessionData?.() ?? ''
        return folder === '' ? root : `${root}/${folder}`
      }
      this[STATE] = { persistent, fetch: deps.fetchOf(this), userAgent: undefined, partition: { folder: partition, persistent }, path, downloadPath: undefined, handlers: {}, preloads: createPreloadScripts(deps.preload), words: createSpellWords(folder === undefined ? undefined : deps.wordStorage?.(folder), (error) => { deps.report?.(error) }), spellCheck: true, serviceWorkers: undefined }
    }

    get protocol (): unknown { return deps.protocol() }
    isPersistent (): boolean { return this[STATE].persistent }
    getUserAgent (): string { return this[STATE].userAgent ?? deps.userAgent() }
    setUserAgent (value: string, _acceptLanguages?: string): void { this[STATE].userAgent = String(value) }
    fetch (...args: unknown[]): Promise<unknown> { return this[STATE].fetch(...args) }
    enableNetworkEmulation (options: unknown): void { enableEmulation(this, options) }
    disableNetworkEmulation (): void { disableEmulation(this) }
    async resolveHost (host: string, options?: { readonly queryType?: unknown }): Promise<ResolvedHost> { return await resolveHost(deps.dns?.(), host, options) }
    getStoragePath (): string | null { return this[STATE].path() }
    get storagePath (): string | null { return this[STATE].path() }

    async clearStorageData (options?: { readonly origin?: unknown, readonly storages?: unknown }): Promise<void> {
      const { origin, storages } = options ?? {}
      let host: string | undefined
      let here = true
      if (typeof origin === 'string' && origin !== '') {
        try { host = new URL(origin).hostname } catch { return }
        here = deps.ownOrigin === undefined || new URL(origin).origin === deps.ownOrigin()
      }
      const cookies = !Array.isArray(storages) || storages.some((storage) => String(storage).toLowerCase() === 'cookies')
      const kinds = Array.isArray(storages) ? kindsOf(storages, STORAGES) : STORAGE_KINDS
      if ((host === undefined || !here) && (cookies || kinds.length > 0) && hasShown(this)) warn(SHOWN_KEPT)
      if (cookies) await cookieAccess(this.cookies)?.clear(host)
      if (here) await deps.pages?.()?.clear(this, kinds, cookies)
    }

    async closeAllConnections (): Promise<void> {
      // The requests in flight are failed first, so each fails as aborted and not as its proxy's socket closing.
      const closing = this[CONNECTIONS].closeAll()
      this[PROXY].route()?.closeConnections()
      await closing
    }

    /**
     * Synchronous in what it refuses, as Electron's is. The cookies of an origin are those of its host and of the
     * domains over it: Electron takes the whole registrable domain, which needs the public suffix list this package
     * does not have. The browser storage a page holds is the app's own origin's, so another origin names none of it.
     */
    clearData (options?: ClearDataOptions): Promise<void> {
      const { dataTypes, origins, excludeOrigins } = options ?? {}
      if (origins !== undefined && excludeOrigins !== undefined) throw new Error("Cannot provide both 'origins' and 'excludeOrigins'")
      const only = origins === undefined ? undefined : hostsOf(origins)
      const except = excludeOrigins === undefined ? undefined : hostsOf(excludeOrigins)
      const own = deps.ownOrigin?.()
      const names = (list: unknown): boolean => (list as unknown[]).some((entry) => new URL(String(entry)).origin === own)
      const here = own === undefined || (origins === undefined ? excludeOrigins === undefined || !names(excludeOrigins) : names(origins))
      const cookies = dataTypes === undefined || (Array.isArray(dataTypes) && dataTypes.some((type) => String(type) === 'cookies'))
      const kinds = Array.isArray(dataTypes) ? kindsOf(dataTypes, DATA_TYPES) : STORAGE_KINDS
      if ((origins === undefined || !(origins as unknown[]).every((entry) => names([entry]))) && (cookies || kinds.length > 0) && hasShown(this)) warn(SHOWN_KEPT)
      const access = cookies ? cookieAccess(this.cookies) : undefined
      const gone = access === undefined
        ? undefined
        : only === undefined && except === undefined
          ? access.clear()
          : access.clearWhere((covers) => only !== undefined ? only.some(covers) : !(except ?? []).some(covers))
      return Promise.all([gone, here ? deps.pages?.()?.clear(this, kinds, cookies) : undefined]).then(() => {})
    }

    // What the shim keeps of an answer or a name is nothing, and the browser's caches are not a page's to drop.
    async clearCache (): Promise<void> {}
    async clearAuthCache (): Promise<void> { this[PROXY].route()?.forgetPasswords() }
    async clearHostResolverCache (): Promise<void> {}
    async clearCodeCaches (): Promise<void> {}

    downloadURL (url: string, options?: { readonly headers?: Record<string, string> }): void {
      deps.pages?.()?.download(this, String(url), undefined, options)
    }

    createInterruptedDownload (options: InterruptedOptions): void {
      const from = readInterrupted(options, Date.now())
      deps.pages?.()?.interrupted(this, from)
    }

    setDownloadPath (path: string): void { this[STATE].downloadPath = String(path) }
    getDownloadPath (): string | undefined { return this[STATE].downloadPath }

    async setProxy (config?: ProxyConfig): Promise<void> {
      await this[PROXY].set(config)
      sweepShown(this)
    }
    async forceReloadProxyConfig (): Promise<void> {
      await this[PROXY].reload()
      // A detection that now finds a proxy covers pages shown while there was none.
      sweepShown(this)
    }
    async resolveProxy (url: string): Promise<string> { return await this[PROXY].resolve(url) }

    // The arguments are passed on as given: Electron's error for none differs from its error for `undefined`.
    registerPreloadScript (...given: [PreloadRegistration]): string { return this[STATE].preloads.register(...given) }
    unregisterPreloadScript (...given: [string]): void { this[STATE].preloads.unregister(...given) }
    getPreloadScripts (): PreloadScript[] { return this[STATE].preloads.list() }
    setPreloads (preloads: readonly string[]): void { this[STATE].preloads.set(preloads) }
    getPreloads (): string[] { return this[STATE].preloads.paths() }

    // The browser checks spelling itself and takes no word from a page, so what is added is kept for the app to read (`spell-words.ts`).
    addWordToSpellCheckerDictionary (word: string): boolean { return this[STATE].words.add(word) }
    removeWordFromSpellCheckerDictionary (word: string): boolean { return this[STATE].words.remove(word) }
    async listWordsInSpellCheckerDictionary (): Promise<string[]> { return await this[STATE].words.list() }
    isSpellCheckerEnabled (): boolean { return this[STATE].spellCheck }
    setSpellCheckerEnabled (enabled: boolean): void { this[STATE].spellCheck = enabled === true }
    get spellCheckerEnabled (): boolean { return this[STATE].spellCheck }
    set spellCheckerEnabled (enabled: boolean) { this.setSpellCheckerEnabled(enabled) }
    get availableSpellCheckerLanguages (): string[] { return [] }

    setSpellCheckerDictionaryDownloadURL (url: string): void {
      if (!URL.canParse(url)) throw new Error('The URL you provided to setSpellCheckerDictionaryDownloadURL is not a valid URL')
    }

    setCodeCachePath (path: string): void {
      if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Absolute path must be provided to store code cache.')
    }

    get serviceWorkers (): unknown {
      return this[STATE].serviceWorkers ??= refusing(workers.create(), 'session.serviceWorkers')
    }

    setPermissionRequestHandler (handler: PermissionHandlers['request'] | null): void {
      this[STATE].handlers = { ...this[STATE].handlers, request: handler ?? undefined }
      deps.pages?.()?.armPermissions()
    }

    setPermissionCheckHandler (handler: PermissionHandlers['check'] | null): void {
      this[STATE].handlers = { ...this[STATE].handlers, check: handler ?? undefined }
      deps.pages?.()?.armPermissions()
    }
  }

  const defaultSession = refusing(new Session('', undefined), 'session', 'session.instance')
  const made = (session: ElectronSession): ElectronSession => { deps.created?.(session); return session }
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
      const folder = partitionFolder(name)
      found = refusing(new Session(persistent ? `Partitions/${folder}` : undefined, folder), 'session', 'session.instance')
      partitions.set(key, found)
      made(found)
    }
    return found
  }

  const fromPath = (path: string, _options?: unknown): ElectronSession => {
    if (typeof path !== 'string' || path === '') throw new Error('An empty path was specified')
    if (!path.startsWith('/')) throw new Error('An absolute path was not provided')
    const folder = normalizedPath(path)
    const key = `path:${folder}`
    let found = partitions.get(key)
    if (found === undefined) {
      // A name no partition's folder has: that one escapes `%` in every name.
      found = refusing(new Session(folder, `%path${partitionFolder(folder)}`), 'session')
      partitions.set(key, found)
      made(found)
    }
    return found
  }

  return refusing({ defaultSession, fromPartition, fromPath }, 'session')
}
