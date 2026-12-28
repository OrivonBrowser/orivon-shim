// `session.setProxy` over the shim's own `http`, `https`, `net` and `tls`, against proxies and a target on loopback.
// The site may reach only what each test grants: where that is the proxy alone, a request that arrives at the target
// went through it. `target.invalid` resolves nowhere, and every lookup of the realm's `dns` is counted.

import { watchShown } from '../proxy-shown.js'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as httpModule from '../../shim/http/http.js'
import * as httpsModule from '../../shim/http/https.js'
import * as netModule from '../../shim/net/net.js'
import * as tlsModule from '../../shim/net/tls.js'
import { CA, SERVER_CERT, SERVER_KEY } from '../../shim/tls-engine/tests/fixtures/certs.js'
import type { ElectronModule } from '../runtime.js'
import { closeAll, grantedConnect, grantedConnectSecure, httpProxy, socks5Proxy, type FakeProxy } from './support/fake-proxies.js'
import { realPage } from './support/real-page.js'

// @ts-expect-error -- the stream polyfill a page's Node layer has, which ships no types
import * as stream from 'readable-stream'

const SITE = 'http://site.test'
const dials: string[] = []
const lookups: string[] = []
const seen: string[] = []
let granted: string[] = []
let port = 0
let securePort = 0
const servers: Server[] = []

beforeAll(async () => {
  tlsModule.setDefaultCACertificates([CA])
  const answer = (request: IncomingMessage, response: ServerResponse): void => {
    seen.push(String(request.url))
    response.setHeader('content-type', 'text/plain')
    response.end(`target saw ${String(request.url)}`)
  }
  const plain = createServer(answer)
  const secure = createHttpsServer({ key: SERVER_KEY, cert: SERVER_CERT }, answer)
  for (const server of [plain, secure as unknown as Server]) {
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    servers.push(server)
  }
  port = (plain.address() as AddressInfo).port
  securePort = (secure.address() as AddressInfo).port
})
afterAll(() => { for (const server of servers) { server.closeAllConnections(); server.close() } })
beforeEach(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: grantedConnect(() => granted, dials), connectSecure: grantedConnectSecure(() => granted, dials) } }
})
afterEach(async () => {
  await closeAll()
  delete (globalThis as { orivon?: unknown }).orivon
  dials.length = 0
  lookups.length = 0
  seen.length = 0
  vi.unstubAllGlobals()
})

interface App { readonly page: { fetch?: (url: string) => Promise<Response> }, readonly electron: ElectronModule, readonly session: any, readonly app: any, readonly own: ReturnType<typeof vi.fn> }

function app (): App {
  const own = vi.fn(async () => new Response('from the browser'))
  const { electron, global } = realPage({ fetch: own as never, location: new URL(`${SITE}/index.html`) as unknown as Location })
  const dns = { lookup: (host: string, _options: unknown, callback: (error: Error | null, address: string) => void) => { lookups.push(host); callback(null, '127.0.0.1') } }
  const modules: Record<string, unknown> = { http: httpModule, https: httpsModule, net: netModule, tls: tlsModule, dns, stream, buffer: { Buffer } }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { page: global as App['page'], electron, session: (electron.session as any).defaultSession, app: electron.app, own }
}

/** Grants the site the proxies alone. */
const only = (...proxies: FakeProxy[]): void => { granted = proxies.flatMap((proxy) => [`127.0.0.1:${String(proxy.port)}`, `localhost:${String(proxy.port)}`]) }
const text = async (answer: Promise<Response>): Promise<string> => await (await answer).text()
const failure = async (answer: Promise<unknown>): Promise<{ net?: string, code?: string, message: string }> => await answer.then(() => ({ message: 'it succeeded' }), (error: any) => ({ net: error.cause?.netError, code: error.cause?.cause?.code, message: String(error.message) }))

describe('a session with a proxy', () => {
  it('sends net.fetch to an http address through an HTTP proxy, the name not looked up and the site\'s files not sent', async () => {
    const proxy = await httpProxy()
    const { electron, session, own } = app()
    only(proxy)
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}` })
    const net = electron.net as { fetch: (url: string) => Promise<Response> }
    await expect(text(net.fetch(`http://target.invalid:${String(port)}/a`))).resolves.toBe('target saw /a')
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/b`))).resolves.toBe('target saw /b')
    expect(proxy.heads[0]).toContain(`GET http://target.invalid:${String(port)}/a`)
    await expect(text(net.fetch(`${SITE}/own.json`))).resolves.toBe('from the browser')
    expect([own.mock.calls.length, lookups, dials.every((dial) => dial === `127.0.0.1:${String(proxy.port)}`)]).toEqual([1, [], true])
  })

  it('tunnels https through it and checks the target\'s name, keeping the connection until the session closes it', async () => {
    const proxy = await httpProxy()
    const { session } = app()
    only(proxy)
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}`, proxyBypassRules: '<-loopback>' })
    const address = `https://localhost:${String(securePort)}`
    await expect(text(session.fetch(`${address}/one`))).resolves.toBe('target saw /one')
    await expect(text(session.fetch(`${address}/two`))).resolves.toBe('target saw /two')
    expect(proxy.targets).toEqual([`localhost:${String(securePort)}`])
    await session.closeAllConnections()
    await expect(text(session.fetch(`${address}/three`))).resolves.toBe('target saw /three')
    expect(proxy.targets).toHaveLength(2)
    // The certificate is localhost's, so another name is refused and the target hears nothing.
    seen.length = 0
    await expect(failure(session.fetch(`https://wrong.invalid:${String(securePort)}/x`))).resolves.toMatchObject({ message: 'fetch failed' })
    expect([seen, lookups]).toEqual([[], []])
  })

  it('sends through SOCKS5 and an HTTPS proxy by the target\'s name', async () => {
    const socks = await socks5Proxy()
    const secure = await httpProxy({ secure: true })
    const { session } = app()
    only(socks, secure)
    await session.setProxy({ proxyRules: `socks5://127.0.0.1:${String(socks.port)}` })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/s`))).resolves.toBe('target saw /s')
    await session.setProxy({ proxyRules: `https://localhost:${String(secure.port)}` })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/t`))).resolves.toBe('target saw /t')
    expect([socks.targets, secure.targets, lookups]).toEqual([[`target.invalid:${String(port)}`], [`target.invalid:${String(port)}`], []])
  })

  it('goes on to the next proxy of the list, and straight only where the list or a bypass rule says so', async () => {
    const proxy = await httpProxy()
    const { session } = app()
    only(proxy)
    await session.setProxy({ proxyRules: `socks5://127.0.0.1:1,127.0.0.1:${String(proxy.port)}` })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/next`))).resolves.toBe('target saw /next')
    granted = [`target.invalid:${String(port)}`]
    await session.setProxy({ proxyRules: '127.0.0.1:1,direct://' })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/direct`))).resolves.toBe('target saw /direct')
    await session.setProxy({ proxyRules: '127.0.0.1:1', proxyBypassRules: '*.invalid' })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/bypassed`))).resolves.toBe('target saw /bypassed')
  })

  it('takes the page\'s own fetch of another origin too, under the browser\'s CORS rule, the browser sending nothing', async () => {
    const proxy = await httpProxy()
    const { session, page, own } = app()
    only(proxy)
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}` })
    // The target allows no origin, so the page may not read the answer it asked for.
    await expect(page.fetch!(`http://target.invalid:${String(port)}/page`)).rejects.toThrow('Failed to fetch')
    expect([seen, proxy.targets, own.mock.calls.length, lookups]).toEqual([['/page'], [`target.invalid:${String(port)}`], 0, []])
  })

  it('fails closed where no proxy can be reached: ERR_PROXY_CONNECTION_FAILED with the refusal as its cause', async () => {
    const { electron, session } = app()
    // The site may reach the target, and not the proxy.
    granted = [`target.invalid:${String(port)}`]
    await session.setProxy({ proxyRules: '127.0.0.1:1' })
    await expect(failure(session.fetch(`http://target.invalid:${String(port)}/no`))).resolves.toEqual({ net: 'net::ERR_PROXY_CONNECTION_FAILED', code: 'EACCES', message: 'fetch failed' })
    const failed = await new Promise<Error>((resolve) => {
      const request = (electron.net as any).request(`http://target.invalid:${String(port)}/no`)
      request.on('error', resolve)
      request.end()
    })
    expect(failed.message).toBe('net::ERR_PROXY_CONNECTION_FAILED')
    expect([seen, lookups, dials.includes(`target.invalid:${String(port)}`)]).toEqual([[], [], false])
  })

  it('leaves the ordinary route again for direct, and leaves every other session on it', async () => {
    const proxy = await httpProxy()
    const { electron, session, app: electronApp } = app()
    granted = [`127.0.0.1:${String(proxy.port)}`, `target.invalid:${String(port)}`]
    await electronApp.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}` })
    await expect(electronApp.resolveProxy('http://target.invalid/')).resolves.toBe(`PROXY 127.0.0.1:${String(proxy.port)}`)
    await expect(session.resolveProxy('http://localhost/')).resolves.toBe('DIRECT')
    const other = (electron.session as any).fromPartition('other')
    await expect(other.resolveProxy('http://target.invalid/')).resolves.toBe('DIRECT')
    await expect(text(other.fetch(`http://target.invalid:${String(port)}/o`))).resolves.toBe('target saw /o')
    await session.setProxy({ mode: 'system' })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/d`))).resolves.toBe('target saw /d')
    expect(proxy.targets).toEqual([])
  })
})

describe('the command line\'s proxy switches', () => {
  it('give every session its proxy from the start, until setProxy gives it another', async () => {
    const proxy = await httpProxy()
    const { electron, session, app: electronApp } = app()
    only(proxy)
    electronApp.commandLine.appendSwitch('proxy-server', `127.0.0.1:${String(proxy.port)}`)
    await electronApp.whenReady()
    const through = `PROXY 127.0.0.1:${String(proxy.port)}`
    await expect(session.resolveProxy('http://target.invalid/')).resolves.toBe(through)
    await expect((electron.session as any).fromPartition('later').resolveProxy('http://target.invalid/')).resolves.toBe(through)
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/switch`))).resolves.toBe('target saw /switch')
    expect([proxy.targets.length, lookups]).toEqual([1, []])
    await session.setProxy({ mode: 'direct' })
    await expect(session.resolveProxy('http://target.invalid/')).resolves.toBe('DIRECT')
  })

  it('warn by name for a switch that restricts traffic and has no effect here', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    app().app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('host-resolver-rules'))
    warned.mockRestore()
  })
})

describe('rules that give no proxy to use', () => {
  it('are refused by setProxy, and the session keeps the proxy it had', async () => {
    const proxy = await httpProxy()
    const { session } = app()
    only(proxy)
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}` })
    await expect(session.setProxy({ proxyRules: 'http://alice:hunter2@127.0.0.1:1' }))
      .rejects.toThrow("from '127.0.0.1:1' (its user name and password left out) in proxyRules")
    await expect(session.setProxy({ proxyRules: 'https=quic://x;http=127.0.0.1:1' })).rejects.toThrow('The proxy is as it was.')
    await expect(session.resolveProxy('http://target.invalid/')).resolves.toBe(`PROXY 127.0.0.1:${String(proxy.port)}`)
  })
})

describe('a proxy that wants a password', () => {
  const login = { username: 'me', password: 's3cret-word' }

  it('asks the app\'s login with Electron\'s arguments, once, for a request and for a tunnel', async () => {
    const proxy = await httpProxy({ login })
    const { session, app: electronApp } = app()
    only(proxy)
    const asked: unknown[] = []
    electronApp.on('login', (event: { preventDefault: () => void }, _contents: unknown, details: unknown, authInfo: unknown, callback: (user: string, password: string) => void) => {
      asked.push([details, authInfo])
      event.preventDefault()
      callback(login.username, login.password)
    })
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}`, proxyBypassRules: '<-loopback>' })
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/p`))).resolves.toBe('target saw /p')
    await expect(text(session.fetch(`https://localhost:${String(securePort)}/q`))).resolves.toBe('target saw /q')
    expect(asked).toEqual([[{ url: `http://target.invalid:${String(port)}/p`, pid: 0 }, { isProxy: true, scheme: 'basic', host: '127.0.0.1', port: proxy.port, realm: 'test proxy' }]])
  })

  it('answers the 407 where nobody gives one, and a tunnel fails, neither saying the password', async () => {
    const proxy = await httpProxy({ login })
    const { session, app: electronApp } = app()
    only(proxy)
    // A listener that does not call preventDefault cancels, as in Electron.
    electronApp.on('login', (_event: unknown, _contents: unknown, _details: unknown, _info: unknown, callback: (user: string, password: string) => void) => { callback(login.username, login.password) })
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}`, proxyBypassRules: '<-loopback>' })
    const answer = await session.fetch(`http://target.invalid:${String(port)}/p`) as Response
    expect([answer.status, await answer.text()]).toEqual([407, 'proxy wants a password'])
    const failed = await failure(session.fetch(`https://localhost:${String(securePort)}/q`))
    expect(failed).toMatchObject({ net: 'net::ERR_TUNNEL_CONNECTION_FAILED' })
    expect(JSON.stringify(failed)).not.toContain(login.password)
    expect(seen).toEqual([])
  })

  it('asks the login listener of a net.request of its own', async () => {
    const proxy = await httpProxy({ login })
    const { electron, session, app: electronApp } = app()
    only(proxy)
    const appAsked = vi.fn()
    electronApp.on('login', appAsked)
    await session.setProxy({ proxyRules: `127.0.0.1:${String(proxy.port)}` })
    const status = await new Promise<number>((resolve, reject) => {
      const request = (electron.net as any).request(`http://target.invalid:${String(port)}/r`)
      request.on('login', (info: { isProxy: boolean }, callback: (user: string, password: string) => void) => { if (info.isProxy) callback(login.username, login.password) })
      request.on('response', (response: { statusCode: number }) => { resolve(response.statusCode) })
      request.on('error', reject)
      request.end()
    })
    expect([status, appAsked.mock.calls.length, seen]).toEqual([200, 0, ['/r']])
  })
})

describe('a PAC script', () => {
  const pac = (script: string): string => `data:application/x-ns-proxy-autoconfig,${encodeURIComponent(script)}`

  it('is run with the standard functions, a name looked up and the script run again', async () => {
    const proxy = await httpProxy()
    const { session } = app()
    only(proxy)
    await session.setProxy({ pacScript: pac(`function FindProxyForURL (url, host) {
      if (isPlainHostName(host)) return 'DIRECT'
      try { if (isInNet(dnsResolve('lookup.invalid'), '127.0.0.0', '255.0.0.0') && shExpMatch(url, '*target*')) return 'PROXY 127.0.0.1:${String(proxy.port)}' } catch (error) { return 'DIRECT' }
      return 'DIRECT'
    }`) })
    await expect(session.resolveProxy(`http://target.invalid:${String(port)}/`)).resolves.toBe(`PROXY 127.0.0.1:${String(proxy.port)}`)
    await expect(session.resolveProxy('http://intranet/')).resolves.toBe('DIRECT')
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/pac`))).resolves.toBe('target saw /pac')
    expect(lookups).toEqual(['lookup.invalid'])
  })

  it('that cannot be had fails the request rather than sending it straight', async () => {
    const { session } = app()
    granted = [`target.invalid:${String(port)}`]
    await session.setProxy({ pacScript: 'http://scripts.invalid/proxy.pac' })
    await expect(failure(session.fetch(`http://target.invalid:${String(port)}/no`))).resolves.toMatchObject({ net: 'net::ERR_PROXY_CONNECTION_FAILED' })
    expect(seen).toEqual([])
  })

  it('runs where the page may not evaluate text, since the page never does', async () => {
    const { session } = app()
    vi.stubGlobal('Function', function () { throw new EvalError('blocked') })
    await session.setProxy({ pacScript: pac("function FindProxyForURL () { return 'PROXY 127.0.0.1:8' }") })
    await expect(session.resolveProxy('http://target.invalid/')).resolves.toBe('PROXY 127.0.0.1:8')
  })

  it('detected: nothing answering wpad leaves the ordinary route', async () => {
    const { session } = app()
    granted = [`target.invalid:${String(port)}`]
    await session.setProxy({ mode: 'auto_detect' })
    await expect(session.resolveProxy('http://target.invalid/')).resolves.toBe('DIRECT')
    await expect(text(session.fetch(`http://target.invalid:${String(port)}/w`))).resolves.toBe('target saw /w')
    expect(dials[0]).toBe('wpad:80')
  })

  it('asks every shown page again when the configuration is read again, as when a proxy is set', async () => {
    const { session } = app()
    await session.setProxy({ mode: 'auto_detect' })
    const asked = vi.fn()
    watchShown(session, asked)
    await session.forceReloadProxyConfig()
    expect(asked).toHaveBeenCalledOnce()
  })
})
