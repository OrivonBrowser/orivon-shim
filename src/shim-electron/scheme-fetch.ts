// A page's `fetch`, asynchronous `XMLHttpRequest` and `Worker` to a scheme the app serves (`protocol.ts`): the browser's
// refuse a scheme they do not know, so those requests are handed to the app's handler. Every other request goes to what
// the realm had, untouched.

import { markFetched } from './answer-source.js'
import { otherOriginXhr, type XhrDeps } from './other-origins-xhr.js'
import type { SchemeTable } from './protocol.js'
import { markOf, setMark } from './realm-mark.js'
import { schemeWorker, type SchemeWorkerDeps } from './scheme-worker.js'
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
  readonly URL?: typeof URL
  Worker?: typeof Worker
}

const OPENED = Symbol('orivon.electron.schemes')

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

/** Gives `realm` a `fetch`, an `XMLHttpRequest` and a `Worker` that answer the schemes of `table`. Once per realm. `scripts` says which workers' scripts are the handler's, and where they are, for a page that has the site's files too. */
export function openToSchemes (realm: SchemeRealm, table: SchemeTable, scripts?: Pick<SchemeWorkerDeps, 'takes' | 'find'>): void {
  const own = realm.fetch
  if (markOf(realm, OPENED) !== undefined || typeof own !== 'function') return
  setMark(realm, OPENED)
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

  if (typeof realm.Worker === 'function' && realm.Blob !== undefined && realm.URL !== undefined && realm.Event !== undefined) {
    realm.Worker = schemeWorker(realm.Worker, {
      resolve: (address) => addressIn(realm, address),
      // A worker of another site is refused by the browser, whoever answers for that site.
      takes: (url) => !/^https?:$/.test(url.protocol) && takes(url),
      find: async (url) => {
        const answer = await table.serve(new PageRequest(url.href))
        return answer.ok ? { text: await answer.text() } : undefined
      },
      ...scripts,
      realm: { Blob: realm.Blob, URL: realm.URL, Event: realm.Event }
    })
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
