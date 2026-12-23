// A page's `new WebSocket` under `session.webRequest` (`web-request.ts`). Once a listener's filter could take a
// WebSocket, the page's constructor is wrapped; a socket whose address a listener takes is asked about, and any other
// is the browser's. The order and the answers are Electron's (`ProxyingWebSocket`): `onBeforeRequest` (`cancel` only:
// Electron ignores a WebSocket's `redirectURL`), `onBeforeSendHeaders`, `onSendHeaders`, `onHeadersReceived`,
// `onResponseStarted`, then `onCompleted` with `net::ERR_WS_UPGRADE` once it opens, or `onErrorOccurred`.
//
// Who carries the socket depends on what listens. Where nothing reads or changes headers it is the browser's own, which
// needs no permission of the site's beyond what it had. Where `onBeforeSendHeaders`, `onSendHeaders` or
// `onHeadersReceived` takes the address, it is the shim's `http.WebSocket` over `orivon.net`, under the site's network
// permission, which sends what the listeners leave and tells them the server's answer. The listeners are asked for
// headers once its connection is made, so a host the site has no permission for is known before any of them is: that
// socket is the browser's after all, as an element of such a host loads as the browser loads it, with one warning.

import { DISCONNECTED, HEARS, emulationOf } from './net-emulation.js'
import type { PageContents, PageNetwork } from './page-requests.js'
import { createFacade, type Facade, type SocketRealm } from './socket-facade.js'
import type { AnswerHead, HookEvent, Outgoing, RequestHooks } from './web-request.js'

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
  const headers: Record<string, string[]> = {}
  for (let at = 0; at + 1 < raw.length; at += 2) (headers[(raw[at] ?? '').toLowerCase()] ??= []).push(raw[at + 1] ?? '')
  return Object.fromEntries(Object.entries(headers).map(([name, values]) => [name, values.join(', ')]))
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

/** The socket the page holds for `asked`, opened once the listeners have answered. */
function heardSocket (realm: PageRealm, deps: SocketHooksDeps, hooks: RequestHooks, underlying: Function, newTarget: Function, asked: Asked): object {
  const controller = new AbortController()
  const trip = hooks.trip({ resourceType: 'webSocket', webContents: deps.contents, initiatorOrigin: deps.origin }, controller.signal)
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
    follow(Reflect.construct(underlying, asked.protocols.length === 0 ? [asked.url.href] : [asked.url.href, asked.protocols]) as WebSocket)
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

  const open = async (): Promise<void> => {
    if (await trip?.beforeRequest(outgoing) === 'cancel') { refuse('net::ERR_BLOCKED_BY_CLIENT'); return }
    if (emulationOf(deps.contents.session)?.offline === true) { refuse(DISCONNECTED); return }
    const Own = (deps.network.node()?.http as { WebSocket?: new (url: string, options: object) => WebSocket } | undefined)?.WebSocket
    if (trip === undefined || Own === undefined || !hooks.matches(asked.url, 'webSocket', HEADER_EVENTS)) {
      browsers()
      return
    }
    // The session's cookies are kept by the address the web page of the same host has.
    const cookieUrl = asked.url.href.replace(/^ws/, 'http')
    let inner: WebSocket | undefined
    let connected = false
    const sending = async (): Promise<Record<string, string> | null> => {
      connected = true
      follow(inner!)
      const headers = await trip.beforeSendHeaders(outgoing, await handshake(realm, deps, asked, cookieUrl))
      if (headers === 'cancel') { errored('net::ERR_BLOCKED_BY_CLIENT'); return null }
      trip.sendHeaders(outgoing, headers)
      return Object.fromEntries(headers)
    }
    const answered = async (answer: { statusCode: number, statusMessage: string, httpVersion: string, rawHeaders: readonly string[] }): Promise<Record<string, string> | null> => {
      const given = await trip.headersReceived(outgoing, { status: answer.statusCode, statusText: answer.statusMessage, httpVersion: answer.httpVersion, raw: answer.rawHeaders })
      if (given === 'cancel') { errored('net::ERR_BLOCKED_BY_CLIENT'); return null }
      head = given
      await deps.network.cookies()?.keep(cookieUrl, setCookies(given.raw))
      return headerRecord(given.raw)
    }
    inner = new Own(asked.url.href, { protocols: asked.protocols, [HANDSHAKE]: { exact: true, sending, answered } })
    dialing = inner
    release = deps.network.connections?.()?.open(() => { inner?.close() })
    // Until the connection is made, nothing of the shim's socket is told to the page: a refusal of the site's permission leaves it to the browser.
    inner.addEventListener('error', (event) => {
      if (connected || controller.signal.aborted) return
      release?.()
      if ((event as { error?: { cause?: { code?: unknown } } }).error?.cause?.code !== 'EACCES') { refuse('net::ERR_FAILED'); return }
      warnUnchanged()
      browsers()
    })
  }
  void open().catch(() => { refuse('net::ERR_FAILED') })
  return facade.socket
}

/** Has `realm`'s `WebSocket` ask the hooks of the page's session, once some listener could take a socket. Safe to call again. */
export function installSocketHooks (realm: object, deps: SocketHooksDeps): void {
  const page = realm as PageRealm
  const Native = page.WebSocket as (Function & { [HEARS]?: unknown }) | undefined
  if (typeof Native !== 'function' || Native[HEARS] !== undefined || deps.hooks()?.hearsSockets() !== true) return
  const taken = (args: readonly unknown[]): { readonly asked: Asked, readonly hooks: RequestHooks } | undefined => {
    const hooks = deps.hooks()
    const asked = hooks === undefined ? undefined : read(page, args)
    return hooks !== undefined && asked !== undefined && hooks.matches(asked.url, 'webSocket') ? { asked, hooks } : undefined
  }
  const hears = (address: unknown): boolean => taken([address]) !== undefined
  const warned = new Set<string>()
  page.WebSocket = new Proxy(Native, {
    construct (target, args: unknown[], newTarget: Function) {
      const found = taken(args)
      if (found === undefined) return Reflect.construct(target, args, newTarget) as object
      return heardSocket(page, { ...deps, warned }, found.hooks, target, newTarget, found.asked)
    },
    get (target, key, receiver) {
      return key === HEARS ? hears : Reflect.get(target, key, receiver) as unknown
    }
  })
}
