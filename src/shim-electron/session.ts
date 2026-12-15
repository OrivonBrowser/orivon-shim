// `session`: a tab has one session, the browser's for this site.
//
// `defaultSession` is that session, and `fromPartition` and `fromPath` answer it whatever they are given: there is no
// partition of the app's. The session keeps the user agent `setUserAgent` is given and answers it; the requests the
// shim sends for the app carry it (`appUserAgent`), and every other leaves with the browser's own. Its `fetch` is
// `net.fetch`; its `protocol` is the `protocol` module. It is an emitter whose events never fire. Its `cookies` is a
// store of the session's own (`session-cookies.ts`), which nothing else on the computer shares: never the person's
// browser cookies. `clearStorageData` empties that store; every other storage it names is the browser's storage of
// the site, which it leaves as it is. Its `webRequest` holds the app's hooks, which the shim's own requests call
// (`web-request.ts`). What does nothing, rejects or throws (`setProxy`, the handlers) is a row of `support-rows.ts`,
// not a member here. Any other member throws by name when called.

import { EventEmitter } from './emitter.js'
import { cookieAccess, createSessionCookies, type CookieStorage, type SessionCookies } from './session-cookies.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { createWebRequest, type ElectronWebRequest } from './web-request.js'

export interface SessionDeps {
  /** The page's user agent, read at each call. */
  readonly userAgent: () => string
  /** What `fetch` is: the page's own. */
  readonly fetch: (...args: any[]) => Promise<unknown>
  /** The `protocol` module of the realm, read at each access. */
  readonly protocol: () => unknown
  /** Where the cookies with an expiry are kept between visits. Without it nothing outlives the page. */
  readonly storage?: CookieStorage | undefined
  /** Where an error goes that no caller is left to catch (a throwing `changed` or `webRequest` listener). */
  readonly report?: ((error: unknown) => void) | undefined
  /** Where `webRequest` says a filter is written in a deprecated way. */
  readonly warn?: ((message: string) => void) | undefined
  /** The bytes of a request body as a `webRequest` listener reads them: a `Buffer` of the realm's Node layer, where it has one. */
  readonly bytes?: ((data: Uint8Array) => unknown) | undefined
}

export interface ElectronSession extends EventEmitter {
  /** The session's own cookie store, and its `changed` event. */
  readonly cookies: SessionCookies
  /** The app's hooks on the requests the shim sends for it. */
  readonly webRequest: ElectronWebRequest
  readonly protocol: unknown
  /** What `setUserAgent` was given, else the page's own. */
  getUserAgent: () => string
  /** Kept, and answered by `getUserAgent`. The header the browser sends is the browser's. */
  setUserAgent: (userAgent: string, acceptLanguages?: string) => void
  fetch: (...args: any[]) => Promise<unknown>
  /**
   * Empties the session's cookie store where `storages` lists `cookies` or is left out; given an `origin`, takes out
   * only the cookies of its host, a domain cookie over that host included. Every other storage is left as it is.
   */
  clearStorageData: (options?: { readonly origin?: unknown, readonly storages?: unknown }) => Promise<void>
}

export interface ElectronSessionModule {
  readonly defaultSession: ElectronSession
  fromPartition: (partition: string, options?: unknown) => ElectronSession
  fromPath: (path: string, options?: unknown) => ElectronSession
}

const refusing = <T extends object>(known: T, name: string): T => refusingProxy(known, (member) => notConsidered(`${name}.${member}`))

const SET_AGENT = Symbol.for('orivon.electron.sessionUserAgent')

/** What `setUserAgent` of `session` was given, or `undefined` before it was given anything: the user agent a request the shim sends carries. */
export function appUserAgent (session: unknown): string | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  return (session as { [SET_AGENT]?: () => string | undefined })[SET_AGENT]?.()
}

export function createSession (deps: SessionDeps): ElectronSessionModule {
  let userAgent: string | undefined
  const report = deps.report ?? ((error: unknown) => { queueMicrotask(() => { throw error }) })

  class Session extends EventEmitter implements ElectronSession {
    readonly cookies = refusing(createSessionCookies({ storage: deps.storage, report: deps.report }), 'session.cookies')
    readonly webRequest = refusing(createWebRequest({ report, warn: deps.warn ?? ((message) => { console.warn(message) }), bytes: deps.bytes }), 'session.webRequest')
    get protocol (): unknown { return deps.protocol() }
    getUserAgent (): string { return userAgent ?? deps.userAgent() }
    setUserAgent (value: string, _acceptLanguages?: string): void { userAgent = String(value) }
    // Under a symbol: no listing of the session shows it, and the shim's client reads it through the Proxy around the session.
    readonly [SET_AGENT] = (): string | undefined => userAgent
    fetch (...args: unknown[]): Promise<unknown> { return deps.fetch(...args) }
    async clearStorageData (options?: { readonly origin?: unknown, readonly storages?: unknown }): Promise<void> {
      const { origin, storages } = options ?? {}
      if (Array.isArray(storages) && !storages.some((storage) => String(storage).toLowerCase() === 'cookies')) return
      let host: string | undefined
      if (typeof origin === 'string' && origin !== '') {
        try { host = new URL(origin).hostname } catch { return }
      }
      await cookieAccess(this.cookies)?.clear(host)
    }
  }

  const defaultSession = refusing(new Session(), 'session')
  return refusing({ defaultSession, fromPartition: () => defaultSession, fromPath: () => defaultSession }, 'session')
}
