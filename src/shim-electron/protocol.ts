// `protocol`: the schemes an app serves. A scheme given to `handle` or to one of the older `register*Protocol` calls,
// and `http`, `https` or `file` given to `handle` or an `intercept*Protocol` call, is served in the page: the page's
// `fetch` and `XMLHttpRequest` (`page-requests.ts`), the elements that load an address (`scheme-elements.ts`),
// `net.fetch`, `session.fetch`, and a `webRequest` redirect (`client-fetch.ts`) ask the handler through the table this
// module keeps. The site's own origin is never intercepted: the app's own files are served by the site. A navigation
// to a scheme, a stylesheet's `url()` and a worker's script are the browser's, which has no such scheme.

import { askAfter, askBefore, failed } from './scheme-hooks.js'
import type { HookTrip } from './web-request.js'
import type { ResourceType } from './web-request-filter.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { markFetched, markServed } from './answer-source.js'
import { checkSource, sourceHandler, type ProtocolSource } from './protocol-source.js'
import { CALLBACK_KINDS, fromCallback, type CallbackDeps, type OldHandler } from './protocol-callbacks.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface ElectronProtocol {
  registerSchemesAsPrivileged: (schemes?: readonly unknown[]) => void
  handle: (scheme: string, handler: unknown) => void
  unhandle: (scheme: string) => void
  isProtocolHandled: (scheme: string) => boolean
  registerSource: (scheme: string, source: ProtocolSource) => void
  getSource: (scheme: string) => ProtocolSource | null
  isProtocolRegistered: (scheme: string) => boolean
  isProtocolIntercepted: (scheme: string) => boolean
  unregisterProtocol: (scheme: string) => boolean
  uninterceptProtocol: (scheme: string) => boolean
  [name: `register${string}Protocol`]: (scheme: string, handler: unknown) => boolean
  [name: `intercept${string}Protocol`]: (scheme: string, handler: unknown) => boolean
}

/** What the shim's requests ask of the schemes. */
export interface SchemeTable {
  /** Whether a request for `url` goes to a handler of the app's. */
  readonly handles: (url: URL) => boolean
  /**
   * The handler's answer for `request`, its redirects followed. Rejects as a request that failed. `type` is what kind
   * of request a page makes, for a table that shows it to the session's hooks (`scheme-hooks.ts`); `trip` is those
   * hooks, which every address of the request is then shown to.
   */
  readonly serve: (request: Request, type?: ResourceType, trip?: HookTrip) => Promise<Response>
  /** Calls `listener` once a first handler is kept, at once where one already is. */
  readonly onFirst: (listener: () => void) => void
}

export interface ProtocolDeps extends CallbackDeps {
  /** The site's origin, whose requests no interceptor hears. */
  readonly origin: () => string | undefined
  /** `app.isReady()`: privileges are registered before it, as in Electron. */
  readonly isReady: () => boolean
}

/** The schemes of the browser's own an app takes over, rather than adds. */
const BUILT_IN = new Set(['http', 'https', 'file', 'data', 'ftp', 'ws', 'wss'])
const REDIRECTS = [301, 302, 303, 307, 308]
const MAX_REDIRECTS = 20
const TABLE = Symbol.for('orivon.electron.schemeTable')

/** The table of `protocol`, or `undefined` for anything else. */
export function schemeTable (protocol: unknown): SchemeTable | undefined {
  if (typeof protocol !== 'object' || protocol === null) return undefined
  return (protocol as { [TABLE]?: SchemeTable })[TABLE]
}

type Handler = (request: Request) => unknown
type Entry = { readonly handler: Handler, readonly by: 'handle' | 'register' | 'intercept' | 'source', readonly source?: ProtocolSource }

const unconfigured: ProtocolDeps = {
  page: async () => { throw new TypeError('net::ERR_FAILED') },
  fs: () => undefined,
  http: async () => { throw new TypeError('net::ERR_FAILED') },
  bytes: (data) => data,
  origin: () => undefined,
  isReady: () => false
}

export function createProtocol (deps: ProtocolDeps = unconfigured): ElectronProtocol {
  const handlers = new Map<string, Entry>()
  const listeners: Array<() => void> = []

  const nameOf = (scheme: unknown): string => String(scheme).toLowerCase()
  const keep = (scheme: string, entry: Entry): void => {
    handlers.set(scheme, entry)
    for (const listener of listeners.splice(0)) listener()
  }
  const taken = (scheme: string, by: Entry['by']): boolean => handlers.get(scheme)?.by === by

  const table: SchemeTable = {
    handles: (url) => {
      const scheme = url.protocol.slice(0, -1)
      if (!handlers.has(scheme)) return false
      return !(scheme === 'http' || scheme === 'https') || url.origin !== deps.origin()
    },
    serve: async (first, _type, trip) => {
      let request = first
      for (let hops = 0; ; hops++) {
        const url = new URL(request.url)
        let outgoing = { url, method: request.method, body: undefined as Uint8Array | undefined }
        if (trip !== undefined) {
          const before = await askBefore(trip, request)
          if ('to' in before) {
            // A redirect that never left, which keeps the method and the body.
            if (hops >= MAX_REDIRECTS) throw failed(trip, outgoing, new TypeError('net::ERR_TOO_MANY_REDIRECTS'))
            const { method, headers, signal } = request
            const init = { method, headers, ...(before.body === undefined ? {} : { body: before.body as BodyInit }) }
            if (!table.handles(before.to)) return await deps.http(before.to.href, init)
            request = new Request(before.to.href, { ...init, signal })
            continue
          }
          request = before.sent
          outgoing = before.outgoing
        }
        const entry = handlers.get(url.protocol.slice(0, -1))
        if (entry === undefined) throw failed(trip, outgoing, new TypeError('net::ERR_UNKNOWN_URL_SCHEME'))
        // The handler reads the body, which a redirect sends on.
        const kept = request.method === 'GET' || request.method === 'HEAD' ? undefined : request.clone()
        let answer: unknown
        try { answer = await entry.handler(request) } catch (error) { throw failed(trip, outgoing, error) }
        if (!(answer instanceof Response) || answer.type === 'error') throw failed(trip, outgoing, new TypeError('net::ERR_FAILED'))
        const follows = (given: Response): string | null => {
          const location = REDIRECTS.includes(given.status) && first.redirect !== 'manual' ? given.headers.get('location') : null
          return location === null ? null : new URL(location, url).href
        }
        let given: Response = answer
        if (trip !== undefined) given = await askAfter(trip, outgoing, answer, follows)
        const to = follows(given)
        if (to === null) {
          void kept?.body?.cancel().catch(() => {})
          markFetched(given, deps.origin())
          markServed(given, url.href)
          if (given.url !== '') return given
          Object.defineProperty(given, 'url', { configurable: true, value: url.href })
          return given
        }
        if (first.redirect === 'error' || hops >= MAX_REDIRECTS) throw failed(trip, outgoing, new TypeError('net::ERR_TOO_MANY_REDIRECTS'))
        const { method } = request
        // As a browser follows one: a form's `POST` becomes a `GET` but by 307 and 308, which send the body on too.
        const keeps = given.status === 303 ? method === 'HEAD' : !((given.status === 301 || given.status === 302) && method === 'POST')
        const headers = new Headers(request.headers)
        const next = new URL(to)
        const body = keeps ? await kept?.arrayBuffer() : undefined
        if (!keeps) for (const name of ['content-type', 'content-encoding', 'content-language', 'content-location']) headers.delete(name)
        // What was written for the address it leaves is not sent on to another.
        if (next.protocol !== url.protocol || next.host !== url.host) headers.delete('authorization')
        const init = { method: keeps ? method : 'GET', headers, ...(body === undefined ? {} : { body }) }
        request = new Request(to, { ...init, signal: request.signal })
        if (!table.handles(next)) return await deps.http(to, init)
      }
    },
    onFirst: (listener) => {
      if (handlers.size > 0) listener()
      else listeners.push(listener)
    }
  }

  const old = (by: 'register' | 'intercept') => CALLBACK_KINDS.map((kind) => [`${by}${kind}Protocol`, (scheme: unknown, handler: unknown): boolean => {
    const name = nameOf(scheme)
    if (typeof handler !== 'function') throw new TypeError('handler must be a function')
    if (by === 'intercept' ? handlers.has(name) : handlers.has(name) || BUILT_IN.has(name)) return false
    keep(name, { by, handler: fromCallback(kind, handler as OldHandler, deps) })
    return true
  }] as const)

  const drop = (by: 'register' | 'intercept') => (scheme: unknown): boolean => taken(nameOf(scheme), by) && handlers.delete(nameOf(scheme))

  const known = {
    registerSchemesAsPrivileged: (_schemes?: readonly unknown[]): void => {
      if (deps.isReady()) throw new Error('protocol.registerSchemesAsPrivileged should be called before app is ready')
    },
    handle: (scheme: unknown, handler: unknown): void => {
      const name = nameOf(scheme)
      if (typeof handler !== 'function') throw new TypeError('handler must be a function')
      if (handlers.has(name)) throw new Error(`Failed to register protocol: ${name}`)
      keep(name, { by: 'handle', handler: handler as Handler })
    },
    unhandle: (scheme: unknown): void => { if (!handlers.delete(nameOf(scheme))) throw new Error(`Failed to unhandle protocol: ${nameOf(scheme)}`) },
    isProtocolHandled: (scheme: unknown): boolean => handlers.has(nameOf(scheme)),
    registerSource: (scheme: unknown, source: unknown): void => {
      const name = nameOf(scheme)
      checkSource(source)
      if (handlers.has(name)) throw new Error(`Failed to register protocol: ${name}`)
      keep(name, { by: 'source', source, handler: sourceHandler(source, deps.fs) })
    },
    getSource: (scheme: unknown): ProtocolSource | null => handlers.get(nameOf(scheme))?.source ?? null,
    // True for a scheme of the app's own however it was given, as Electron answers.
    isProtocolRegistered: (scheme: unknown): boolean => handlers.has(nameOf(scheme)) && !BUILT_IN.has(nameOf(scheme)),
    isProtocolIntercepted: (scheme: unknown): boolean => taken(nameOf(scheme), 'intercept') || (BUILT_IN.has(nameOf(scheme)) && handlers.has(nameOf(scheme))),
    unregisterProtocol: drop('register'),
    uninterceptProtocol: drop('intercept'),
    ...Object.fromEntries([...old('register'), ...old('intercept')])
  }
  // A symbol key: no listing of the object shows it, and the shim's requests read it through the Proxy around the module.
  return refusingProxy(Object.assign(known, { [TABLE]: table }), (member) => notConsidered(`protocol.${member}`), REFUSED_MEMBERS.protocol ?? []) as unknown as ElectronProtocol
}
