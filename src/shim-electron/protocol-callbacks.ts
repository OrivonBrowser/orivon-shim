// The five `register*Protocol` and five `intercept*Protocol` calls of Electron, turned into a handler of
// `protocol.handle`: the old handler is called with the request and a callback, and what it gives the callback, by
// the call's kind, is the response.

import { streamSiteOf } from '../shim/other-site.js'
import { markOtherSite } from './answer-source.js'
import { fileResponse, typeOfPath, type FileDeps } from './file-response.js'

export type CallbackKind = 'File' | 'Buffer' | 'String' | 'Http' | 'Stream'
export const CALLBACK_KINDS: readonly CallbackKind[] = ['File', 'Buffer', 'String', 'Http', 'Stream']

export interface CallbackDeps extends FileDeps {
  /** A request of the address the app's `registerHttpProtocol` callback names, sent without the handlers in `session`, or the default one. */
  readonly http: (url: string, init: RequestInit, session?: unknown) => Promise<Response>
  /** The bytes of an upload as `request.uploadData` gives them. */
  readonly bytes: (data: Uint8Array) => unknown
}

export type OldHandler = (request: Record<string, unknown>, callback: (response?: unknown) => void) => void

/** Chromium's net errors by number, as far as an app gives one to a callback. */
const NET_ERRORS: Readonly<Record<number, string>> = {
  [-2]: 'ERR_FAILED', [-3]: 'ERR_ABORTED', [-4]: 'ERR_INVALID_ARGUMENT', [-6]: 'ERR_FILE_NOT_FOUND', [-7]: 'ERR_TIMED_OUT',
  [-10]: 'ERR_ACCESS_DENIED', [-11]: 'ERR_NOT_IMPLEMENTED', [-20]: 'ERR_BLOCKED_BY_CLIENT', [-27]: 'ERR_BLOCKED_BY_RESPONSE',
  [-102]: 'ERR_CONNECTION_REFUSED', [-105]: 'ERR_NAME_NOT_RESOLVED', [-300]: 'ERR_INVALID_URL', [-324]: 'ERR_EMPTY_RESPONSE'
}

/** The number Chromium gives the net error `name`. */
export const netErrorCode = (name: string): number => Number(Object.keys(NET_ERRORS).find((code) => NET_ERRORS[Number(code)] === name) ?? (name === 'ERR_UNEXPECTED' ? -9 : -2))

export const netErrorText = (code: number): string => `net::${NET_ERRORS[code] ?? 'ERR_FAILED'}`

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !ArrayBuffer.isView(value)

/** The body a stream of Node's (or a web stream) gives, as a `ReadableStream`. */
function streamBody (data: any): ReadableStream<Uint8Array> {
  if (typeof data.getReader === 'function') return data as ReadableStream<Uint8Array>
  return new ReadableStream<Uint8Array>({
    start (controller) {
      data.on('data', (chunk: unknown) => {
        controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk as Uint8Array))
        if ((controller.desiredSize ?? 1) <= 0) data.pause?.()
      })
      data.on('end', () => { controller.close() })
      data.on('error', (error: unknown) => { controller.error(error) })
    },
    pull () { data.resume?.() },
    cancel () { data.destroy?.() }
  })
}

/** The response headers a callback's `headers`, `mimeType` and `charset` make. */
function headersOf (given: Record<string, unknown>, mimeType: string): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(isObject(given.headers) ? given.headers : {})) {
    for (const each of Array.isArray(value) ? value : [value]) headers.append(name, String(each))
  }
  const type = typeof given.mimeType === 'string' && given.mimeType !== '' ? given.mimeType : mimeType
  if (type !== '' && !headers.has('content-type')) {
    headers.set('content-type', typeof given.charset === 'string' && given.charset !== '' ? `${type}; charset=${given.charset}` : type)
  }
  return headers
}

const NO_BODY = [101, 204, 205, 304]

function respond (body: BodyInit | null, given: Record<string, unknown>, mimeType: string): Response {
  const status = typeof given.statusCode === 'number' ? given.statusCode : 200
  return new Response(NO_BODY.includes(status) ? null : body, { status, headers: headersOf(given, mimeType) })
}

async function answerOf (kind: CallbackKind, given: unknown, request: Request, deps: CallbackDeps): Promise<Response> {
  const options = isObject(given) ? given : {}
  if (typeof options.error === 'number') throw new TypeError(netErrorText(options.error))
  switch (kind) {
    case 'File': {
      const path = typeof given === 'string' ? given : options.path
      if (typeof path !== 'string') throw new TypeError(netErrorText(-2))
      const answer = await fileResponse(deps, path, typeof options.mimeType === 'string' ? options.mimeType : typeOfPath(path))
      // Untouched, so the site's address stands for it (`scheme-elements.ts`).
      return options.headers === undefined && options.statusCode === undefined ? answer : respond(answer.body, options, answer.headers.get('content-type') ?? '')
    }
    case 'String': case 'Buffer': {
      const data = isObject(given) ? options.data : given
      if (typeof data !== 'string' && !ArrayBuffer.isView(data)) throw new TypeError(netErrorText(-2))
      return respond(typeof data === 'string' ? new TextEncoder().encode(data) : data as BodyInit, options, 'text/html')
    }
    case 'Stream': {
      const stream = isObject(given) && options.data !== undefined ? options.data : given
      if (!isObject(stream)) return respond(null, options, 'text/html')
      const answer = respond(streamBody(stream), isObject(given) && options.data !== undefined ? options : {}, 'text/html')
      // A server's answer given back as the stream it came in is still that server's.
      const site = streamSiteOf(stream)
      if (site !== undefined) markOtherSite(answer, site)
      return answer
    }
    case 'Http': {
      const { url, method, referrer, uploadData } = options
      if (typeof url !== 'string') throw new TypeError(netErrorText(-300))
      const headers = new Headers(request.headers)
      if (typeof referrer === 'string' && referrer !== '') headers.set('referer', referrer)
      const upload = isObject(uploadData) ? uploadData.data : undefined
      // As in Electron: the session the answer names, `null` for one with no cookie, and else the one that asked.
      const { session } = options
      const credentials = session === null ? 'omit' : request.credentials
      return await deps.http(url, { method: typeof method === 'string' ? method : request.method, headers, credentials, ...(typeof upload === 'string' ? { body: upload } : {}) }, session ?? ASKED_IN.get(request))
    }
  }
}

/** The session each request a handler is given was asked in (`protocol.ts`). */
export const ASKED_IN = new WeakMap<Request, unknown>()

/** The request as an old handler reads it. */
async function detailsOf (request: Request, deps: CallbackDeps): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {}
  for (const [name, value] of request.headers) headers[name] = value
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : new Uint8Array(await request.arrayBuffer())
  return {
    url: request.url,
    method: request.method,
    referrer: request.referrer === 'about:client' ? '' : request.referrer,
    headers,
    ...(body === undefined || body.length === 0 ? {} : { uploadData: [{ bytes: deps.bytes(body) }] })
  }
}

/** `handler` of `register<kind>Protocol` or `intercept<kind>Protocol` as a handler of `protocol.handle`. */
export function fromCallback (kind: CallbackKind, handler: OldHandler, deps: CallbackDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const details = await detailsOf(request, deps)
    const given = await new Promise<unknown>((resolve) => { handler(details, resolve) })
    if (given === undefined) throw new TypeError(netErrorText(-2))
    return await answerOf(kind, given, request, deps)
  }
}
