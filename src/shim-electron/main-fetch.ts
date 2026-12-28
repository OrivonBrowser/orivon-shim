// `net.fetch` and `session.fetch`: main's network, as in Electron.
//
// In Electron a request of main goes out through the session's network stack: no cross-site rule stands between main
// and the answer, the session's cookies go with it and its `Set-Cookie` is kept, and the session's `webRequest` hooks
// see it. A page's `fetch` applies the browser's cross-site rule and sends the person's own browser cookies, so a
// request to an http or https address of another origin than the site's is made here by the shim's own client
// (`client-fetch.ts`), always: it needs the site's network permission for the host, carries the session's cookies
// that apply and none of the person's, and is shown to the session's hooks as a request of the browser process
// (`resourceType` `other`, no `webContents`). With `credentials: 'omit'` it carries no cookie and keeps none. A request
// to the site's own origin, a `file:` or `data:` address, or one of a page with no Node layer to send with (said
// once), is the page's own `fetch`, untouched.

import { clientFetch, type NodeLayer } from './client-fetch.js'
import type { Connections } from './connections.js'
import type { ProxyRoute } from './proxy-route.js'
import { netObserver } from './net-observer.js'
import type { CookieAccess } from './session-cookies.js'
import { isPageHeaders, type SchemeTable } from './protocol.js'
import type { RequestHooks } from './web-request.js'

export type { NodeLayer } from './client-fetch.js'

export interface MainFetchDeps {
  /** The session's cookies, read at each request: `undefined` where the realm has none. */
  readonly access: () => CookieAccess | undefined
  /** The realm's `http`, `https` and `zlib`, or `undefined` in a page with no Node layer. */
  readonly node: () => NodeLayer | undefined
  /** The page's own `fetch`. */
  readonly page: (input: any, init?: any) => Promise<any>
  /** The origin of the site's page, whose requests stay the page's; `undefined` where the realm has no address. */
  readonly origin: () => string | undefined
  /** The user agent the request carries, read at each request: the browser's own, or the one the app set. */
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, read at each request. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  /** The connections the session holds open, read at each request. */
  readonly connections?: (() => Connections | undefined) | undefined
  readonly warn: (message: string) => void
  /** The session's proxy, read at each request. */
  readonly proxy?: (() => ProxyRoute | undefined) | undefined
  /** The schemes a `webRequest` redirect may lead to. */
  readonly schemes?: (() => SchemeTable | undefined) | undefined
}

/** The page's own `fetch`, told to `netLog` where one is logging: it was taken before `netLog` wraps the page's. */
async function observed (page: MainFetchDeps['page'], input: any, init?: any): Promise<any> {
  const seen = netObserver(globalThis)?.request()
  if (seen === undefined) return await page(input, init)
  seen.sent(String(init?.method ?? input?.method ?? 'GET').toUpperCase(), String(input?.url ?? input), [...new Headers(init?.headers ?? input?.headers)])
  try {
    const response = await page(input, init)
    seen.answered(response.status, response.statusText, '1.1', [...response.headers] as Array<[string, string]>)
    seen.done()
    return response
  } catch (error) {
    seen.done(error)
    throw error
  }
}

const parse = (text: string): URL | undefined => { try { return new URL(text) } catch { return undefined } }

export function createMainFetch (deps: MainFetchDeps): (input: any, init?: any) => Promise<Response> {
  let said = false
  return async function mainFetch (input, init) {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : typeof input?.url === 'string' ? input.url : undefined
    const url = address === undefined ? undefined : parse(address)
    if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) return await deps.page(input, init)
    if (url.origin === deps.origin()) return await observed(deps.page, input, init)
    const node = deps.node()
    if (node === undefined) {
      if (!said) {
        said = true
        deps.warn('net.fetch: this page has no Node layer to send a request to another origin with, so the request leaves as the page\'s own fetch, ' +
          'under the browser\'s cross-site rule, and carries no cookie of the session.')
      }
      return await observed(deps.page, input, init)
    }
    const request = new Request(typeof input === 'object' && input !== null && 'url' in input ? input : url.href, init)
    // A header a page would drop (`Cookie`, `Origin`, `Referer`) is read from the app's own headers, which a `Headers` of no guard keeps whole.
    const given = init?.headers ?? (typeof input === 'object' && input !== null && 'headers' in input ? input.headers : undefined)
    const own = new Headers(given)
    const access = request.credentials === 'omit' ? undefined : deps.access()
    // As in Electron, a request with an `Origin` is one of that origin's, whose rule for cookies holds at each address
    // (`client-fetch.ts`): a page's that a handler passes on, its headers copied or not, or one the app wrote so itself.
    const origin = own.get('origin')
    const from = origin === null ? undefined : { origin: isPageHeaders(given) ? origin : parse(origin)?.origin ?? 'null', include: request.credentials === 'include', sameSite: false, written: !isPageHeaders(given) }
    const hooks = deps.hooks?.()
    const asker = { resourceType: 'other' } as const
    const connections = deps.connections?.()
    return await clientFetch({ node, access, userAgent: deps.userAgent(), classes: globalThis, own, from, page: false, schemes: deps.schemes?.(), hooks: hooks === undefined ? undefined : { hooks, asker }, connections, proxy: deps.proxy?.() }, url, request)
  }
}
