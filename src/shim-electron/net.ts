// `net`: requests are the page's own, and the cookies of the session are the one thing that changes that. `net.fetch`
// is the page's `fetch`, so the browser's rules apply to it (CORS, its own cookies and cache) and no proxy of the app's
// does. Where a cookie of the session applies to the address, `cookie-fetch.ts` makes the request instead, with the
// cookie, which a page's `fetch` cannot send. A `file:` address of the app's own files is asked of the site, which
// serves them. `net.fetch` is the default session's, and each session's `fetch` is the same with that session's
// cookies, hooks and user agent (`createMainFetch`). `isOnline()` and `online` read the browser's own answer. Any other
// member throws by name when called.

import { createCookieFetch, type NodeLayer } from './cookie-fetch.js'
import { refuse } from './errors.js'
import { rewriteAppFileUrl } from './file-urls.js'
import { cookieAccess } from './session-cookies.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import type { RequestHooks } from './web-request.js'

export interface ElectronNet {
  fetch: (input: unknown, ...rest: any[]) => Promise<unknown>
  isOnline: () => boolean
  readonly online: boolean
}

/** The realm, as much of it as is read. */
export interface NetRealm {
  readonly fetch?: (...args: any[]) => Promise<unknown>
  readonly navigator?: { readonly onLine?: boolean }
}

/** What a request of main is sent with: a session's cookies, hooks and user agent, and the realm's Node layer to send them with. */
export interface MainNetwork {
  /** The session's `cookies`, read at each request. */
  readonly cookies: () => unknown
  readonly node: () => NodeLayer | undefined
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, which a request the shim sends is shown to. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  readonly warn: (message: string) => void
}

/**
 * Main's `fetch` in a session: `net.fetch` is the default session's, and each session's `fetch` its own. `api` names it
 * in the error of a realm with no `fetch`.
 */
export function createMainFetch (realm: NetRealm, api: string, main?: MainNetwork): (input: unknown, ...rest: any[]) => Promise<unknown> {
  const page = async (input: unknown, ...rest: any[]): Promise<unknown> => {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined
    const own = address === undefined ? undefined : rewriteAppFileUrl(address)
    return await realm.fetch!(own === undefined || own === address ? input : own, ...rest)
  }
  const send: (input: unknown, ...rest: any[]) => Promise<unknown> = main === undefined
    ? page
    : createCookieFetch({
      access: () => cookieAccess(main.cookies()),
      node: main.node,
      page: async (input, init) => init === undefined ? await page(input) : await page(input, init),
      userAgent: main.userAgent,
      hooks: main.hooks,
      warn: main.warn
    })
  return async (input, ...rest) => {
    if (typeof realm.fetch !== 'function') throw refuse(api, 'invalid-usage', 'this realm has no fetch to ask with.')
    return await send(input, ...rest)
  }
}

/** `net`, whose `fetch` is the default session's `main`. */
export function createNet (realm: NetRealm, main?: MainNetwork): ElectronNet {
  /** Online unless the browser says otherwise: a realm with no answer is taken to be online, as Electron's default is. */
  const online = (): boolean => realm.navigator?.onLine !== false
  const send = createMainFetch(realm, 'net.fetch', main)
  const known: ElectronNet = {
    fetch: send,
    isOnline: online,
    get online () { return online() }
  }
  return refusingProxy(known, (member) => notConsidered(`net.${member}`))
}
