// The app's `session.webRequest` hooks on a request for a scheme the app serves (`protocol.ts`), which Electron runs
// for such a request as for one of the web. A page's requests for those schemes never leave the page, so each is shown
// to the hooks here, around its handler: `protocol.ts` asks `askBefore` at each address, a redirect's included, and
// `askAfter` for each answer.

import { markOtherSite, markServed as markHandled, otherSiteOf } from './answer-source.js'
import { markServed, servedPath } from './file-response.js'
import { asPageRequest, isPageHeaders, type SchemeTable } from './protocol.js'
import type { AnswerHead, HookTrip, Outgoing, RequestHooks } from './web-request.js'
import { internalRedirect, netError } from './web-request.js'
import type { ResourceType } from './web-request-filter.js'

/** `table` as the requests of one `webContents`'s page are answered by it: each shown to the hooks of its session. */
export function heardBy (table: SchemeTable, hooks: () => RequestHooks | undefined, contents: { readonly id: number }, origin?: string): SchemeTable {
  return {
    handles: table.handles,
    onFirst: table.onFirst,
    serve: async (request, type: ResourceType = 'xhr', _trip, asking) => await table.serve(request, type,
      hooks()?.trip({ resourceType: type, webContents: contents, initiatorOrigin: asking?.origin ?? origin }, request.signal),
      { session: (contents as { readonly session?: unknown }).session, ...asking })
  }
}

const blocked = (): TypeError => new TypeError('net::ERR_BLOCKED_BY_CLIENT')

/** The request to ask a handler for after `onBeforeRequest` and `onBeforeSendHeaders`, or the address to go to instead. */
export async function askBefore (trip: HookTrip, request: Request): Promise<{ readonly sent: Request, readonly outgoing: Outgoing } | { readonly to: URL, readonly body: Uint8Array | undefined }> {
  const body = request.body === null || request.body === undefined ? (request.method === 'GET' || request.method === 'HEAD' ? undefined : await bodyOf(request)) : await bodyOf(request)
  const outgoing: Outgoing = { url: new URL(request.url), method: request.method, body }
  const instead = await trip.beforeRequest(outgoing)
  if (instead === 'cancel') throw failed(trip, outgoing, blocked())
  if (instead !== undefined) {
    trip.beforeRedirect(outgoing, internalRedirect(instead.href), instead.href)
    return { to: instead, body }
  }
  const given = await trip.beforeSendHeaders(outgoing, new Map(request.headers))
  if (given === 'cancel') throw failed(trip, outgoing, blocked())
  const headers = new Headers()
  for (const [name, value] of given) headers.set(name, value)
  trip.sendHeaders(outgoing, given)
  const sent = new Request(request, { headers })
  // One that carries what a `Request` takes from no page (`isolated-page.ts`, the question before a page's request) keeps it.
  if (isPageHeaders(request.headers)) asPageRequest(sent, headers.get('origin') ?? 'null', headers)
  else if (Object.hasOwn(request, 'headers')) Object.defineProperty(sent, 'headers', { value: headers })
  return { sent, outgoing }
}

async function bodyOf (request: Request): Promise<Uint8Array | undefined> {
  const bytes = new Uint8Array(await request.clone().arrayBuffer())
  return bytes.length === 0 ? undefined : bytes
}

/** Tells `onErrorOccurred`, and answers `error` to be thrown. */
export function failed (trip: HookTrip | undefined, outgoing: Outgoing, error: unknown): unknown {
  trip?.errorOccurred(outgoing, netError(error))
  return error
}

const headOf = (answer: Response): AnswerHead => ({
  status: answer.status,
  statusText: answer.statusText,
  httpVersion: '1.1',
  raw: [...answer.headers].flat()
})

/** `copy` with what is known of `answer`: whose bytes it holds, and the file it was read from. */
function carry (answer: Response, copy: Response, address: string): Response {
  const site = otherSiteOf(answer)
  if (site !== undefined) markOtherSite(copy, site)
  const path = servedPath(answer)
  if (path !== undefined) markServed(copy, path)
  markHandled(copy, address)
  Object.defineProperty(copy, 'url', { configurable: true, value: address })
  return copy
}

const NO_BODY = new Set([101, 103, 204, 205, 304])

/** The answer as `onHeadersReceived` leaves it, told to `onResponseStarted`, or `onBeforeRedirect`, and to `onCompleted`. `follows`: the address a redirect is followed to. */
export async function askAfter (trip: HookTrip, outgoing: Outgoing, answer: Response, follows: (answer: Response) => string | null): Promise<Response> {
  const head = headOf(answer)
  const given = await trip.headersReceived(outgoing, head)
  if (given === 'cancel') {
    await answer.body?.cancel().catch(() => {})
    throw failed(trip, outgoing, blocked())
  }
  let final = answer
  if (given !== head) {
    const headers = new Headers()
    for (let at = 0; at + 1 < given.raw.length; at += 2) headers.append(given.raw[at] ?? '', given.raw[at + 1] ?? '')
    final = carry(answer, new Response(NO_BODY.has(given.status) ? null : answer.body, { status: given.status, statusText: given.statusText, headers }), outgoing.url.href)
  }
  const to = follows(final)
  if (to !== null) {
    trip.beforeRedirect(outgoing, given, to)
    return final
  }
  trip.responseStarted(outgoing, given)
  // Told as the answer is handed over: its body is the handler's to stream, and is left as it is.
  trip.completed(outgoing, given)
  return final
}
