// `net`: main's network, as in Electron. `net.fetch` sends a request to an http or https address of another origin
// than the site's through the shim's own client (`main-fetch.ts`), in the default session: no cross-site rule stands
// between main and the answer, the session's cookies go with it and its hooks see it, and the host needs the site's
// network permission. A request to the site's own origin is the page's own `fetch`, under the browser's rules. A
// `file:` address of the app's own files is asked of the site, which serves them. Each session's `fetch` is the same
// with that session's cookies, hooks and user agent (`createSessionFetch`). `isOnline()` and `online` read the
// browser's own answer. Any other member throws by name when called.

import { refuse } from './errors.js'
import type { Connections } from './connections.js'
import type { ProxyRoute } from './proxy-route.js'
import { rewriteAppFileUrl } from './file-urls.js'
import { fileResponse, markServed, pathOfFileUrl, type FileReader } from './file-response.js'
import { createRequest, type RequestDeps, type RequestOptions } from './net-request.js'
import type { SchemeTable } from './protocol.js'
import { resolveHost, type Lookup, type ResolvedHost } from './resolve-host.js'
import { createMainFetch, type NodeLayer } from './main-fetch.js'
import { DISCONNECTED, emulated, type Conditions } from './net-emulation.js'
import { cookieAccess } from './session-cookies.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import type { RequestHooks } from './web-request.js'

export interface ElectronNet {
  fetch: (input: unknown, ...rest: any[]) => Promise<unknown>
  request: (options: RequestOptions | string, callback?: (response: unknown) => void) => unknown
  resolveHost: (host: string, options?: { readonly queryType?: unknown }) => Promise<ResolvedHost>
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
  /** The session's emulated network conditions, read at each request. */
  readonly emulation?: () => Conditions | undefined
  /** The session itself, which a request an app's handler passes on to the web leaves with. */
  readonly session?: () => unknown
  /** The session's `cookies`, read at each request. */
  readonly cookies: () => unknown
  readonly node: () => NodeLayer | undefined
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, which a request the shim sends is shown to. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  /** The connections the session holds open, which `closeAllConnections` closes. */
  readonly connections?: (() => Connections | undefined) | undefined
  readonly warn: (message: string) => void
  /** The session's proxy, which the shim's requests go through. */
  readonly proxy?: (() => ProxyRoute | undefined) | undefined
  /** The schemes the app serves, asked before a request leaves. */
  readonly schemes?: (() => SchemeTable | undefined) | undefined
  /** The realm's `fs.promises`, which reads a `file:` address the site does not serve. */
  readonly fs?: (() => FileReader | undefined) | undefined
  /** The realm's `dns`, for `resolveHost`. */
  readonly dns?: (() => Lookup | undefined) | undefined
}

/**
 * Main's `fetch` in a session: `net.fetch` is the default session's, and each session's `fetch` its own. `api` names it
 * in the error of a realm with no `fetch`. Without `main` every request is the page's own.
 */
export function createSessionFetch (realm: NetRealm, api: string, main?: MainNetwork): (input: unknown, ...rest: any[]) => Promise<unknown> {
  /** The page's own `fetch`, a `file:` address of the app's own files asked of the site, which serves them. */
  const page = async (input: unknown, ...rest: any[]): Promise<unknown> => {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined
    const own = address === undefined ? undefined : rewriteAppFileUrl(address)
    if (own === undefined || own === address) return await realm.fetch!(input, ...rest)
    const answer = await realm.fetch!(own, ...rest)
    markServed(answer, pathOfFileUrl(new URL(address!)))
    return answer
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
      proxy: main.proxy,
      schemes: main.schemes,
      warn: main.warn
    })
  const answer = async (input: unknown, ...rest: any[]): Promise<unknown> => {
    if (typeof realm.fetch !== 'function') throw refuse(api, 'invalid-usage', 'this realm has no fetch to ask with.')
    const url = addressOf(input)
    const table = main?.schemes?.()
    const init = rest[0] as (RequestInit & { bypassCustomProtocolHandlers?: boolean }) | undefined
    if (url !== undefined && init?.bypassCustomProtocolHandlers !== true && table?.handles(url) === true) {
      return await table.serve(new Request(typeof input === 'object' && input !== null && 'url' in input ? input as Request : url.href, init), undefined, undefined, { session: main?.session?.() })
    }
    // A file is read from the app's files. The site is asked for one of its own only where there is no `fs`, or for a
    // range: it answers with a redirect to a scheme its policy lets no `fetch` follow once the app holds `fs`.
    const ranged = new Headers(init?.headers).has('range')
    const path = url?.protocol === 'file:' ? pathOfFileUrl(url) : undefined
    if (url?.protocol === 'file:' && (rewriteAppFileUrl(url.href) === url.href || (main?.fs?.() !== undefined && !ranged))) {
      const method = init?.method ?? (input as { method?: string } | null)?.method ?? 'GET'
      if (method.toUpperCase() !== 'GET') throw new TypeError('net::ERR_UNKNOWN_URL_SCHEME')
      return await fileResponse({ page: async (path) => await realm.fetch!(path) as Response, fs: main?.fs ?? (() => undefined) }, path as string)
    }
    return await send(input, ...rest)
  }
  return async (input, ...rest) => await emulated(main?.emulation?.(), (rest[0] as RequestInit | undefined)?.body, async () => await answer(input, ...rest), () => new Error(DISCONNECTED))
}

const addressOf = (input: unknown): URL | undefined => {
  const text = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: unknown } | null)?.url
  if (typeof text !== 'string') return undefined
  try { return new URL(text) } catch { return undefined }
}

/** `net`, whose `fetch` is the default session's `main`. */
export function createNet (realm: NetRealm, main?: MainNetwork, requests?: RequestDeps): ElectronNet {
  /** Online unless the browser says otherwise: a realm with no answer is taken to be online, as Electron's default is. */
  const online = (): boolean => realm.navigator?.onLine !== false
  const send = createSessionFetch(realm, 'net.fetch', main)
  const known: ElectronNet = {
    fetch: send,
    request: (options, callback) => {
      if (requests === undefined) throw notConsidered('net.request')
      return createRequest(requests, options, callback)
    },
    resolveHost: async (host, options) => await resolveHost(main?.dns?.(), host, options),
    isOnline: online,
    get online () { return online() }
  }
  return refusingProxy(known, (member) => notConsidered(`net.${member}`), REFUSED_MEMBERS.net ?? [])
}
