// `net.fetch` and `session.fetch` with the cookies of the session.
//
// A page's own `fetch` cannot send a `Cookie` header, so a cookie the app set with `session.cookies.set` can reach a
// server in no way but this: when a cookie of the session applies to the address (or the app wrote a `Cookie` header
// itself, which a page would drop), the request is made by the shim's own client (`client-fetch.ts`) and not by the
// page. It then needs the network permission of that host, and no CORS check stands between the app and the answer,
// as in Electron's main process. Any other request is the page's own `fetch`, untouched, so what an app did before it
// set a cookie does not change. A request made this way is shown to the app's `session.webRequest` hooks, as one of
// the browser process (`resourceType` `other`, no `webContents`).

import { clientFetch, type NodeLayer } from './client-fetch.js'
import type { CookieAccess } from './session-cookies.js'
import type { RequestHooks } from './web-request.js'

export type { NodeLayer } from './client-fetch.js'

export interface CookieFetchDeps {
  /** The session's cookies, read at each request: `undefined` where the realm has none. */
  readonly access: () => CookieAccess | undefined
  /** The realm's `http`, `https` and `zlib`, or `undefined` in a page with no Node layer. */
  readonly node: () => NodeLayer | undefined
  /** The page's own `fetch`. */
  readonly page: (input: any, init?: any) => Promise<any>
  /** The user agent the request carries, read at each request: the browser's own, or the one the app set. */
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, read at each request. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  readonly warn: (message: string) => void
}

const parse = (text: string): URL | undefined => { try { return new URL(text) } catch { return undefined } }

export function createCookieFetch (deps: CookieFetchDeps): (input: any, init?: any) => Promise<Response> {
  let said = false
  return async function fetchWithCookies (input, init) {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : typeof input?.url === 'string' ? input.url : undefined
    const url = address === undefined ? undefined : parse(address)
    const credentials = init?.credentials ?? (typeof input === 'object' && input !== null && 'credentials' in input ? input.credentials : undefined)
    if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:') || credentials === 'omit') return await deps.page(input, init)
    const access = deps.access()
    if (access === undefined) return await deps.page(input, init)
    // A header a page would drop is read from the app's own headers, which a `Headers` of no guard keeps whole.
    const own = new Headers(init?.headers ?? (typeof input === 'object' && input !== null && 'headers' in input ? input.headers : undefined))
    if (!own.has('cookie') && await access.header(url.href) === '') return await deps.page(input, init)
    const node = deps.node()
    if (node === undefined) {
      if (!said) { said = true; deps.warn('net.fetch: a cookie of the session applies to this address, but this page has no Node layer to send it with, so the request leaves as the page\'s own fetch and carries none.') }
      return await deps.page(input, init)
    }
    const request = new Request(typeof input === 'object' && input !== null && 'url' in input ? input : url.href, init)
    const hooks = deps.hooks?.()
    const asker = { resourceType: 'other' } as const
    return await clientFetch({ node, access, userAgent: deps.userAgent(), classes: globalThis, own, page: false, hooks: hooks === undefined ? undefined : { hooks, asker } }, url, request)
  }
}
