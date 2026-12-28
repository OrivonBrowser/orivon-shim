// `https.Agent({ proxyEnv })` and the SNI of an https request on the engine, against Node's own proxy-side and origin
// servers over loopback. `orivon.net.connect` is a real socket; the browser's TLS call is absent, so these run on the
// shim's engine.

import { createServer as createHttpsServer } from 'node:https'
import { connect as netConnect, createServer as createRawServer, type AddressInfo, type Server } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { IncomingMessage } from '../message.js'
import { checkShouldUseProxy, parseProxyConfigFromEnv } from '../proxy.js'

const servers: Server[] = []

beforeEach(() => {
  vi.resetModules()
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: { connect: connectViaRealSocket(), connectSecure: async () => { throw new Error('connectSecure') } }
  } as unknown as Orivon
})

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  delete (globalThis as { orivon?: unknown }).orivon
})

async function listening (server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as AddressInfo).port
}

async function origin (names: Array<string | undefined> = []): Promise<number> {
  const server = createHttpsServer({
    key: certs.SERVER_KEY,
    cert: certs.SERVER_CERT,
    SNICallback: (name, done) => { names.push(name); done(null) }
  }, (request, response) => { response.end(`origin ${encodeURI(String(request.url))}`) })
  return await listening(server)
}

/** A proxy that answers `reply` to the CONNECT, or tunnels to the port asked for when there is none. */
async function proxy (heads: string[], reply?: string): Promise<number> {
  return await listening(createRawServer((client) => {
    client.once('data', (data) => {
      const head = String(data)
      heads.push(head)
      if (reply !== undefined) { client.end(reply); return }
      const port = Number(/^CONNECT [^ ]*:(\d+) /.exec(head)?.[1])
      const upstream = netConnect(port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        client.pipe(upstream).pipe(client)
      })
    })
  }))
}

async function get (options: Record<string, unknown>): Promise<{ body?: string, error?: Error & { code?: string, statusCode?: number } }> {
  const https = await import('../https.js')
  return await new Promise((resolve) => {
    const request = https.get(options, (response: IncomingMessage) => {
      let body = ''
      response.on('data', (chunk: Uint8Array) => { body += String(chunk) })
      response.on('end', () => { resolve({ body }) })
    })
    request.on('error', (error) => { resolve({ error }) })
  })
}

async function proxied (port: number, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
  const https = await import('../https.js')
  return { ...extra, agent: new https.Agent({ proxyEnv: { HTTPS_PROXY: `http://u:p@127.0.0.1:${port}` } } as never) }
}

describe('https.Agent proxyEnv', () => {
  it('tunnels the request through CONNECT, with the request\'s TLS to the origin', async () => {
    const names: Array<string | undefined> = []
    const port = await origin(names)
    const heads: string[] = []
    const through = await proxy(heads)
    const answer = await get(await proxied(through, { host: 'localhost', port, path: '/a', ca: certs.SERVER_CERT, rejectUnauthorized: false }))
    expect(answer).toEqual({ body: 'origin /a' })
    expect(heads).toEqual([`CONNECT localhost:${port} HTTP/1.1\r\nproxy-authorization: Basic dTpw\r\nhost: localhost:${port}\r\n\r\n`])
    expect(names).toEqual(['localhost'])
  })

  it('fails as Node does when the proxy refuses or hangs up, and sends nothing straight out', async () => {
    const refused = await get(await proxied(await proxy([], 'HTTP/1.1 403 Forbidden\r\n\r\n'), { host: 'example.test' }))
    expect([refused.error?.code, refused.error?.statusCode]).toEqual(['ERR_PROXY_TUNNEL', 403])
    expect(refused.error?.message).toMatch(/^Failed to establish tunnel to example\.test:443 via http:\/\/127\.0\.0\.1:\d+: HTTP\/1\.1 403 Forbidden$/)
    const ended = await get(await proxied(await proxy([], ''), { host: 'example.test' }))
    expect([ended.error?.code, ended.error?.message]).toEqual(['ERR_PROXY_TUNNEL', 'Connection to establish proxy tunnel ended unexpectedly'])
  })
})

describe('the text of a proxy error', () => {
  it('never carries the proxy\'s password', () => {
    expect(parseProxyConfigFromEnv({ https_proxy: 'http://user:secret@proxy.test:3128' }, 'https:')?.href).toBe('http://proxy.test:3128')
    expect(() => parseProxyConfigFromEnv({ https_proxy: 'http://user:secret@[' }, 'https:')).toThrow(expect.objectContaining({ message: 'Invalid proxy URL: http://[' }))
  })
})

describe('a NO_PROXY entry with a leading dot', () => {
  const config = parseProxyConfigFromEnv({ https_proxy: 'http://proxy.test', no_proxy: '.example.com' }, 'https:')
  it.each([['example.com', false], ['api.example.com', false], ['evilexample.com', true]])('sends %s through the proxy: %s', (host, proxied) => {
    expect(checkShouldUseProxy(config, { host })).toBe(proxied)
  })
})

describe('the host of a CONNECT request', () => {
  it.each(['two words.test', 'line\r\nbreak.test'])('is refused when it cannot stand on the request line: %j', async (host) => {
    const heads: string[] = []
    const answer = await get(await proxied(await proxy(heads), { host, setHost: false }))
    expect(answer.error?.code).toBe('ERR_INVALID_CHAR')
    expect(heads).toEqual([])
  })
})

describe('a proxy that never answers the CONNECT', () => {
  it('is ended by the request\'s timeout, with Node\'s error', async () => {
    const silent = await listening(createRawServer((client) => { client.on('error', () => {}) }))
    const answer = await get(await proxied(silent, { host: 'example.test', timeout: 200 }))
    expect([answer.error?.code, answer.error?.message, (answer.error as { proxyTunnelTimeout?: number } | undefined)?.proxyTunnelTimeout])
      .toEqual(['ERR_PROXY_TUNNEL', 'Connection to establish proxy tunnel timed out after 200ms', 200])
  })
})

describe('the SNI of an https request on the engine', () => {
  it('is the host\'s name when nothing else names one', async () => {
    const names: Array<string | undefined> = []
    const port = await origin(names)
    const answer = await get({ host: 'localhost', port, path: '/s', minVersion: 'TLSv1.3', rejectUnauthorized: false, agent: false })
    expect(answer).toEqual({ body: 'origin /s' })
    expect(names).toEqual(['localhost'])
  })
})
