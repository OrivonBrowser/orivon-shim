// `net`: main's network, as in Electron. `net.fetch` sends a request to an http or https address of another origin
// than the site's through the shim's own client (`main-fetch.ts`), in the default session: no cross-site rule stands
// between main and the answer, the session's cookies go with it and its hooks see it, and the host needs the site's
// network permission. A request to the site's own origin is the page's own `fetch`, under the browser's rules. A
// `file:` address of the app's own files is asked of the site, which serves them. Each session's `fetch` is the same
// with that session's cookies, hooks and user agent (`createSessionFetch`). `isOnline()` and `online` read the
// browser's own answer. Any other member throws by name when called.

import { refuse } from './errors.js'
import type { Connections } from './connections.js'
import { rewriteAppFileUrl } from './file-urls.js'
import { createMainFetch, type NodeLayer } from './main-fetch.js'
import { cookieAccess } from './session-cookies.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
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
  /** The site's address, whose origin's requests stay the page's own. */
  readonly location?: { readonly origin?: string }
}

/** What a request of main is sent with: a session's cookies, hooks and user agent, and the realm's Node layer to send them with. */
export interface MainNetwork {
  /** The session's `cookies`, read at each request. */
  readonly cookies: () => unknown
  readonly node: () => NodeLayer | undefined
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, which a request the shim sends is shown to. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  /** The connections the session holds open, which `closeAllConnections` closes. */
  readonly connections?: (() => Connections | undefined) | undefined
  readonly warn: (message: string) => void
}

/**
 * Main's `fetch` in a session: `net.fetch` is the default session's, and each session's `fetch` its own. `api` names it
 * in the error of a realm with no `fetch`. Without `main` every request is the page's own.
 */
export function createSessionFetch (realm: NetRealm, api: string, main?: MainNetwork): (input: unknown, ...rest: any[]) => Promise<unknown> {
  const page = async (input: unknown, ...rest: any[]): Promise<unknown> => {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined
    const own = address === undefined ? undefined : rewriteAppFileUrl(address)
    return await realm.fetch!(own === undefined || own === address ? input : own, ...rest)
  }
  const send: (input: unknown, ...rest: any[]) => Promise<unknown> = main === undefined
    ? page
    : createMainFetch({
      access: () => cookieAccess(main.cookies()),
      node: main.node,
      page: async (input, init) => init === undefined ? await page(input) : await page(input, init),
      origin: () => realm.location?.origin,
      userAgent: main.userAgent,
      hooks: main.hooks,
      connections: main.connections,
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
  const send = createSessionFetch(realm, 'net.fetch', main)
  const known: ElectronNet = {
    fetch: send,
    isOnline: online,
    get online () { return online() }
  }
  return refusingProxy(known, (member) => notConsidered(`net.${member}`), REFUSED_MEMBERS.net ?? [])
}
