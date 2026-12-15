// `session`: a tab has one session, the browser's for this site.
//
// `defaultSession` is that session, and `fromPartition` and `fromPath` answer it whatever they are given: there is no
// partition of the app's. The session keeps a user agent and answers it, though requests leave with the browser's
// own; its `fetch` is `net.fetch`; its `protocol` is the `protocol` module. It is an emitter whose events never fire.
// Its `cookies` is a store of the session's own (`session-cookies.ts`), which nothing else on the computer shares:
// never the person's browser cookies. `webRequest` is an object for the rows to hang its members on. What does
// nothing, rejects or throws (`setProxy`, the handlers, `webRequest.onBeforeRequest`) is a row of `support-rows.ts`,
// not a member here. Any other member throws by name when called.

import { EventEmitter } from './emitter.js'
import { createSessionCookies, type CookieStorage, type SessionCookies } from './session-cookies.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface SessionDeps {
  /** The page's user agent, read at each call. */
  readonly userAgent: () => string
  /** What `fetch` is: the page's own. */
  readonly fetch: (...args: any[]) => Promise<unknown>
  /** The `protocol` module of the realm, read at each access. */
  readonly protocol: () => unknown
  /** Where the cookies with an expiry are kept between visits. Without it nothing outlives the page. */
  readonly storage?: CookieStorage | undefined
  /** Where an error goes that no caller is left to catch (a throwing `changed` listener). */
  readonly report?: ((error: unknown) => void) | undefined
}

export interface ElectronSession extends EventEmitter {
  /** The session's own cookie store, and its `changed` event. */
  readonly cookies: SessionCookies
  readonly webRequest: object
  readonly protocol: unknown
  /** What `setUserAgent` was given, else the page's own. */
  getUserAgent: () => string
  /** Kept, and answered by `getUserAgent`. The header the browser sends is the browser's. */
  setUserAgent: (userAgent: string, acceptLanguages?: string) => void
  fetch: (...args: any[]) => Promise<unknown>
}

export interface ElectronSessionModule {
  readonly defaultSession: ElectronSession
  fromPartition: (partition: string, options?: unknown) => ElectronSession
  fromPath: (path: string, options?: unknown) => ElectronSession
}

const refusing = <T extends object>(known: T, name: string): T => refusingProxy(known, (member) => notConsidered(`${name}.${member}`))

export function createSession (deps: SessionDeps): ElectronSessionModule {
  let userAgent: string | undefined

  class Session extends EventEmitter implements ElectronSession {
    readonly cookies = refusing(createSessionCookies({ storage: deps.storage, report: deps.report }), 'session.cookies')
    readonly webRequest = refusing({}, 'session.webRequest')
    get protocol (): unknown { return deps.protocol() }
    getUserAgent (): string { return userAgent ?? deps.userAgent() }
    setUserAgent (value: string, _acceptLanguages?: string): void { userAgent = String(value) }
    fetch (...args: unknown[]): Promise<unknown> { return deps.fetch(...args) }
  }

  const defaultSession = refusing(new Session(), 'session')
  return refusing({ defaultSession, fromPartition: () => defaultSession, fromPath: () => defaultSession }, 'session')
}
