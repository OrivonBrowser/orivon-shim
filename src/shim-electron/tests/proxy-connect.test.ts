// A connection through each kind of proxy, over the shim's own `net` and `tls`, against proxies on loopback. The
// names asked for exist nowhere: what reaches the target does so because the proxy was given the name and nothing
// here looked it up, which the lookups counted show.

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as netModule from '../../shim/net/net.js'
import * as tlsModule from '../../shim/net/tls.js'
import { CA } from '../../shim/tls-engine/tests/fixtures/certs.js'
import { openTunnel, type Credentials, type ProxyAuth, type ProxyLayer, type ProxySocket } from '../proxy-connect.js'
import type { ProxyScheme } from '../proxy-rules.js'
import { closeAll, grantedConnect, grantedConnectSecure, httpProxy, socks4Proxy, socks5Proxy, type FakeProxy } from './support/fake-proxies.js'

const dials: string[] = []
const lookups: string[] = []
let granted: string[] = []
let targetPort = 0
let close = (): void => {}

const layer: ProxyLayer = {
  net: netModule as never,
  tls: tlsModule as never,
  dns: { lookup: (host, _options, callback) => { lookups.push(host); callback(null, '127.0.0.1') } }
}

beforeAll(async () => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: grantedConnect(() => granted, dials), connectSecure: grantedConnectSecure(() => granted, dials) } }
  tlsModule.setDefaultCACertificates([CA])
  const target = createServer((request, response) => { response.setHeader('content-type', 'text/plain'); response.end(`target saw ${String(request.url)}`) })
  await new Promise<void>((resolve) => { target.listen(0, '127.0.0.1', resolve) })
  targetPort = (target.address() as AddressInfo).port
  close = () => { target.closeAllConnections(); target.close() }
})
afterAll(() => { close(); delete (globalThis as { orivon?: unknown }).orivon })
afterEach(async () => { await closeAll(); dials.length = 0; lookups.length = 0 })

interface Asked { auth: ProxyAuth, challenges: unknown[], kept: Array<Credentials | undefined> }
function auth (...answers: Array<Credentials | undefined>): Asked {
  const challenges: unknown[] = []
  const kept: Array<Credentials | undefined> = []
  let known: Credentials | undefined
  return { challenges, kept, auth: { known: () => known, ask: async (challenge) => { challenges.push(challenge); return answers.shift() }, keep: (given) => { known = given; kept.push(given) } } }
}

async function through (proxy: FakeProxy, scheme: ProxyScheme, asked: Asked = auth(), host = 'target.invalid'): Promise<string> {
  granted = [`127.0.0.1:${String(proxy.port)}`, `localhost:${String(proxy.port)}`]
  const socket = await openTunnel({ scheme, host: scheme === 'https' ? 'localhost' : '127.0.0.1', port: proxy.port }, host, targetPort, { layer, auth: asked.auth, userAgent: 'agent/1' }) as ProxySocket & { setEncoding: (name: string) => void }
  return await new Promise((resolve) => {
    let got = ''
    socket.on('data', (chunk: Uint8Array) => { got += Buffer.from(chunk).toString(); if (got.includes('target saw')) { socket.destroy(); resolve(got) } })
    socket.write(`GET /through HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
  })
}

describe('openTunnel', () => {
  it.each<[string, ProxyScheme, () => Promise<FakeProxy>]>([
    ['an HTTP proxy', 'http', async () => await httpProxy()],
    ['an HTTPS proxy', 'https', async () => await httpProxy({ secure: true })],
    ['a SOCKS5 proxy', 'socks5', async () => await socks5Proxy()]
  ])('reaches the target through %s by its name, looking no name up', async (_name, scheme, make) => {
    const proxy = await make()
    await expect(through(proxy, scheme)).resolves.toContain('target saw /through')
    expect(proxy.targets).toEqual([`target.invalid:${String(targetPort)}`])
    expect(lookups).toEqual([])
    expect(dials.every((dial) => dial.endsWith(`:${String(proxy.port)}`))).toBe(true)
  })

  it('looks the name up first for SOCKS4, which carries an address only', async () => {
    const proxy = await socks4Proxy()
    await expect(through(proxy, 'socks4')).resolves.toContain('target saw /through')
    expect(lookups).toEqual(['target.invalid'])
    expect(proxy.targets).toEqual([`127.0.0.1:${String(targetPort)}`])
  })

  it.each<[string, ProxyScheme, () => Promise<FakeProxy>]>([
    ['an HTTP proxy', 'http', async () => await httpProxy({ login: { username: 'me', password: 'pa ss' } })],
    ['a SOCKS5 proxy', 'socks5', async () => await socks5Proxy({ login: { username: 'me', password: 'pa ss' } })]
  ])('asks for a password where %s wants one, again after a wrong one, and keeps the accepted one', async (_name, scheme, make) => {
    const proxy = await make()
    const asked = auth({ username: 'me', password: 'no' }, { username: 'me', password: 'pa ss' })
    await expect(through(proxy, scheme, asked)).resolves.toContain('target saw')
    expect(asked.challenges).toHaveLength(2)
    expect(asked.challenges[0]).toEqual({ isProxy: true, scheme: 'basic', host: '127.0.0.1', port: proxy.port, realm: scheme === 'http' ? 'test proxy' : '' })
    expect(asked.kept.at(-1)).toEqual({ username: 'me', password: 'pa ss' })
  })

  it.each<[string, ProxyScheme, () => Promise<FakeProxy>, string]>([
    ['an HTTP proxy', 'http', async () => await httpProxy({ login: { username: 'me', password: 'x' } }), 'net::ERR_TUNNEL_CONNECTION_FAILED'],
    ['a SOCKS5 proxy', 'socks5', async () => await socks5Proxy({ login: { username: 'me', password: 'x' } }), 'net::ERR_SOCKS_CONNECTION_FAILED'],
    ['an HTTP proxy wanting Digest', 'http', async () => await httpProxy({ login: { username: 'me', password: 'x' }, scheme: 'Digest' }), 'net::ERR_PROXY_AUTH_UNSUPPORTED'],
    ['a SOCKS5 proxy that cannot reach the host', 'socks5', async () => await socks5Proxy({ reply: 4 }), 'net::ERR_SOCKS_CONNECTION_HOST_UNREACHABLE'],
    ['a SOCKS5 proxy that refuses', 'socks5', async () => await socks5Proxy({ reply: 2 }), 'net::ERR_SOCKS_CONNECTION_FAILED']
  ])('fails as Chromium names it for %s when no password is given', async (_name, scheme, make, error) => {
    const proxy = await make()
    await expect(through(proxy, scheme, auth(undefined))).rejects.toMatchObject({ netError: error, message: error })
  })

  it.each<[string, ProxyScheme, () => Promise<FakeProxy>]>([
    ['an HTTP proxy', 'http', async () => await httpProxy({ login: { username: 'me', password: 'pa ss' } })],
    ['a SOCKS5 proxy', 'socks5', async () => await socks5Proxy({ login: { username: 'me', password: 'pa ss' } })]
  ])('holds no connection to %s that could fail while the app is asked for its password', async (_name, scheme, make) => {
    const proxy = await make()
    granted = [`127.0.0.1:${String(proxy.port)}`]
    const sockets: Array<{ destroyed?: boolean }> = []
    const counted: ProxyLayer = { ...layer, net: { ...layer.net, connect: ((options: never) => { const socket = (layer.net.connect as (o: never) => { destroyed?: boolean })(options); sockets.push(socket); return socket }) as never } }
    const open: boolean[] = []
    const asked = auth({ username: 'me', password: 'pa ss' })
    const ask: ProxyAuth['ask'] = async (challenge) => { open.push(sockets.some((socket) => socket.destroyed !== true)); return await asked.auth.ask(challenge) }
    const socket = await openTunnel({ scheme, host: '127.0.0.1', port: proxy.port }, 'target.invalid', targetPort, { layer: counted, auth: { ...asked.auth, ask }, userAgent: '' })
    socket.destroy()
    expect(open).toEqual([false])
  })

  it('cannot reach a proxy the site has no permission for, and says so with the refusal as its cause', async () => {
    granted = []
    const failed = await openTunnel({ scheme: 'socks5', host: '127.0.0.1', port: 9 }, 'target.invalid', 80, { layer, auth: auth().auth, userAgent: '' }).catch((error: unknown) => error) as Error & { netError: string, cause: { code: string } }
    expect([failed.netError, failed.cause.code]).toEqual(['net::ERR_PROXY_CONNECTION_FAILED', 'EACCES'])
    expect(lookups).toEqual([])
  })
})
