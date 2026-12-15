// `net.fetch` and `session.fetch` with the cookies of the session.
//
// A page's own `fetch` cannot send a `Cookie` header, so a cookie the app set with `session.cookies.set` can reach a
// server in no way but this: when a cookie of the session applies to the address (or the app wrote a `Cookie` header
// itself, which a page would drop), the request is made by the realm's own `http` or `https`, over `orivon.net`, and
// not by the page. It then needs the network permission of that host, and no CORS check stands between the app and
// the answer, as in Electron's main process. Each `Set-Cookie` of an answer, redirects included, is kept in the
// session. Any other request is the page's own `fetch`, untouched, so what an app did before it set a cookie does
// not change. The body of an answer streams, is decoded when the server compressed it although no compression was
// asked for, and never shows `Set-Cookie`, as a page's `Response` never does.

import type { CookieAccess } from './session-cookies.js'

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
  readonly rawHeaders: readonly string[]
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

export interface CookieFetchDeps {
  /** The session's cookies, read at each request: `undefined` where the realm has none. */
  readonly access: () => CookieAccess | undefined
  /** The realm's `http`, `https` and `zlib`, or `undefined` in a page with no Node layer. */
  readonly node: () => NodeLayer | undefined
  /** The page's own `fetch`. */
  readonly page: (input: any, init?: any) => Promise<any>
  readonly userAgent: () => string
  readonly warn: (message: string) => void
}

const MAX_REDIRECTS = 20
const REDIRECTS = [301, 302, 303, 307, 308]
const NO_BODY = [101, 204, 205, 304]
const LOCAL_ADDRESS = /^\[?(.*?)\]?$/

type Answer = { status: number, statusText: string, raw: readonly string[], body: NodeAnswer }

const parse = (text: string): URL | undefined => { try { return new URL(text) } catch { return undefined } }
const setCookieLines = (raw: readonly string[]): string[] => raw.filter((_, at) => at % 2 === 1 && raw[at - 1]?.toLowerCase() === 'set-cookie')

export function createCookieFetch (deps: CookieFetchDeps): (input: any, init?: any) => Promise<Response> {
  let said = false

  /** One request, one answer: the realm's client with the headers as given. */
  function send (node: NodeLayer, url: URL, method: string, headers: ReadonlyMap<string, string>, body: Uint8Array | undefined, signal: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? node.https : node.http
      const request = client.request({
        protocol: url.protocol,
        hostname: url.hostname.replace(LOCAL_ADDRESS, '$1'),
        port: url.port === '' ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method,
        headers: Object.fromEntries(headers),
        signal
      }, (answer) => { resolve({ status: answer.statusCode ?? 0, statusText: answer.statusMessage ?? '', raw: answer.rawHeaders, body: answer }) })
      request.on('error', reject)
      if (body !== undefined && body.length > 0) request.write(body)
      request.end()
    })
  }

  /** The answer as a page's `Response`: streamed, decoded if it came compressed, and with no `Set-Cookie` to show. */
  function respond (node: NodeLayer, answer: Answer, method: string, finalUrl: string, redirected: boolean, signal: AbortSignal): Response {
    const headers = new Headers()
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
    if (empty) answer.body.destroy()
    else {
      stream = new ReadableStream<Uint8Array>({
        start (controller) {
          source.on('data', (chunk: Uint8Array) => {
            controller.enqueue(new Uint8Array(chunk))
            if ((controller.desiredSize ?? 1) <= 0) source.pause()
          })
          source.on('end', () => { controller.close() })
          source.on('error', (error: unknown) => { controller.error(signal.aborted ? signal.reason : error) })
          answer.body.on('error', (error: unknown) => { controller.error(signal.aborted ? signal.reason : error) })
        },
        pull () { source.resume() },
        cancel () { answer.body.destroy() }
      })
    }
    const response = new Response(stream, { status: answer.status, statusText: answer.statusText, headers })
    Object.defineProperties(response, { url: { value: finalUrl }, redirected: { value: redirected } })
    return response
  }

  async function viaNode (node: NodeLayer, access: CookieAccess, first: URL, request: Request, own: Headers): Promise<Response> {
    const { signal } = request
    let method = request.method
    let body: Uint8Array | undefined = method === 'GET' || method === 'HEAD' ? undefined : new Uint8Array(await request.clone().arrayBuffer())
    const base = new Map<string, string>()
    base.set('user-agent', deps.userAgent())
    base.set('accept', '*/*')
    for (const [name, value] of request.headers) base.set(name.toLowerCase(), value)
    for (const [name, value] of own) base.set(name.toLowerCase(), value)
    base.set('accept-encoding', 'identity')
    const explicit = own.has('cookie')
    let url = first
    for (let hops = 0; ; hops++) {
      if (signal.aborted) throw signal.reason
      const headers = new Map(base)
      if (!explicit) {
        const cookie = await access.header(url.href)
        if (cookie === '') headers.delete('cookie')
        else headers.set('cookie', cookie)
      }
      if (body !== undefined) headers.set('content-length', String(body.length))
      else headers.delete('content-length')
      const answer = await send(node, url, method, headers, body, signal).catch((error: unknown) => {
        throw signal.aborted ? signal.reason : new TypeError('fetch failed', { cause: error })
      })
      await access.keep(url.href, setCookieLines(answer.raw))
      const location = answer.raw.findIndex((name, at) => at % 2 === 0 && name.toLowerCase() === 'location')
      if (!REDIRECTS.includes(answer.status) || location === -1 || request.redirect === 'manual') return respond(node, answer, method, url.href, hops > 0, signal)
      answer.body.destroy()
      if (request.redirect === 'error') throw new TypeError('fetch failed', { cause: new Error(`redirect to ${answer.raw[location + 1]} refused: the request said redirect error`) })
      if (hops >= MAX_REDIRECTS) throw new TypeError('fetch failed', { cause: new Error(`more than ${MAX_REDIRECTS} redirects`) })
      const next = parse(new URL(answer.raw[location + 1] ?? '', url).href)
      if (next === undefined || (next.protocol !== 'http:' && next.protocol !== 'https:')) throw new TypeError('fetch failed', { cause: new Error('a redirect to an address that is not http or https') })
      if (answer.status === 303 ? method !== 'HEAD' : (answer.status === 301 || answer.status === 302) && method === 'POST') { method = 'GET'; body = undefined; for (const name of ['content-type', 'content-encoding', 'content-language', 'content-location']) base.delete(name) }
      if (next.origin !== url.origin) base.delete('authorization')
      url = next
    }
  }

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
    return await viaNode(node, access, url, request, own)
  }
}
