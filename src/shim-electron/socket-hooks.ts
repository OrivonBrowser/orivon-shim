// A page's `new WebSocket` under `session.webRequest` (`web-request.ts`) and `session.setProxy`: the one wrapper of the
// page's constructor, put on once a listener's filter could take a WebSocket or the session has a proxy. A socket whose
// address a listener or the proxy takes is asked about, and any other is the browser's. The order and the answers are
// Electron's (`ProxyingWebSocket`): `onBeforeRequest` (`cancel` only: Electron ignores a WebSocket's `redirectURL`),
// `onBeforeSendHeaders`, `onSendHeaders`, `onHeadersReceived`, `onResponseStarted`, then `onCompleted` with
// `net::ERR_WS_UPGRADE` once it opens, or `onErrorOccurred`.
//
// Who carries the socket depends on the proxy and on what listens. A proxy that takes the address is the shim's
// `http.WebSocket` tunnelled through it, with the session's cookies, under the site's network permission for the proxy.
// It fails with the proxy's error and never becomes the browser's own socket, which would go around the proxy. With no
// proxy for the address, a socket nothing reads or changes headers of is the browser's own, which needs no permission
// of the site's beyond what it had; where `onBeforeSendHeaders`, `onSendHeaders` or `onHeadersReceived` takes it, it is
// the shim's over `orivon.net`, under the site's network permission, which sends what the listeners leave and tells
// them the server's answer. The listeners are asked for headers once its connection is made, so a host the site has no
// permission for is known before any of them is: that socket is the browser's after all, with one warning.

import { isBadPort } from './bad-ports.js'
import { DISCONNECTED, HEARS, emulationOf } from './net-emulation.js'
import type { PageContents, PageNetwork } from './page-requests.js'
import type { ProxyRoute } from './proxy-route.js'
import { createFacade, type Facade, type SocketRealm } from './socket-facade.js'
import { netError, type AnswerHead, type HookEvent, type Outgoing, type RequestHooks } from './web-request.js'

export interface SocketHooksDeps {
  /** The hooks of the page's session, read at each socket. */
  readonly hooks: () => RequestHooks | undefined
  readonly contents: PageContents
  readonly origin: string | undefined
  readonly network: PageNetwork['deps']
  /** The hosts already warned of. */
  readonly warned?: Set<string>
}

type PageRealm = SocketRealm & {
  readonly location?: { readonly href?: string } | undefined
  readonly document?: unknown
  readonly navigator?: unknown
}

/** The shim's `http.WebSocket` hears its handshake through this option (`src/shim/http/websocket.ts`, which this folder may not import). */
const HANDSHAKE = Symbol.for('orivon.shim.websocketHandshake')
/** Its class over request functions of one's own, which is how a socket is carried through a proxy. */
const WEBSOCKET_OVER = Symbol.for('orivon.shim.websocketOver')

const HEADER_EVENTS: readonly HookEvent[] = ['onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived']
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

interface Asked {
  readonly url: URL
  readonly protocols: string[]
}

/** What `new WebSocket(...args)` would connect to, or `undefined` where the browser's constructor throws. */
function read (realm: PageRealm, args: readonly unknown[]): Asked | undefined {
  if (args.length === 0) return undefined
  let url: URL
  try {
    url = new URL(String(args[0]), (realm.document as { baseURI?: string } | undefined)?.baseURI ?? realm.location?.href)
  } catch {
    return undefined
  }
  if (url.protocol === 'http:') url.protocol = 'ws:'
  else if (url.protocol === 'https:') url.protocol = 'wss:'
  if ((url.protocol !== 'ws:' && url.protocol !== 'wss:') || url.href.includes('#')) return undefined
  const given = args[1]
  const protocols = given === undefined ? [] : typeof given === 'object' && given !== null ? Array.from(given as Iterable<unknown>, String) : [String(given)]
  if (new Set(protocols).size !== protocols.length || !protocols.every((each) => TOKEN.test(each))) return undefined
  return { url, protocols }
}

function headerRecord (raw: readonly string[]): Record<string, string> {
  const headers = new Map<string, string[]>()
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const name = (raw[at] ?? '').toLowerCase()
    headers.set(name, [...headers.get(name) ?? [], raw[at + 1] ?? ''])
  }
  return Object.fromEntries([...headers].map(([name, values]) => [name, values.join(', ')]))
}

const setCookies = (raw: readonly string[]): string[] => raw.filter((_, at) => at % 2 === 1 && raw[at - 1]?.toLowerCase() === 'set-cookie')

/** The headers of the handshake as the shim sends it, before the listeners have had their say. */
async function handshake (realm: PageRealm, deps: SocketHooksDeps, asked: Asked, cookieUrl: string): Promise<Map<string, string>> {
  const language = (realm.navigator as { languages?: readonly string[] } | undefined)?.languages
  const headers = new Map<string, string>([['host', asked.url.host], ['connection', 'Upgrade'], ['pragma', 'no-cache'], ['cache-control', 'no-cache']])
  const agent = deps.network.userAgent()
  if (agent !== '') headers.set('user-agent', agent)
  headers.set('upgrade', 'websocket')
  if (deps.origin !== undefined) headers.set('origin', deps.origin)
  headers.set('sec-websocket-version', '13')
  headers.set('accept-encoding', 'gzip, deflate')
  if (language !== undefined && language.length > 0) headers.set('accept-language', language.join(','))
  const cookie = await deps.network.cookies()?.header(cookieUrl)
  if (cookie !== undefined && cookie !== '') headers.set('cookie', cookie)
  if (asked.protocols.length > 0) headers.set('sec-websocket-protocol', asked.protocols.join(', '))
  return headers
}

type Own = new (url: string, options: object) => WebSocket

/** The proxy of the page's session, where it takes `url`. */
function proxyFor (deps: SocketHooksDeps, url: URL): ProxyRoute | undefined {
  const route = deps.network.proxy?.()
  return route?.applies(url) === true ? route : undefined
}

/** The shim's `WebSocket` whose handshake goes through `route`, or `undefined` where the page has none to make it of. */
function carriedBy (deps: SocketHooksDeps, route: ProxyRoute, url: URL): Own | undefined {
  const node = deps.network.node() as { http?: any, https?: any } | undefined
  const over = node?.http?.WebSocket?.[WEBSOCKET_OVER] as ((requests: object) => Own) | undefined
  if (over === undefined) return undefined
  const request = (client: any) => (options: object, ...rest: unknown[]) => client.request({ ...options, ...route.tunnelled(url) }, ...rest)
  return over({ http: request(node!.http), https: request(node!.https) })
}

/** The socket the page holds for `asked`, opened once the listeners have answered. */
function heardSocket (realm: PageRealm, deps: SocketHooksDeps, hooks: RequestHooks | undefined, underlying: Function, newTarget: Function, asked: Asked): object {
  const controller = new AbortController()
  const trip = hooks?.trip({ resourceType: 'webSocket', webContents: deps.contents, initiatorOrigin: deps.origin }, controller.signal)
  const outgoing: Outgoing = { url: asked.url, method: 'GET', body: undefined }
  // The first end of the request is the one the listeners hear.
  let settled = false
  const errored = (error: string): void => {
    if (settled) return
    settled = true
    trip?.errorOccurred(outgoing, error)
  }
  let release: (() => void) | undefined
  let dialing: WebSocket | undefined
  const facade: Facade = createFacade(realm, newTarget, asked.url.href, () => {
    errored('net::ERR_FAILED')
    controller.abort()
    dialing?.close()
  })
  const refuse = (error: string): void => {
    errored(error)
    facade.fail()
    release?.()
  }
  let head: AnswerHead = { status: 101, statusText: 'Switching Protocols', httpVersion: '1.1', raw: [] }
  const browsers = (): void => {
    // Kept for `close`: a socket closed while it is connecting never opens.
    dialing = Reflect.construct(underlying, asked.protocols.length === 0 ? [asked.url.href] : [asked.url.href, asked.protocols]) as WebSocket
    follow(dialing)
  }
  /** Says once a host why the listeners could not change the headers of this socket, and what would let them. */
  const warnUnchanged = (): void => {
    const secure = asked.url.protocol === 'wss:'
    const host = `${asked.url.hostname}:${asked.url.port === '' ? (secure ? '443' : '80') : asked.url.port}`
    if (deps.warned?.has(host) === true) return
    deps.warned?.add(host)
    deps.network.warn(`session.webRequest could not change the headers of the WebSocket to ${asked.url.protocol}//${host}: the site has no network permission for that host. ` +
      `It is opened by the browser instead. A "${host}" entry in net.${secure ? 'https' : 'tcp'}.connect of the manifest would let the listeners change them.`)
  }
  const follow = (inner: WebSocket): void => {
    facade.follow(inner, (name) => {
      if (name === 'open' && !settled) {
        settled = true
        trip?.responseStarted(outgoing, head)
        trip?.completed(outgoing, head, 'net::ERR_WS_UPGRADE')
      }
      if (name === 'error') errored('net::ERR_FAILED')
      if (name === 'close') { errored('net::ERR_FAILED'); release?.() }
    })
  }

  /** Refuses the socket with what Chromium calls `error`. */
  const failed = (error: unknown): void => { refuse(netError(error)) }

  const open = async (): Promise<void> => {
    if (await trip?.beforeRequest(outgoing) === 'cancel') { refuse('net::ERR_BLOCKED_BY_CLIENT'); return }
    if (controller.signal.aborted) return
    if (isBadPort(asked.url)) { refuse('net::ERR_UNSAFE_PORT'); return }
    if (emulationOf(deps.contents.session)?.offline === true) { refuse(DISCONNECTED); return }
    // Read here, not at `new`: a proxy set while a listener was deciding covers this socket too.
    let route = proxyFor(deps, asked.url)
    if (route !== undefined) {
      // A PAC script that sends this address straight is a bypass, known only once it has been asked.
      let servers: Awaited<ReturnType<ProxyRoute['proxiesFor']>>
      try { servers = await route.proxiesFor(asked.url) } catch (error) { failed(error); return }
      if (controller.signal.aborted) return
      if (servers.every((server) => server.scheme === 'direct')) route = undefined
    }
    let Made: Own | undefined
    if (route !== undefined) {
      Made = carriedBy(deps, route, asked.url)
      if (Made === undefined) { refuse('net::ERR_PROXY_CONNECTION_FAILED'); return }
    } else {
      Made = (deps.network.node()?.http as { WebSocket?: Own } | undefined)?.WebSocket
      if (Made === undefined || hooks === undefined || !hooks.matches(asked.url, 'webSocket', HEADER_EVENTS)) {
        browsers()
        return
      }
    }
    // The session's cookies are kept by the address the web page of the same host has.
    const cookieUrl = asked.url.href.replace(/^ws/, 'http')
    let inner: WebSocket | undefined
    let connected = false
    const sending = async (): Promise<Record<string, string> | null> => {
      connected = true
      follow(inner!)
      const made = await handshake(realm, deps, asked, cookieUrl)
      const headers = trip === undefined ? made : await trip.beforeSendHeaders(outgoing, made)
      if (headers === 'cancel') { errored('net::ERR_BLOCKED_BY_CLIENT'); return null }
      trip?.sendHeaders(outgoing, headers)
      return Object.fromEntries(headers)
    }
    const answered = async (answer: { statusCode: number, statusMessage: string, httpVersion: string, rawHeaders: readonly string[] }): Promise<Record<string, string> | null> => {
      const got = { status: answer.statusCode, statusText: answer.statusMessage, httpVersion: answer.httpVersion, raw: answer.rawHeaders }
      const given = trip === undefined ? got : await trip.headersReceived(outgoing, got)
      if (given === 'cancel') { errored('net::ERR_BLOCKED_BY_CLIENT'); return null }
      head = given
      await deps.network.cookies()?.keep(cookieUrl, setCookies(given.raw))
      return headerRecord(given.raw)
    }
    inner = new Made(asked.url.href, { protocols: asked.protocols, [HANDSHAKE]: { exact: true, sending, answered } })
    dialing = inner
    release = deps.network.connections?.()?.open(() => { inner?.close() })
    // Until the connection is made, nothing of the shim's socket is told to the page: a refusal of the site's permission leaves it to the browser.
    inner.addEventListener('error', (event) => {
      if (connected || controller.signal.aborted) return
      release?.()
      const cause = (event as { error?: { cause?: { code?: unknown } } }).error?.cause
      if (route !== undefined) { failed(cause); return }
      if (cause?.code !== 'EACCES' || proxyFor(deps, asked.url) !== undefined) { refuse('net::ERR_FAILED'); return }
      warnUnchanged()
      browsers()
    })
  }
  void open().catch(() => { refuse('net::ERR_FAILED') })
  return facade.socket
}

/** Has `realm`'s `WebSocket` ask the hooks and the proxy of the page's session, once either could take a socket. Safe to call again. */
export function installSocketHooks (realm: object, deps: SocketHooksDeps): void {
  const page = realm as PageRealm & { readonly DOMException?: typeof DOMException }
  const Native = page.WebSocket as (Function & { [HEARS]?: unknown }) | undefined
  if (typeof Native !== 'function' || Native[HEARS] !== undefined) return
  if (deps.hooks()?.hearsSockets() !== true && deps.network.proxy?.() === undefined) return
  const taken = (args: readonly unknown[]): { readonly asked: Asked, readonly hooks: RequestHooks | undefined, readonly proxy: ProxyRoute | undefined } | undefined => {
    const hooks = deps.hooks()
    if (hooks === undefined && deps.network.proxy?.() === undefined) return undefined
    const asked = read(page, args)
    if (asked === undefined) return undefined
    const proxy = proxyFor(deps, asked.url)
    return proxy !== undefined || hooks?.matches(asked.url, 'webSocket') === true ? { asked, hooks, proxy } : undefined
  }
  const hears = (address: unknown): boolean => taken([address]) !== undefined
  const warned = new Set<string>()
  page.WebSocket = new Proxy(Native, {
    construct (target, args: unknown[], newTarget: Function) {
      const found = taken(args)
      if (found === undefined) return Reflect.construct(target, args, newTarget) as object
      // The browser's own socket would go around a proxy: with nothing to carry it through one, there is none.
      if (found.proxy !== undefined && carriedBy(deps, found.proxy, found.asked.url) === undefined) {
        throw new (page.DOMException ?? DOMException)('net::ERR_PROXY_CONNECTION_FAILED', 'NetworkError')
      }
      return heardSocket(page, { ...deps, warned }, found.hooks, target, newTarget, found.asked)
    },
    get (target, key, receiver) {
      return key === HEARS ? hears : Reflect.get(target, key, receiver) as unknown
    }
  })
}
