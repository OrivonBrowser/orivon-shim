// `net.request`: Electron's `ClientRequest` and its `IncomingMessage`, over the shim's client (`client-fetch.ts`) in the
// request's session, so its cookies, hooks and user agent are the session's. The classes extend the realm's own
// `Writable` and `Readable`. The order of events is what Electron 44 answered when recorded: `finish` and `close` of
// the request come as `end` is called, then `redirect` for each redirect, then `response`.
//
// The body is read whole before the request leaves, `chunkedEncoding` among it. Session cookies go only with
// `useSessionCookies` or `credentials: 'include'`, as in Electron. A `login` answer is basic authentication.

import { markStreamSite } from '../shim/other-site.js'
import { otherSiteOf } from './answer-source.js'
import { clientFetch, type NodeLayer } from './client-fetch.js'
import type { MainNetwork } from './net.js'
import { DISCONNECTED, emulated } from './net-emulation.js'
import type { ProxyChallenge } from './proxy-connect.js'
import { cookieAccess } from './session-cookies.js'
import { netError, type AnswerHead } from './web-request.js'

/** The realm's stream classes and `Buffer`. */
export interface Streams {
  readonly Writable: any
  readonly Readable: any
  readonly Buffer: { from: (data: any, encoding?: any) => any, concat: (list: any[]) => any }
}

export interface RequestDeps {
  readonly streams: () => Streams | undefined
  /** What a request in the session `session` names (a `Session`, a partition, or neither) is sent with. */
  readonly network: (session: { readonly session?: unknown, readonly partition?: unknown }) => MainNetwork
}

export interface RequestOptions {
  readonly method?: string
  readonly url?: string
  readonly session?: unknown
  readonly partition?: string
  readonly credentials?: string
  readonly useSessionCookies?: boolean
  readonly protocol?: string
  readonly host?: string
  readonly hostname?: string
  readonly port?: number | string
  readonly path?: string
  readonly redirect?: 'follow' | 'error' | 'manual'
  readonly headers?: Record<string, string | string[]>
  readonly referrerPolicy?: string
  readonly bypassCustomProtocolHandlers?: boolean
}

/** Headers Node's and Chromium's `IncomingMessage` keep the first of, rather than join. */
const FIRST_ONLY = new Set(['age', 'authorization', 'content-length', 'content-type', 'etag', 'expires', 'from', 'host', 'if-modified-since',
  'if-unmodified-since', 'last-modified', 'location', 'max-forwards', 'proxy-authorization', 'referer', 'retry-after', 'server', 'user-agent'])

/** `rawHeaders` as `response.headers`: lower-case names, `set-cookie` a list, repeats joined or dropped. */
export function joinedHeaders (raw: readonly string[]): Record<string, string | string[]> {
  const headers = new Map<string, string | string[]>()
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const name = (raw[at] ?? '').toLowerCase()
    const value = raw[at + 1] ?? ''
    const held = headers.get(name)
    if (name === 'set-cookie') headers.set(name, [...held ?? [], value])
    else if (held === undefined) headers.set(name, value)
    else if (!FIRST_ONLY.has(name)) headers.set(name, `${held as string}, ${value}`)
  }
  return Object.fromEntries(headers)
}

/** The address `options` name, as Electron reads them. */
export function urlOf (options: RequestOptions): URL {
  let url: URL
  if (typeof options.url === 'string') url = new URL(options.url)
  else {
    const protocol = options.protocol ?? 'http:'
    const host = options.host ?? `${options.hostname ?? 'localhost'}${options.port === undefined ? '' : `:${String(options.port)}`}`
    // With its slash first, a path cannot be read as more of the host or as a port.
    const path = options.path ?? '/'
    url = new URL(`${protocol}//${host}${path.startsWith('/') ? '' : '/'}${path}`)
  }
  return url
}

const REDIRECTED = 'Redirect was cancelled'
const REDIRECT_REFUSED = "Attempted to redirect, but redirect policy was 'error'"

const classes = new WeakMap<Streams['Writable'], { Request: any, Message: any }>()

export function classesOf (streams: Streams): { Request: any, Message: any } {
  let made = classes.get(streams.Writable)
  if (made !== undefined) return made

  class IncomingMessage extends streams.Readable {
    readonly statusCode: number
    readonly statusMessage: string
    readonly httpVersion: string
    readonly httpVersionMajor: number
    readonly httpVersionMinor: number
    readonly rawHeaders: string[]
    readonly headers: Record<string, string | string[]>
    readonly #reader: ReadableStreamDefaultReader<Uint8Array> | undefined

    constructor (head: AnswerHead, body: ReadableStream<Uint8Array> | null) {
      super()
      this.statusCode = head.status
      this.statusMessage = head.statusText
      this.httpVersion = head.httpVersion
      const [major = '1', minor = '1'] = head.httpVersion.split('.')
      this.httpVersionMajor = Number(major)
      this.httpVersionMinor = Number(minor)
      this.rawHeaders = [...head.raw]
      this.headers = joinedHeaders(head.raw)
      this.#reader = body?.getReader()
    }

    _read (): void {
      if (this.#reader === undefined) { this.push(null); return }
      this.#reader.read().then(({ done, value }) => { this.push(done ? null : streams.Buffer.from(value)) },
        (error: unknown) => { this.destroy(error) })
    }

    _destroy (error: unknown, done: (error?: unknown) => void): void {
      void this.#reader?.cancel().catch(() => {})
      done(error)
    }
  }

  class ClientRequest extends streams.Writable {
    chunkedEncoding = false
    readonly #deps: RequestDeps
    readonly #options: RequestOptions
    readonly #url: URL
    readonly #headers = new Map<string, { name: string, value: string | string[] }>()
    readonly #chunks: any[] = []
    readonly #stop = new AbortController()
    #method: string
    #started = false
    #aborted = false
    #follow: boolean | undefined
    #uploaded = 0
    #total = 0

    constructor (deps: RequestDeps, options: RequestOptions) {
      super({ decodeStrings: true })
      this.#deps = deps
      this.#options = options
      this.#method = (options.method ?? 'GET').toUpperCase()
      this.#url = urlOf(options)
      if (this.#url.protocol !== 'http:' && this.#url.protocol !== 'https:') throw new Error('ClientRequest only supports http: and https: protocols')
      for (const [name, value] of Object.entries(options.headers ?? {})) this.setHeader(name, value)
    }

    setHeader (name: string, value: string | string[]): void {
      if (this.#started) throw new Error('Cannot set headers after they are sent to the client')
      this.#headers.set(String(name).toLowerCase(), { name: String(name), value })
    }

    getHeader (name: string): string | string[] | undefined { return this.#headers.get(String(name).toLowerCase())?.value }
    removeHeader (name: string): void {
      if (this.#started) throw new Error('Cannot remove headers after they are sent to the client')
      this.#headers.delete(String(name).toLowerCase())
    }

    getUploadProgress (): { active: boolean, started: boolean, current: number, total: number } {
      return { active: this.#started && this.#uploaded < this.#total, started: this.#started, current: this.#uploaded, total: this.#total }
    }

    followRedirect (): void {
      if (this.#follow === undefined) throw new Error('followRedirect() called, but was not waiting for a redirect')
      this.#follow = true
    }

    _write (chunk: unknown, encoding: string, done: () => void): void {
      this.#chunks.push(streams.Buffer.from(chunk, encoding === 'buffer' ? undefined : encoding))
      done()
    }

    _final (done: () => void): void {
      done()
      if (!this.#aborted) setTimeout(() => { void this.#send() }, 0)
    }

    abort (): void {
      if (this.#aborted) return
      this.#aborted = true
      const finished = (this as { writableEnded?: boolean }).writableEnded === true
      this.#stop.abort(new Error('net::ERR_ABORTED'))
      const tell = (): void => {
        this.emit('abort')
        if (!finished) this.destroy()
      }
      // After the `finish` an `end` just called has yet to emit, and before its `close`.
      if (finished && (this as { writableFinished?: boolean }).writableFinished !== true) this.once('finish', tell)
      else queueMicrotask(tell)
    }

    #redirected (status: number, method: string, url: string, raw: readonly string[]): boolean {
      const policy = this.#options.redirect ?? 'follow'
      if (policy === 'error') { this.#fail(new Error(REDIRECT_REFUSED)); return false }
      this.#follow = false
      this.emit('redirect', status, method, url, joinedHeaders(raw))
      const follow = policy === 'follow' || (this.#follow as boolean)
      this.#follow = undefined
      if (!follow) this.#fail(new Error(REDIRECTED))
      return follow
    }

    #failed = false
    #fail (error: Error): void {
      if (this.#failed || this.#aborted) return
      this.#failed = true
      this.emit('error', error)
    }

    /** `login`: the answer to a challenge, for the origin that asked, to which alone it goes. */
    async #send (login?: { origin: string, value: string }): Promise<void> {
      if (this.#aborted) return
      this.#started = true
      const options = this.#options
      const network = this.#deps.network(options)
      const table = network.schemes?.()
      const body = this.#method === 'GET' || this.#method === 'HEAD' || this.#chunks.length === 0 ? undefined : streams.Buffer.concat(this.#chunks)
      this.#total = body?.byteLength ?? 0
      try {
        const headers = new Headers()
        for (const { name, value } of this.#headers.values()) for (const each of Array.isArray(value) ? value : [value]) headers.append(name, each)
        let head: AnswerHead | undefined
        const request = new Request(this.#url.href, { method: this.#method, headers, signal: this.#stop.signal, ...(body === undefined ? {} : { body: new Uint8Array(body) }) })
        await emulated(network.emulation?.(), body, async () => undefined, () => new Error(DISCONNECTED))
        let answer: Response
        const handled = options.bypassCustomProtocolHandlers !== true && table?.handles(this.#url) === true
        if (handled) {
          if (login?.origin === hostOf(this.#url)) request.headers.set('authorization', login.value)
          answer = await table.serve(request, undefined, undefined, { session: network.session?.() })
        }
        else {
          const node: NodeLayer | undefined = network.node()
          if (node === undefined) throw new Error('net::ERR_FAILED')
          const cookies = options.credentials !== 'omit' && (options.useSessionCookies === true || options.credentials === 'include')
          const hooks = network.hooks?.()
          answer = await clientFetch({
            node,
            access: cookies ? cookieAccess(network.cookies()) : undefined,
            userAgent: network.userAgent(),
            classes: globalThis,
            own: headers,
            authorize: login,
            page: false,
            schemes: table,
            redirected: (status, method, url, raw) => this.#redirected(status, method, url, raw),
            answered: (answered) => { head = answered },
            hooks: hooks === undefined ? undefined : { hooks, asker: { resourceType: 'other' } },
            connections: network.connections?.(),
            proxy: network.proxy?.(),
            // A request with a `login` listener of its own answers its proxy there.
            proxyLogin: this.listenerCount('login') > 0 ? async (challenge) => await this.#proxyLogin(challenge) : undefined
          }, this.#url, request)
        }
        this.#uploaded = this.#total
        head ??= { status: answer.status, statusText: answer.statusText, httpVersion: '1.1', raw: [...answer.headers].flat() }
        const challenge = answer.headers.get('www-authenticate')
        // The address that answered, which after a redirect is not the one the request began with.
        const at = new URL(answer.url === '' ? this.#url.href : answer.url)
        // A `407` from the session's proxy was asked about as the request was sent; one from anywhere else is no proxy's. A handler's is its answer.
        if (!handled && answer.status === 407 && network.proxy?.()?.applies(at) !== true) {
          await answer.body?.cancel().catch(() => {})
          throw new Error('net::ERR_UNEXPECTED_PROXY_AUTH')
        }
        if (login === undefined && answer.status === 401 && /^\s*basic\b/i.test(challenge ?? '') && this.listenerCount('login') > 0) {
          const given = await this.#login(at, challenge!)
          if (given !== undefined) {
            await answer.body?.cancel().catch(() => {})
            await this.#send({ origin: hostOf(at), value: given })
            return
          }
        }
        if (this.#aborted || this.#failed) { await answer.body?.cancel().catch(() => {}); return }
        const message = new IncomingMessage(head, answer.body)
        const site = otherSiteOf(answer)
        if (site !== undefined) markStreamSite(message, site)
        this.emit('response', message)
      } catch (error) {
        const cause = (error as { cause?: { message?: string } }).cause
        this.#fail(new Error(cause === undefined ? (error as Error).message : netError(cause)))
      }
    }

    async #proxyLogin (challenge: ProxyChallenge): Promise<{ username: string, password: string } | undefined> {
      return await new Promise((resolve) => {
        this.emit('login', challenge, (user?: string, password?: string) => {
          resolve(user === undefined ? undefined : { username: user, password: password ?? '' })
        })
      })
    }

    async #login (at: URL, challenge: string): Promise<string | undefined> {
      const realm = /realm="([^"]*)"/i.exec(challenge)?.[1] ?? ''
      const info = { isProxy: false, scheme: 'basic', host: at.hostname, port: Number(at.port) || (at.protocol === 'https:' ? 443 : 80), realm }
      return await new Promise((resolve) => {
        this.emit('login', info, (user?: string, password?: string) => {
          resolve(user === undefined ? undefined : `Basic ${btoa(`${user}:${password ?? ''}`)}`)
        })
      })
    }
  }

  made = { Request: ClientRequest, Message: IncomingMessage }
  classes.set(streams.Writable, made)
  return made
}

/** The scheme and host a password is for: the origin, and for a scheme of the app's, which has none, what stands for it. */
const hostOf = (url: URL): string => `${url.protocol}//${url.host}`

/** `net.request(options | url, callback?)`. */
export function createRequest (deps: RequestDeps, given: RequestOptions | string, callback?: (response: unknown) => void): any {
  const streams = deps.streams()
  if (streams === undefined) throw new Error('net.request: this page has no Node layer to make a request with.')
  const options: RequestOptions = typeof given === 'string' ? { url: given } : given
  const request = new (classesOf(streams).Request)(deps, options)
  if (callback !== undefined) request.once('response', callback)
  return request
}
