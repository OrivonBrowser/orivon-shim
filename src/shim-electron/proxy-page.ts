// What a page of a session with a proxy gets beside its `fetch`, `XMLHttpRequest`, elements (`page-requests.ts`) and
// `WebSocket` (`socket-hooks.ts`).
//
// `navigator.sendBeacon` is sent by the shim's client. An `EventSource` cannot be carried, so it fails. A page of
// another site in a frame or a `<webview>` is the browser's to load and would not take the proxy, so it is refused.
// Nothing here is sent around a proxy that fails.

import type { ProxyRoute } from './proxy-route.js'
import { sessionProxy } from './session.js'

export interface ProxyPageDeps {
  readonly route: () => ProxyRoute | undefined
  /** A request of the page's own through the proxy, for `sendBeacon`. */
  readonly send: (url: URL, request: Request) => Promise<unknown>
  readonly warn: (message: string) => void
}

/** The parts of a page's realm replaced here. */
export interface ProxyPageRealm {
  readonly DOMException?: typeof DOMException
  EventSource?: any
  readonly navigator?: any
  readonly location?: { readonly href: string, readonly origin?: string } | undefined
  readonly document?: { readonly baseURI?: string } | undefined
}

const installed = new WeakSet<object>()
const warned = new WeakMap<object, Set<string>>()

/** Says `message` once for `key`. */
export function warnOnce (key: object, message: string, warn: (message: string) => void): void {
  const said = warned.get(key) ?? new Set<string>()
  warned.set(key, said)
  if (said.has(message)) return
  said.add(message)
  warn(message)
}

/**
 * The error of a page of another site at `address` in `session`, where the session has a proxy for it, said once to the
 * console; else `undefined`.
 */
export function proxyRefusal (session: unknown, address: string, warn: (message: string) => void = (message) => { console.warn(message) }): Error | undefined {
  let url: URL
  try { url = new URL(address) } catch { return undefined }
  const route = sessionProxy(session)
  if (route?.applies(url) !== true) return undefined
  warnOnce(route, 'A page of another site in a frame or a <webview> cannot go through the session\'s proxy, so it is not loaded (net::ERR_PROXY_CONNECTION_FAILED).', warn)
  return new Error(`ERR_PROXY_CONNECTION_FAILED (-130) loading '${url.href}'`)
}

export function installProxyPage (realm: ProxyPageRealm, deps: ProxyPageDeps): void {
  if (installed.has(realm)) return
  installed.add(realm)
  const addressOf = (given: unknown): URL | undefined => {
    try { return new URL(String(given), realm.document?.baseURI ?? realm.location?.href) } catch { return undefined }
  }
  const proxied = (url: URL | undefined): url is URL => url !== undefined && deps.route()?.applies(url) === true

  const Source = realm.EventSource
  if (typeof Source === 'function') {
    realm.EventSource = new Proxy(Source, {
      construct (target, args: unknown[], newTarget) {
        const url = addressOf(args[0])
        if (!proxied(url)) return Reflect.construct(target, args, newTarget)
        warnOnce(realm, 'An EventSource cannot go through the session\'s proxy, so it is not opened (net::ERR_PROXY_CONNECTION_FAILED).', deps.warn)
        const source = Object.assign(new EventTarget(), { url: url.href, readyState: 2, withCredentials: false, onopen: null, onmessage: null, onerror: null as ((event: Event) => void) | null, close () {} })
        setTimeout(() => {
          const failed = new Event('error')
          source.onerror?.(failed)
          source.dispatchEvent(failed)
        }, 0)
        return source
      }
    })
  }

  const beacon = realm.navigator?.sendBeacon as ((url: unknown, data?: unknown) => boolean) | undefined
  if (typeof beacon === 'function') {
    realm.navigator.sendBeacon = function sendBeacon (address: unknown, data?: unknown): boolean {
      const url = addressOf(address)
      if (!proxied(url)) return beacon.call(realm.navigator, address, data)
      void deps.send(url, new Request(url.href, { method: 'POST', ...(data === undefined || data === null ? {} : { body: data as BodyInit }) })).catch(() => {})
      return true
    }
  }
}
