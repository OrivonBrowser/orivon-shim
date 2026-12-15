// `net`: requests are the page's own, and the cookies of the session are the one thing that changes that. `net.fetch`
// is the page's `fetch`, so the browser's rules apply to it (CORS, its own cookies and cache) and no proxy of the app's
// does. Where a cookie of the session applies to the address, `cookie-fetch.ts` makes the request instead, with the
// cookie, which a page's `fetch` cannot send. A `file:` address of the app's own files is asked of the site, which
// serves them. `isOnline()` and `online` read the browser's own answer. Any other member throws by name when called.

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

/** What lets `net.fetch` carry the session's cookies: the session's `cookies`, and the realm's Node layer to send them with. */
export interface NetCookies {
  /** The default session's `cookies`, read at each request. */
  readonly cookies: () => unknown
  readonly node: () => NodeLayer | undefined
  readonly userAgent: () => string
  /** The default session's `webRequest` hooks, which a request the shim sends is shown to. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  readonly warn: (message: string) => void
}

export function createNet (realm: NetRealm, withCookies?: NetCookies): ElectronNet {
  /** Online unless the browser says otherwise: a realm with no answer is taken to be online, as Electron's default is. */
  const online = (): boolean => realm.navigator?.onLine !== false
  const page = async (input: unknown, ...rest: any[]): Promise<unknown> => {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined
    const own = address === undefined ? undefined : rewriteAppFileUrl(address)
    return await realm.fetch!(own === undefined || own === address ? input : own, ...rest)
  }
  const send: (input: unknown, ...rest: any[]) => Promise<unknown> = withCookies === undefined
    ? page
    : createCookieFetch({
      access: () => cookieAccess(withCookies.cookies()),
      node: withCookies.node,
      page: async (input, init) => init === undefined ? await page(input) : await page(input, init),
      userAgent: withCookies.userAgent,
      hooks: withCookies.hooks,
      warn: withCookies.warn
    })
  const known: ElectronNet = {
    fetch: async (input, ...rest) => {
      if (typeof realm.fetch !== 'function') throw refuse('net.fetch', 'invalid-usage', 'this realm has no fetch to ask with.')
      return await send(input, ...rest)
    },
    isOnline: online,
    get online () { return online() }
  }
  return refusingProxy(known, (member) => notConsidered(`net.${member}`))
}
