// The page of a window an app opened with `webPreferences.webSecurity: false`.
//
// In Electron such a page has no same-origin policy: its `fetch` reads the answer of any site, with no CORS check,
// and each request carries the cookies of the app's session (what main set with `session.cookies.set`, and what
// earlier answers set). In a tab the page's `fetch` is the browser's, which applies CORS and sends only the person's
// own browser cookies, never the app's. So the window model hands the page of such a window to `openToOtherOrigins`
// before any script of it runs, and the page's `fetch` then gives a request to another origin, at an http or https
// address, to the shim's client (`client-fetch.ts`): it leaves over the site's network permission, with the session's
// cookies that apply and none of the person's, and the page reads the answer. A request to the page's own origin, or
// at any other address (`data:`, `blob:`), is the browser's `fetch`, called with what the page gave, and so is every
// request of a page with no Node layer to send with, which is said once. The page of a window that keeps web
// security keeps the browser's `fetch`, untouched.
//
// Its `XMLHttpRequest` is the browser's class with the same choice made at `open` (`other-origins-xhr.ts`): an
// asynchronous request to another origin is sent by the shim's client and read as the standard says, and any other is
// the browser's own. A synchronous one cannot wait on that client, and stays the browser's, under its CORS rules.
//
// What the answer has of the browser's: a `Response` of the page's realm, of `type` `basic` as an answer a page may
// read is, at the address it came from and `redirected` after a redirect, its body streamed. `redirect: 'manual'`
// answers an opaque redirect and `'error'` rejects. An abort rejects with the signal's reason, or errors the body once
// the answer has come. `credentials: 'omit'` sends no cookie and keeps none; with any other the session's are sent,
// and every `mode` reads the answer, as in a page without web security. What it has not: the body of the request is
// read whole before it is sent; the browser's own headers (`Origin`, `Referer`, `Accept-Language`, `Sec-Fetch-*`) are
// not added, and the ones a page may not write are not sent; `cache`, `integrity`, `keepalive` and `priority` are not
// applied, and no answer comes from the browser's cache.
//
// Each such request is shown to the app's `session.webRequest` hooks as a request of the page: `resourceType` `xhr`,
// the window's `webContents`, and the page's origin as `initiatorOrigin`.
//
// The page of a view that no boot holds (`about:blank`, a `data:` address) is given the same `fetch` and
// `XMLHttpRequest`, with `origin`: the origin the page has in Electron, where it is not the site's (`null`, or the origin
// of the `baseURLForDataURL` the view was loaded with). Its requests are then sent as a page of that origin sends them:
// one to that origin is the page's own, with the session's cookies; one to another origin carries `Origin` and the
// session's cookies only with `credentials: 'include'`, and where the page keeps web security (`cors`) its answer is
// read only if its `Access-Control-Allow-Origin`, as the session's hooks left it, allows that origin (and
// `Access-Control-Allow-Credentials` allows the cookies), else the request fails as the browser's does; a `no-cors`
// request answers an opaque response. Which cookies go is decided at each address: once a request without `include` has
// gone to another origin none goes on, and a page of another site is sent, and may set, `SameSite=None` cookies alone. One that is more than a form could send (`cors-preflight.ts`) asks the other origin
// first with `OPTIONS`, at the address it goes to and at each it is redirected to, and fails unless the answer allows it.
// The answer to that question is not kept: the next such request asks again.
// Once a request has gone to another origin, every redirect on the way must allow the page as the answer must; and once
// another origin sends it on to a further one (`taints`), it is sent and judged as from `null`, the page's own origin
// among them.

import { clientFetch, opaqueAnswer, type NodeLayer, type ResponseClasses } from './client-fetch.js'
import type { Connections } from './connections.js'
import { allowsOrigin, exposed, mayCross } from './cors-preflight.js'
import type { SchemeTable } from './protocol.js'
import { markOf, setMark } from './realm-mark.js'
import type { ProxyRoute } from './proxy-route.js'
import { otherOriginXhr, type XhrDeps } from './other-origins-xhr.js'
import type { RealmGlobal } from './seams.js'
import type { CookieAccess } from './session-cookies.js'
import type { RequestHooks } from './web-request.js'

export interface OtherOriginsDeps {
  /** The realm's `http`, `https` and `zlib`, read at each request: `undefined` in a page with no Node layer. */
  readonly node: () => NodeLayer | undefined
  /** The cookies of the session, read at each request. */
  readonly cookies: () => CookieAccess | undefined
  /** The user agent a request carries, read at each request: the browser's own, or the one the app set. */
  readonly userAgent: () => string
  /** The session's `webRequest` hooks, read at each request. */
  readonly hooks?: (() => RequestHooks | undefined) | undefined
  /** The connections the session holds open, read at each request. */
  readonly connections?: (() => Connections | undefined) | undefined
  /** The session's proxy, read at each request. */
  readonly proxy?: (() => ProxyRoute | undefined) | undefined
  /** The `webContents` of the window whose page this is. */
  readonly webContents?: { readonly id: number } | undefined
  /** The origin the page has in Electron, where it is not the site's: a view's page with no boot. */
  readonly origin?: string | undefined
  /** With `origin`: `true` where the page keeps web security, so an answer from another origin is read only as CORS allows it. */
  readonly cors?: boolean | undefined
  /** Where the page's own `connect-src` lets a request go (`isolated-page.ts`); everywhere where left out. */
  readonly allows?: ((url: URL, redirected: boolean) => boolean) | undefined
  /** Which requests of other origins the client takes; every one where left out. The rest stay the browser's. */
  readonly only?: ((url: URL) => boolean) | undefined
  /** The schemes a `webRequest` redirect may lead to. */
  readonly schemes?: (() => SchemeTable | undefined) | undefined
  readonly warn: (message: string) => void
}

type PageFetch = (input: unknown, ...rest: unknown[]) => Promise<Response>

/** A page's realm, as much of it as is read here. A realm a test builds may lack the classes: the runtime's own are used then. */
interface PageRealm extends RealmGlobal {
  fetch?: PageFetch
  readonly Request?: typeof Request
  readonly Response?: typeof Response
  readonly Headers?: typeof Headers
  readonly ReadableStream?: typeof ReadableStream
  XMLHttpRequest?: typeof XMLHttpRequest
  readonly Event?: typeof Event
  readonly ProgressEvent?: typeof ProgressEvent
  readonly DOMException?: typeof DOMException
  readonly AbortController?: typeof AbortController
  readonly Blob?: typeof Blob
  readonly DOMParser?: typeof DOMParser
  readonly XMLSerializer?: typeof XMLSerializer
}

/** On a realm that was opened: what it reads of its deps. A later call for the realm replaces them. */
const OPENED = Symbol('orivon.electron.otherOrigins')

/** Whether `realm` was opened. */
export const isOpened = (realm: object): boolean => markOf(realm, OPENED) !== undefined

/** Whether `input` is a `Request`, of any realm. */
const isRequest = (input: unknown): input is Request =>
  typeof input === 'object' && input !== null && typeof (input as { url?: unknown }).url === 'string' && typeof (input as { method?: unknown }).method === 'string'

/** The address `input` names, resolved as the page's `fetch` resolves it; `undefined` where it names none. */
function addressOf (realm: PageRealm, input: unknown): URL | undefined {
  try {
    const text = isRequest(input) ? input.url : input instanceof URL ? input.href : String(input)
    return new URL(text, realm.document?.baseURI ?? realm.location?.href)
  } catch {
    return undefined
  }
}

/** An answer's headers as Node gives them, a name and then its value. */
function headersOf (raw: readonly string[], Made: typeof Headers): Headers {
  const headers = new Made()
  for (let at = 0; at + 1 < raw.length; at += 2) {
    try { headers.append(raw[at] ?? '', raw[at + 1] ?? '') } catch { /* a header a page's Headers refuses says nothing */ }
  }
  return headers
}

/** Whether `url` is an http or https address of an origin other than the page's. */
function isOther (realm: PageRealm, url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== realm.location?.origin
}

/**
 * Gives `realm`, the page of a window without web security, or of a view with no boot, the `fetch` and the `XMLHttpRequest` the comment at the
 * top of this file says. Once per realm.
 */
export function openToOtherOrigins (realm: PageRealm, given: OtherOriginsDeps): void {
  const own = realm.fetch
  const before = markOf<{ deps: OtherOriginsDeps }>(realm, OPENED)
  if (before !== undefined) { before.deps = given; return }
  if (typeof own !== 'function') return
  const state = { deps: given }
  setMark(realm, OPENED, state)
  // Read through, so that the deps of a window opened later without web security replace those of the hooks.
  const deps = new Proxy({} as OtherOriginsDeps, { get: (_, key) => Reflect.get(state.deps, key) })
  const taken = (url: URL): boolean => isOther(realm, url) && state.deps.only?.(url) !== false
  const classes: ResponseClasses = { Response: realm.Response ?? Response, Headers: realm.Headers ?? Headers, ReadableStream: realm.ReadableStream ?? ReadableStream }
  const PageRequest = realm.Request ?? Request
  let said = false
  const browsers = (input: unknown, rest: readonly unknown[]): Promise<Response> => own.apply(realm, [input, ...rest])

  /** The Node layer to send another origin's request with, or `undefined`, said once, where the page has none. */
  const layer = (): NodeLayer | undefined => {
    const node = deps.node()
    if (node === undefined && !said) {
      said = true
      const page = deps.origin === undefined ? 'this window was opened with webSecurity false, but its page' : 'the page of this view'
      deps.warn(`fetch: ${page} has no Node layer to send a request to another origin with, ` +
        'so the request is the browser\'s own, under its CORS rules, and carries no cookie of the session.')
    }
    return node
  }
  const send = async (node: NodeLayer, request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const { origin } = deps
    /** Whether `to` is of the page's own origin. An origin of its own (`null`) is no address's, a custom scheme's among them. */
    const isOwn = (to: URL): boolean => origin === undefined || (origin !== 'null' && to.origin === origin)
    const same = isOwn(url)
    /** Whether an address of another origin was asked: from then on the answer is read only as CORS allows, wherever it came from. */
    let left = !same
    /** The origin the request is sent and judged as: `null` once another origin sent it on to a further one. */
    let named = origin
    const credentials = request.credentials === 'include' || (request.credentials !== 'omit' && same)
    const access = credentials ? deps.cookies() : undefined
    const hooks = deps.hooks?.()
    const asker = { resourceType: 'xhr', webContents: deps.webContents, initiatorOrigin: origin ?? realm.location?.origin } as const
    // A page the hooks reach (`only`) is the site's own, so no rule of another site applies to its cookies.
    const from = origin === undefined ? undefined : { origin, include: request.credentials === 'include', sameSite: deps.only === undefined }
    const connections = deps.connections?.()
    const common = { node, userAgent: deps.userAgent(), classes, page: true, hooks: hooks === undefined ? undefined : { hooks, asker }, connections, proxy: deps.proxy?.() }
    /** Whether the page may send this request, by now a `method`, to `to`. */
    const crosses = async (to: URL, method: string): Promise<boolean> => {
      left ||= !isOwn(to)
      if (named === undefined || deps.cors !== true || (!left && isOwn(to))) return true
      if (request.mode === 'same-origin') return false
      if (request.mode === 'no-cors') return true
      const headers = new Headers(request.headers)
      // What a redirect to another origin takes off the request (`client-fetch.ts`).
      if (to.origin !== url.origin) headers.delete('authorization')
      if (method !== request.method) headers.delete('content-type')
      return await mayCross({ method, headers, credentials: request.credentials === 'include' }, named, async (own) =>
        await clientFetch({ ...common, access: undefined, own }, to, new PageRequest(to.href, { method: 'OPTIONS', redirect: 'manual', credentials: 'omit', signal: request.signal })))
    }
    if (!await crosses(url, request.method)) throw new TypeError('Failed to fetch')
    const include = request.credentials === 'include'
    const redirected = async (_status: number, method: string, to: string, raw: readonly string[], opaque: boolean): Promise<boolean> => {
      const next = new URL(to)
      // Once it has left the page's origin, a redirect must allow the page as an answer must.
      if (left && named !== undefined && deps.cors === true && request.mode === 'cors' && !allowsOrigin(headersOf(raw, classes.Headers), named, include)) return false
      if (opaque && named !== undefined) named = 'null'
      return deps.allows?.(next, true) !== false && await crosses(next, method)
    }
    const answer = await clientFetch({ ...common, access, from, schemes: deps.schemes?.(), redirected }, url, request)
    if (named === undefined || deps.cors !== true || (!left && isOwn(new URL(answer.url || url.href)))) return answer
    if (request.mode !== 'no-cors' && allowsOrigin(answer.headers, named, include)) return exposed(answer, include, classes.Headers)
    await answer.body?.cancel().catch(() => {})
    if (request.mode === 'no-cors') return opaqueAnswer(classes)
    throw new TypeError('Failed to fetch')
  }

  realm.fetch = function fetch (input: unknown, ...rest: unknown[]): Promise<Response> {
    const url = addressOf(realm, input)
    const node = url !== undefined && taken(url) ? layer() : undefined
    if (node === undefined || url === undefined) return browsers(input, rest)
    return (async () => {
      // The page's own Request reads the arguments as the browser's fetch would: what it refuses rejects here, and a header a page may not write is
      // dropped. An address is given resolved against the document's base, as the browser's fetch resolves it.
      return await send(node, new PageRequest(isRequest(input) ? input : url.href, rest[0] as RequestInit | undefined))
    })()
  }

  const { XMLHttpRequest: Native, Event: PageEvent, ProgressEvent: PageProgress, DOMException: PageException } = realm
  if (typeof Native !== 'function' || PageEvent === undefined || PageProgress === undefined || PageException === undefined) return
  const xhrRealm: XhrDeps['realm'] = { Request: PageRequest, AbortController: realm.AbortController ?? AbortController, Event: PageEvent, ProgressEvent: PageProgress, DOMException: PageException }
  realm.XMLHttpRequest = otherOriginXhr(Native, {
    resolve: (address) => addressOf(realm, address),
    takes: (url) => taken(url) && layer() !== undefined,
    // What the shim cannot send through the session's proxy is not sent around it.
    refuses: (url) => isOther(realm, url) && state.deps.proxy?.()?.applies(url) === true,
    warn: (message) => { deps.warn(message) },
    send: async (request) => {
      const node = deps.node()
      if (node === undefined) throw new TypeError('Failed to fetch')
      return await send(node, request)
    },
    realm: { ...xhrRealm, Blob: realm.Blob, DOMParser: realm.DOMParser, XMLSerializer: realm.XMLSerializer }
  })
}
