// A page's `new WebSocket` in a session with a proxy (`socket-hooks.ts`), against proxies and servers on loopback.
// The page's own WebSocket is Node's and each one made of it is counted: where the proxy covers the address, none is.
// `target.invalid` resolves nowhere, so what arrives for it came through the proxy.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as httpModule from '../../shim/http/http.js'
import * as httpsModule from '../../shim/http/https.js'
import * as netModule from '../../shim/net/net.js'
import * as tlsModule from '../../shim/net/tls.js'
import { CA } from '../../shim/tls-engine/tests/fixtures/certs.js'
import type { RealmGlobal } from '../seams.js'
import { echoServer, type Echo } from './support/echo-server.js'
import { closeAll, grantedConnect, grantedConnectSecure, httpProxy, type FakeProxy } from './support/fake-proxies.js'
import { realPage } from './support/real-page.js'

// @ts-expect-error -- the stream polyfill a page's Node layer has, which ships no types
import * as stream from 'readable-stream'

const SITE = 'http://site.test'
let granted: string[] = []
const dials: string[] = []
const servers: Echo[] = []

beforeAll(() => { tlsModule.setDefaultCACertificates([CA]) })
beforeEach(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: grantedConnect(() => granted, dials), connectSecure: grantedConnectSecure(() => granted, dials) } }
})
afterEach(async () => {
  await closeAll()
  await Promise.all(servers.splice(0).map(async (each) => { await each.close() }))
  delete (globalThis as { orivon?: unknown }).orivon
  granted = []
  dials.length = 0
})

async function server (secure = false): Promise<Echo> {
  const made = await echoServer(secure)
  servers.push(made)
  return made
}

type Details = Record<string, any>

function page (): { realm: RealmGlobal & { WebSocket: typeof WebSocket }, session: any, opened: string[] } {
  const opened: string[] = []
  const Native = class WebSocket extends globalThis.WebSocket {
    constructor (url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      opened.push(String(url))
    }
  }
  const { electron, global } = realPage({ WebSocket: Native, location: new URL(`${SITE}/index.html`) as unknown as Location } as Partial<RealmGlobal>)
  const dns = { lookup: (_host: string, _options: unknown, callback: (error: Error | null, address: string) => void) => { callback(null, '127.0.0.1') } }
  const modules: Record<string, unknown> = { http: httpModule, https: httpsModule, net: netModule, tls: tlsModule, dns, stream, buffer: { Buffer } }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { realm: global as ReturnType<typeof page>['realm'], session: (electron.session as any).defaultSession, opened }
}

const through = async (session: any, proxy: FakeProxy, more: object = {}): Promise<void> => {
  await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}`, ...more })
}

/** The events of `socket`, resolved once it closes. A message is answered by closing the socket. */
async function talk (socket: WebSocket): Promise<string[]> {
  const told: string[] = []
  return await new Promise((resolve) => {
    socket.onopen = () => { told.push('open'); socket.send('hi') }
    socket.onmessage = (event) => { told.push(`message ${String(event.data)}`); socket.close(1000, 'done') }
    socket.onerror = () => { told.push('error') }
    socket.onclose = (event) => { told.push(`close ${String(event.code)}`); resolve(told) }
  })
}
const CARRIED = ['open', 'message hi', 'close 1000']
const FAILED = ['error', 'close 1006']

const LISTENERS = {
  none: [] as string[],
  observing: ['onBeforeRequest', 'onResponseStarted', 'onCompleted', 'onErrorOccurred'],
  changing: ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onCompleted', 'onErrorOccurred']
}

function listen (session: any, kind: keyof typeof LISTENERS): Array<[string, Details]> {
  const heard: Array<[string, Details]> = []
  for (const event of LISTENERS[kind]) {
    session.webRequest[event]((details: Details, callback?: (answer: object) => void) => {
      heard.push([event, details])
      callback?.(event === 'onBeforeSendHeaders' ? { requestHeaders: { ...details.requestHeaders, 'X-Added': 'yes' } } : {})
    })
  }
  return heard
}

const cases = (['covers', 'bypasses', 'none'] as const).flatMap((proxy) =>
  (['none', 'observing', 'changing'] as const).flatMap((listener) => [true, false].map((permitted) => ({ proxy, listener, permitted }))))

describe('a WebSocket of a session with a proxy, or none', () => {
  it.each(cases)('proxy $proxy it, listeners $listener, permission $permitted', async ({ proxy: rule, listener, permitted }) => {
    const echo = await server()
    const proxy = await httpProxy()
    const { realm, session, opened } = page()
    const covered = rule === 'covers'
    // A covered address needs the permission for the proxy, any other for its own host.
    if (permitted) granted = [`127.0.0.1:${String(covered ? proxy.port : echo.port)}`]
    const heard = listen(session, listener)
    // This computer's addresses are bypassed by every proxy's rules.
    if (rule !== 'none') await through(session, proxy)
    const address = covered ? `ws://target.invalid:${String(echo.port)}/a` : `${echo.url}/a`
    const told = await talk(new realm.WebSocket(address))
    const shims = covered ? permitted : listener === 'changing' && permitted
    expect(told).toEqual(covered && !permitted ? FAILED : CARRIED)
    expect(opened).toEqual(covered || shims ? [] : [address])
    expect(proxy.targets).toEqual(covered && permitted ? [`target.invalid:${String(echo.port)}`] : [])
    expect(echo.seen[0]?.['x-added']).toBe(shims && listener === 'changing' ? 'yes' : undefined)
    if (listener !== 'none') {
      const last = heard.filter(([event]) => event === (covered && !permitted ? 'onErrorOccurred' : 'onCompleted'))
      expect(last.map(([, details]) => details.error)).toEqual([covered && !permitted ? 'net::ERR_PROXY_CONNECTION_FAILED' : 'net::ERR_WS_UPGRADE'])
    }
  })

  it('carries the session\'s cookies, the page\'s origin and the browser\'s name through the proxy, and keeps what the answer sets', async () => {
    const echo = await server()
    const proxy = await httpProxy()
    const { realm, session } = page()
    granted = [`127.0.0.1:${String(proxy.port)}`]
    await through(session, proxy)
    const address = `http://target.invalid:${String(echo.port)}`
    await session.cookies.set({ url: address, name: 'mine', value: '1' })
    const socket = new realm.WebSocket(address.replace('http', 'ws'), 'chat')
    expect(socket).toBeInstanceOf(realm.WebSocket)
    expect(await talk(socket)).toEqual(CARRIED)
    expect(echo.seen[0]).toMatchObject({ cookie: 'mine=1', origin: SITE, 'sec-websocket-protocol': 'chat' })
    expect((await session.cookies.get({ url: address, name: 'kept' })).map((cookie: { value: string }) => cookie.value)).toEqual(['yes'])
  })

  it('tunnels wss through it and checks the server\'s own name', async () => {
    const echo = await server(true)
    const proxy = await httpProxy()
    const { realm, session, opened } = page()
    granted = [`127.0.0.1:${String(proxy.port)}`]
    listen(session, 'changing')
    await through(session, proxy, { proxyBypassRules: '<-loopback>' })
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(CARRIED)
    expect(await talk(new realm.WebSocket(`wss://wrong.invalid:${String(echo.port)}`))).toEqual(FAILED)
    expect([proxy.targets.length, echo.seen.length, opened]).toEqual([2, 1, []])
  })

  it('covers a socket whose proxy is set while onBeforeRequest is deciding', async () => {
    const echo = await server()
    const proxy = await httpProxy()
    const { realm, session, opened } = page()
    granted = [`127.0.0.1:${String(proxy.port)}`]
    let answer: ((given: object) => void) | undefined
    const asked = new Promise<void>((resolve) => {
      session.webRequest.onBeforeRequest((_details: unknown, callback: (given: object) => void) => { answer = callback; resolve() })
    })
    const told = talk(new realm.WebSocket(`ws://target.invalid:${String(echo.port)}`))
    await asked
    await through(session, proxy)
    answer!({})
    expect([await told, opened, proxy.targets.length]).toEqual([CARRIED, [], 1])
  })

  it('leaves to the browser an address a PAC script sends straight', async () => {
    const echo = await server()
    const { realm, session, opened } = page()
    const address = `ws://localhost.localdomain:${String(echo.port)}`
    await session.setProxy({ pacScript: `data:,${encodeURIComponent('function FindProxyForURL () { return "DIRECT" }')}` })
    const socket = new realm.WebSocket(address)
    await talk(socket)
    expect([opened, dials]).toEqual([[`${address}/`], []])
  })

  it('is carried through the proxy while network emulation wraps the constructor too', async () => {
    const echo = await server()
    const proxy = await httpProxy()
    const { realm, session, opened } = page()
    granted = [`127.0.0.1:${String(proxy.port)}`]
    session.enableNetworkEmulation({ offline: false })
    await through(session, proxy)
    const address = `ws://target.invalid:${String(echo.port)}`
    expect(await talk(new realm.WebSocket(address))).toEqual(CARRIED)
    session.enableNetworkEmulation({ offline: true })
    expect(await talk(new realm.WebSocket(address))).toEqual(FAILED)
    expect([opened, proxy.targets.length]).toEqual([[], 1])
  })
})
