// The shim's own client, for a request an app makes that a page's `fetch` cannot make as Electron makes it: Node's
// `http` or `https` of the realm, over `orivon.net`.
//
// Two callers hand it a request to another origin than the site's, whose answer a page's `fetch` would not let it read
// and which it would send with the person's own cookies: `net.fetch` and `session.fetch` (`main-fetch.ts`), main's
// network as in Electron; and the page of a window the app opened with `webSecurity: false` (`other-origins.ts`).
// Either way the request carries the cookies of the session that apply to each address, a redirect is followed here,
// and each `Set-Cookie` of an answer is kept in the session. The host needs the network permission of the site: a
// connection the site may not make is refused as the realm's `http` refuses any (Node's `EACCES`), and the request
// rejects with a `TypeError` whose `cause` is that error. No CORS check stands between the app and the answer, as none
// does in Electron's main process or in a window without web security.
//
// The answer is a `Response` of the realm that asked. Its body streams, is decoded when the server compressed it
// although no compression was asked for, and never shows `Set-Cookie`, as a page's never does.
//
// Where the app set a listener on `session.webRequest`, each step of the request is shown to it (`web-request.ts`):
// before it is sent, with its headers, once the answer's headers came, at a redirect, and when it ends. What a hook
// answers is what is sent, and what the answer is taken to be: a `Set-Cookie` is kept only once `onHeadersReceived`
// has had its say, and a request a hook cancels fails as one the browser blocked.

import { markOtherSite } from './answer-source.js'
import { CHROMIUM_REQUEST } from './client-certificates.js'
import type { Connections } from './connections.js'
import { taints } from './cors-preflight.js'
import type { AskLogin, ProxyRoute } from './proxy-route.js'
import type { CookieAccess } from './session-cookies.js'
import { asPageRequest, type SchemeTable } from './protocol.js'
import { isBadPort } from './bad-ports.js'
import { internalRedirect, netError, type AnswerHead, type Asker, type HookTrip, type Outgoing, type RequestHooks } from './web-request.js'

/** The slice of Node's `http` and `https` a request needs. */
interface NodeRequest {
  on: (event: string, listener: (...args: any[]) => void) => unknown
  write: (chunk: Uint8Array) => unknown
  end: () => unknown
  destroy: (error?: Error) => unknown
}
interface NodeAnswer {
  readonly statusCode?: number
  readonly statusMessage?: string
  readonly httpVersion?: string
  readonly rawHeaders: readonly string[]
  readonly destroyed?: boolean
  readonly readableEnded?: boolean
  readonly errored?: Error | null
  on: (event: string, listener: (...args: any[]) => void) => unknown
  pipe: <T>(destination: T) => T
  pause: () => unknown
  resume: () => unknown
  destroy: (error?: Error) => unknown
}
/** Node's `http` and `https` as far as a request reads them; their own types are wider than these. */
interface NodeClient {
  request: (options: any, listener: (answer: any) => void) => NodeRequest
}
interface NodeZlib {
  createGunzip: () => any
  createInflate: () => any
  createBrotliDecompress?: () => any
}

export interface NodeLayer {
  readonly http: NodeClient
  readonly https: NodeClient
  readonly zlib?: NodeZlib
}

/** The classes an answer is made of: the asking realm's, so that `instanceof Response` holds in the page of a hidden window. */
export interface ResponseClasses {
  readonly Response: typeof Response
  readonly Headers: typeof Headers
  readonly ReadableStream: typeof ReadableStream
}

export interface ClientOptions {
  readonly node: NodeLayer
  /** The session's cookies. `undefined`: none is sent and no `Set-Cookie` is kept. */
  readonly access: CookieAccess | undefined
  readonly userAgent: string
  readonly classes: ResponseClasses
  /** Headers the app wrote that a page's `Request` drops (`Cookie`, `Origin`), sent as written. `net.fetch` gives them; a page has none. */
  readonly own?: Headers | undefined
  /**
   * `true` for a request of the page itself, which reads as the browser's `fetch` of a page of the address's origin:
   * the answer's `type` is `basic`, `redirect: 'manual'` answers an opaque redirect, a request that cannot be made
   * rejects with `Failed to fetch`, and the `Cookie` header is the session's alone.
   */
  readonly page: boolean
  /**
   * Of a page with an origin other than the site's, what a browser decides at each address: the `Origin` header, and
   * whether the cookies go. Without `include` none goes, and no `Set-Cookie` is kept, from the first address of another
   * origin on; with `sameSite`, a page of another site is sent, and may set, `SameSite=None` cookies alone. With `written` the
   * `Origin` header is the app's own, and is sent as it wrote it.
   */
  readonly from?: { readonly origin: string, readonly include: boolean, readonly sameSite: boolean, readonly written?: boolean } | undefined
  /** The `Authorization` an app answered a challenge with, sent at the addresses of the origin that asked and at no other. */
  readonly authorize?: { readonly origin: string, readonly value: string } | undefined
  /** The app's `session.webRequest` hooks, and who asks: each step of the request is shown to them. */
  readonly hooks?: { readonly hooks: RequestHooks, readonly asker: Asker } | undefined
  /** The schemes the app serves, which a `webRequest` redirect may lead to. */
  readonly schemes?: SchemeTable | undefined
  /** Told of each redirect before it is followed; answering `false` stops the request, which rejects as aborted. */
  readonly redirected?: ((status: number, method: string, url: string, raw: readonly string[], opaque: boolean) => boolean | Promise<boolean>) | undefined
  /** Told the status and headers of the answer the request ends at, `Set-Cookie` among them. */
  readonly answered?: ((head: AnswerHead) => void) | undefined
  /** The session's open connections: each request's is noted there until it is closed, so the session can close it. */
  readonly connections?: Connections | undefined
  /** The session's proxy: each address of the request goes the way it says. */
  readonly proxy?: ProxyRoute | undefined
  /** Asked for a proxy's password in place of the app's `'login'`, as `net.request` asks its own listener. */
  readonly proxyLogin?: AskLogin | undefined
}

const MAX_REDIRECTS = 20
const REDIRECTS = [301, 302, 303, 307, 308]
const NO_BODY = [101, 204, 205, 304]
const LOCAL_ADDRESS = /^\[?(.*?)\]?$/

const NOT_THE_BROWSERS = Symbol('orivon.notTheBrowsers')

/** `error` of a request the browser must not make in the shim's place: it would not go the way this one was sent. */
export function notTheBrowsers (error: unknown): unknown {
  // orivon:locked-global -- `error` is a failed request's own error, never a page global; the key is a symbol of this module
  if (typeof error === 'object' && error !== null) Object.defineProperty(error, NOT_THE_BROWSERS, { configurable: true, value: true })
  return error
}
export const isNotTheBrowsers = (error: unknown): boolean => typeof error === 'object' && error !== null && NOT_THE_BROWSERS in error

type Answer = AnswerHead & { readonly body: NodeAnswer }

const parse = (text: string): URL | undefined => { try { return new URL(text) } catch { return undefined } }
const setCookieLines = (raw: readonly string[]): string[] => raw.filter((_, at) => at % 2 === 1 && raw[at - 1]?.toLowerCase() === 'set-cookie')

/**
 * One request, one answer: the realm's client with the headers as given. An abort destroys the request and rejects with
 * its reason. The connection is noted in `connections` until it is closed; closing it from there fails the request, or
 * its answer's body, with the error it is given.
 */
function send (node: NodeLayer, url: URL, method: string, headers: ReadonlyMap<string, string>, body: Uint8Array | undefined, signal: AbortSignal, connections?: Connections, override?: Record<string, unknown>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let answered: NodeAnswer | undefined
    const client = url.protocol === 'https:' ? node.https : node.http
    const request = client.request({
      protocol: url.protocol,
      hostname: url.hostname.replace(LOCAL_ADDRESS, '$1'),
      port: url.port === '' ? undefined : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method,
      headers: Object.fromEntries(headers),
      [CHROMIUM_REQUEST]: true,
      ...override
    }, (answer) => {
      signal.removeEventListener('abort', stop)
      answered = answer
      // Node tells a lost connection only to a listener, and the body may be read much later.
      answer.on('error', () => {})
      resolve({ status: answer.statusCode ?? 0, statusText: answer.statusMessage ?? '', httpVersion: answer.httpVersion ?? '1.1', raw: answer.rawHeaders, body: answer })
    })
    if (connections !== undefined) {
      const closed = connections.open((error) => {
        answered?.destroy(error)
        request.destroy(error)
      })
      request.on('close', closed)
    }
    function stop (): void {
      reject(signal.reason)
      request.destroy()
    }
    signal.addEventListener('abort', stop, { once: true })
    request.on('error', (error: unknown) => {
      signal.removeEventListener('abort', stop)
      reject(error)
    })
    if (body !== undefined && body.length > 0) request.write(body)
    request.end()
  })
}

/** `response` with `fields` read off it, its clones too: a `Response` the realm makes carries no address and no type of its own. Each is marked as the answer of the site at `fields.url`. */
function dress (response: Response, fields: Readonly<Record<string, unknown>> & { readonly url: string }): Response {
  if (fields.url !== '') markOtherSite(response, fields.url)
  const clone = response.clone.bind(response)
  const own: PropertyDescriptorMap = { clone: { value: () => dress(clone(), fields), configurable: true, writable: true } }
  for (const [name, value] of Object.entries(fields)) own[name] = { value, configurable: true }
  // orivon:locked-global -- `response` is the `Response` an app is handed, never a page global; each descriptor in `own` is built above, from `fields`, and is configurable
  return Object.defineProperties(response, own)
}

/**
 * The answer as a page's `Response`: streamed, decoded if it came compressed, and with no `Set-Cookie` to show.
 * `finish` is called once the body has been read whole, or with why it was not.
 */
function respond (options: ClientOptions, answer: Answer, method: string, finalUrl: string, redirected: boolean, signal: AbortSignal, finish: (error?: unknown) => void): Response {
  const { node, classes } = options
  if (signal.aborted) {
    answer.body.destroy()
    finish(signal.reason)
    throw signal.reason
  }
  const headers = new classes.Headers()
  for (let at = 0; at < answer.raw.length; at += 2) {
    const name = answer.raw[at] ?? ''
    if (/^set-cookie2?$/i.test(name)) continue
    try { headers.append(name, answer.raw[at + 1] ?? '') } catch { /* a header a page's Headers refuses is not shown */ }
  }
  const encoding = (headers.get('content-encoding') ?? '').toLowerCase()
  let source: NodeAnswer = answer.body
  const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? node.zlib?.createGunzip() : encoding === 'deflate' ? node.zlib?.createInflate() : encoding === 'br' ? node.zlib?.createBrotliDecompress?.() : undefined
  if (decoder !== undefined) source = answer.body.pipe(decoder)
  const empty = method === 'HEAD' || NO_BODY.includes(answer.status)
  let stream: ReadableStream<Uint8Array> | null = null
  if (empty) {
    answer.body.destroy()
    finish()
  } else {
    let done = false
    // An abort after the answer came errors its body with the abort's reason, as the browser's `fetch` does.
    const stop = (): void => {
      end(signal.reason)
      answer.body.destroy()
    }
    let end = (_error?: unknown): void => {}
    stream = new classes.ReadableStream<Uint8Array>({
      start (controller) {
        end = (error) => {
          if (done) return
          done = true
          signal.removeEventListener('abort', stop)
          finish(error)
          if (error === undefined) controller.close()
          else controller.error(error)
        }
        signal.addEventListener('abort', stop, { once: true })
        source.on('data', (chunk: Uint8Array) => {
          if (done) return
          controller.enqueue(new Uint8Array(chunk))
          if ((controller.desiredSize ?? 1) <= 0) source.pause()
        })
        source.on('end', () => { end() })
        source.on('error', (error: unknown) => { end(signal.aborted ? signal.reason : error) })
        answer.body.on('error', (error: unknown) => { end(signal.aborted ? signal.reason : error) })
        // Lost before anything here listened: no event is left to come.
        if (answer.body.destroyed === true && answer.body.readableEnded !== true) end(answer.body.errored ?? new TypeError('network error'))
      },
      pull () { source.resume() },
      cancel () {
        // The page let the body go: nothing more is read, and the abort has nothing left to stop.
        done = true
        signal.removeEventListener('abort', stop)
        finish(new Error('net::ERR_ABORTED'))
        answer.body.destroy()
      }
    })
  }
  const response = new classes.Response(stream, { status: answer.status, statusText: answer.statusText, headers })
  return dress(response, options.page ? { url: finalUrl, redirected, type: 'basic' } : { url: finalUrl, redirected })
}

/** What a page's `fetch` answers for a redirect it was told not to follow: no status, no header, no body. */
function opaqueRedirect (classes: ResponseClasses, url: string): Response {
  return dress(new classes.Response(null, { status: 200 }), { url, redirected: false, type: 'opaqueredirect', status: 0, statusText: '', ok: false })
}

/** What a page's `fetch` answers for a `no-cors` request to another origin: an answer it cannot read. */
export function opaqueAnswer (classes: ResponseClasses): Response {
  return dress(new classes.Response(null, { status: 200 }), { url: '', redirected: false, type: 'opaque', status: 0, statusText: '', ok: false })
}

/**
 * Sends `request`, whose address is `first`, as the comment at the top of this file says, and answers what the last
 * address answered. Rejects with the reason of the request's signal once it aborts.
 */
export async function clientFetch (options: ClientOptions, first: URL, request: Request): Promise<Response> {
  const { node, access, page, from } = options
  const { signal } = request
  if (signal.aborted) throw signal.reason
  let method = request.method
  let body: Uint8Array | undefined = method === 'GET' || method === 'HEAD' ? undefined : new Uint8Array(await request.arrayBuffer())
  const base = new Map<string, string>()
  if (options.userAgent !== '') base.set('user-agent', options.userAgent)
  base.set('accept', '*/*')
  for (const [name, value] of request.headers) base.set(name.toLowerCase(), value)
  for (const [name, value] of options.own ?? []) base.set(name.toLowerCase(), value)
  base.set('accept-encoding', 'identity')
  if (page) base.delete('cookie')
  // A Cookie header the app wrote itself is sent as written, and the session's are not added to it.
  let explicit = base.has('cookie')
  /** Whether the request went on from `first`, by a redirect or a hook. */
  let moved = false
  /** The request goes on to `next`: what the app wrote for the origin it leaves is not sent to another, where the session's own cookies apply. */
  const goTo = (next: URL): void => {
    if (next.origin !== url.origin) {
      for (const name of ['authorization', 'cookie']) base.delete(name)
      // As Chromium: the `Origin` main wrote for the first server is `null` once it leaves it.
      if (!page && base.has('origin')) base.set('origin', 'null')
      explicit = false
    }
    url = next
    moved = true
  }
  const trip: HookTrip | undefined = options.hooks?.hooks.trip(options.hooks.asker, signal)
  let url = first
  const outgoing = (): Outgoing => ({ url, method, body })
  /** What the request rejects with as it stops: the signal's reason once it aborted, else a failure whose cause says why. `onErrorOccurred` hears it. */
  const fail = (cause: unknown): unknown => {
    trip?.errorOccurred(outgoing(), signal.aborted ? 'net::ERR_ABORTED' : netError(cause))
    if (signal.aborted) return signal.reason
    const error = new TypeError(page ? 'Failed to fetch' : 'fetch failed', { cause })
    return moved || options.proxy?.applies(first) === true ? notTheBrowsers(error) : error
  }
  const refused = (message: string, net: string): Error => Object.assign(new Error(message), { netError: net })
  const blocked = (): Error => new Error('net::ERR_BLOCKED_BY_CLIENT')
  /** Whether an address of another origin than the page's was asked already. */
  let left = false
  /** Whether a server's redirect has left the page's origin unnamed (`taints`): from then on it is `null`. */
  let opaque = false
  for (let hops = 0; ; hops++) {
    if (signal.aborted) throw fail(signal.reason)
    if (trip !== undefined) {
      const instead = await trip.beforeRequest(outgoing()).catch((error: unknown) => { throw fail(error) })
      if (instead === 'cancel') throw fail(blocked())
      if (instead !== undefined) {
        // The app sends the request elsewhere: a redirect that never left, which keeps the method and the body.
        if (options.schemes?.handles(instead) === true) {
          trip.beforeRedirect(outgoing(), internalRedirect(instead.href), instead.href)
          const handed = new Request(instead.href, { method, ...(from === undefined || from.include ? {} : { credentials: 'omit' }), ...(body === undefined ? {} : { body: body as BodyInit }), signal })
          if (from !== undefined) asPageRequest(handed, from.origin)
          return await options.schemes.serve(handed, undefined, undefined, from === undefined ? undefined : { origin: from.origin })
            .catch((error: unknown) => { throw notTheBrowsers(error) })
        }
        if (instead.protocol !== 'http:' && instead.protocol !== 'https:') throw fail(refused('a redirect to an address that is not http or https', 'net::ERR_UNSAFE_REDIRECT'))
        if (hops >= MAX_REDIRECTS) throw fail(refused(`more than ${MAX_REDIRECTS} redirects`, 'net::ERR_TOO_MANY_REDIRECTS'))
        trip.beforeRedirect(outgoing(), internalRedirect(instead.href), instead.href)
        goTo(instead)
        continue
      }
    }
    if (isBadPort(url)) throw fail(refused('a port no browser sends a request to', 'net::ERR_UNSAFE_PORT'))
    const sent = outgoing()
    let headers = new Map(base)
    const cross = from !== undefined && (opaque || from.origin === 'null' || url.origin !== from.origin)
    left ||= cross
    const jar = from === undefined || from.include || !left ? access : undefined
    if (from !== undefined && from.written !== true) {
      if (cross || (method !== 'GET' && method !== 'HEAD')) headers.set('origin', opaque ? 'null' : from.origin)
      else headers.delete('origin')
    }
    if (!explicit) {
      const cookie = jar === undefined ? '' : await jar.header(url.href, from?.sameSite === true ? from.origin : undefined)
      if (cookie === '') headers.delete('cookie')
      else headers.set('cookie', cookie)
    }
    if (options.authorize?.origin === url.origin) headers.set('authorization', options.authorize.value)
    if (trip !== undefined) {
      const given = await trip.beforeSendHeaders(sent, headers).catch((error: unknown) => { throw fail(error) })
      if (given === 'cancel') throw fail(blocked())
      headers = given
      trip.sendHeaders(sent, headers)
    }
    if (body !== undefined) headers.set('content-length', String(body.length))
    else headers.delete('content-length')
    const dial = async (given: ReadonlyMap<string, string>, override?: Record<string, unknown>): Promise<Answer> => await send(node, url, method, given, body, signal, options.connections, override)
    let answer: Answer = await (options.proxy === undefined ? dial(headers) : options.proxy.through(url, headers, dial, signal, options.proxyLogin)).catch((error: unknown) => { throw fail(error) })
    if (trip !== undefined) {
      const { body: stream } = answer
      const head = await trip.headersReceived(sent, answer).catch((error: unknown) => { stream.destroy(); throw fail(error) })
      if (head === 'cancel') {
        stream.destroy()
        throw fail(blocked())
      }
      answer = { ...head, body: stream }
    }
    // Kept from the answer as the hooks left it.
    if (jar !== undefined) await jar.keep(url.href, setCookieLines(answer.raw), from?.sameSite === true ? from.origin : undefined)
    const final = answer
    const finish = (error?: unknown): void => {
      if (error === undefined) trip?.completed(sent, final)
      else trip?.errorOccurred(sent, signal.aborted ? 'net::ERR_ABORTED' : netError(error))
    }
    const location = answer.raw.findIndex((name, at) => at % 2 === 0 && name.toLowerCase() === 'location')
    const redirect = REDIRECTS.includes(answer.status) && location !== -1
    if (!redirect || request.redirect === 'manual') {
      trip?.responseStarted(sent, answer)
      options.answered?.(answer)
      if (!redirect || !page) return respond(options, answer, method, url.href, hops > 0, signal, finish)
      answer.body.destroy()
      finish()
      return opaqueRedirect(options.classes, url.href)
    }
    answer.body.destroy()
    if (request.redirect === 'error') throw fail(new Error(`redirect to ${answer.raw[location + 1]} refused: the request said redirect error`))
    if (hops >= MAX_REDIRECTS) throw fail(refused(`more than ${MAX_REDIRECTS} redirects`, 'net::ERR_TOO_MANY_REDIRECTS'))
    const next = parse(new URL(answer.raw[location + 1] ?? '', url).href)
    if (next === undefined || (next.protocol !== 'http:' && next.protocol !== 'https:')) throw fail(refused('a redirect to an address that is not http or https', 'net::ERR_UNSAFE_REDIRECT'))
    trip?.beforeRedirect(sent, answer, next.href)
    const keeps = answer.status === 303 ? method === 'HEAD' : !((answer.status === 301 || answer.status === 302) && method === 'POST')
    opaque ||= from !== undefined && taints(from.origin, url, next)
    if (await options.redirected?.(answer.status, keeps ? method : 'GET', next.href, answer.raw, opaque) === false) throw fail(Object.assign(new Error('Redirect was cancelled'), { netError: 'net::ERR_ABORTED' }))
    if (answer.status === 303 ? method !== 'HEAD' : (answer.status === 301 || answer.status === 302) && method === 'POST') {
      method = 'GET'
      body = undefined
      for (const name of ['content-type', 'content-encoding', 'content-language', 'content-location']) base.delete(name)
    }
    goTo(next)
  }
}
