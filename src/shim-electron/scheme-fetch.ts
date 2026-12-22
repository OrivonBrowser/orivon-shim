// A page's `fetch` and asynchronous `XMLHttpRequest` to a scheme the app serves (`protocol.ts`): the browser's refuse a
// scheme they do not know, so those requests are handed to the app's handler. Every other request goes to what the
// realm had, untouched.

import { markFetched } from './answer-source.js'
import { otherOriginXhr, type XhrDeps } from './other-origins-xhr.js'
import type { SchemeTable } from './protocol.js'
import type { RealmGlobal } from './seams.js'

type PageFetch = (input: unknown, ...rest: unknown[]) => Promise<Response>

/** A page's realm, as much of it as is read here. */
export interface SchemeRealm extends RealmGlobal {
  fetch?: PageFetch
  readonly Request?: typeof Request
  XMLHttpRequest?: typeof XMLHttpRequest
  readonly Event?: typeof Event
  readonly ProgressEvent?: typeof ProgressEvent
  readonly DOMException?: typeof DOMException
  readonly AbortController?: typeof AbortController
  readonly Blob?: typeof Blob
  readonly DOMParser?: typeof DOMParser
  readonly XMLSerializer?: typeof XMLSerializer
}

const opened = new WeakSet<object>()

/** The address `input` names, resolved as the page resolves it; `undefined` where it names none. */
export function addressIn (realm: SchemeRealm, input: unknown): URL | undefined {
  try {
    const text = typeof input === 'object' && input !== null && typeof (input as { url?: unknown }).url === 'string'
      ? (input as { url: string }).url
      : input instanceof URL ? input.href : String(input)
    return new URL(text, realm.document?.baseURI ?? realm.location?.href)
  } catch {
    return undefined
  }
}

/** Gives `realm` a `fetch` and an `XMLHttpRequest` that answer the schemes of `table`. Once per realm. */
export function openToSchemes (realm: SchemeRealm, table: SchemeTable): void {
  const own = realm.fetch
  if (opened.has(realm) || typeof own !== 'function') return
  opened.add(realm)
  const PageRequest = realm.Request ?? Request
  const takes = (url: URL): boolean => table.handles(url)

  realm.fetch = function fetch (input: unknown, ...rest: unknown[]): Promise<Response> {
    const url = addressIn(realm, input)
    if (url === undefined || !takes(url)) return own.apply(realm, [input, ...rest]).then((answer) => markFetched(answer, realm.location?.origin))
    return (async () => {
      // The page's Request reads the arguments as the browser's fetch would.
      const request = new PageRequest(typeof input === 'object' && input !== null && 'url' in input ? input as Request : url.href, rest[0] as RequestInit | undefined)
      return await table.serve(request)
    })()
  }

  const { XMLHttpRequest: Native, Event: PageEvent, ProgressEvent: PageProgress, DOMException: PageException } = realm
  if (typeof Native !== 'function' || PageEvent === undefined || PageProgress === undefined || PageException === undefined) return
  const xhrRealm: XhrDeps['realm'] = { Request: PageRequest, AbortController: realm.AbortController ?? AbortController, Event: PageEvent, ProgressEvent: PageProgress, DOMException: PageException }
  realm.XMLHttpRequest = otherOriginXhr(Native, {
    resolve: (address) => addressIn(realm, address),
    takes,
    send: async (request) => await table.serve(request),
    realm: { ...xhrRealm, Blob: realm.Blob, DOMParser: realm.DOMParser, XMLSerializer: realm.XMLSerializer }
  })
}
