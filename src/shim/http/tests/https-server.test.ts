// http/https-server.ts over a fake orivon.net.listen whose peers are Node TLS clients
// (tests/support/fake-tls-listen.ts): the http server's request loop on the secure sockets the server's own TLS makes.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeTlsListen, SERVER_PAIR, type FakeTlsPeer } from '../../tests/support/fake-tls-listen.js'
import { CA, CLIENT_CERT, CLIENT_KEY } from '../../tls-engine/tests/fixtures/certs.js'
import type { Orivon } from '../../../contracts/capability-api.js'

afterEach(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

const GET = (path: string, extra = ''): string => `GET ${path} HTTP/1.1\r\nHost: app.example\r\n${extra}\r\n`

const wrote = (peer: FakeTlsPeer): string => peer.received()

async function started (options: Record<string, unknown> = SERVER_PAIR, handler?: (req: never, res: never) => void) {
  const fake = installFakeTlsListen()
  const https = await import('../https.js')
  const server = https.createServer(options, handler as never)
  await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })
  await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))
  return { fake, https, server }
}

describe('https.createServer', () => {
  it('holds ALPNProtocols as Node\'s does, http/1.1 when none is given, and negotiates it', async () => {
    const node = await import('node:https')
    for (const extra of [{}, { ALPNProtocols: ['h2', 'x'] }, { ALPNCallback: () => undefined }]) {
      const { server } = await started({ ...SERVER_PAIR, ...extra })
      const own = (server as unknown as { ALPNProtocols?: Uint8Array }).ALPNProtocols
      const real = (node.createServer({ ...SERVER_PAIR, ...extra } as never) as unknown as { ALPNProtocols?: Uint8Array }).ALPNProtocols
      expect(own === undefined ? own : Array.from(own)).toEqual(real === undefined ? real : Array.from(real))
      server.close()
      vi.resetModules()
    }
    const { fake, server } = await started(SERVER_PAIR, ((_req: unknown, res: { end: () => void }) => res.end()) as never)
    const seen: unknown[] = []
    server.on('secureConnection', (socket: { alpnProtocol: unknown, _secureEstablished: unknown }) => seen.push(socket.alpnProtocol, socket._secureEstablished))
    server.on('connection', (socket: { _secureEstablished?: unknown }) => seen.push(socket._secureEstablished))
    const client = fake.deliver({}, { ALPNProtocols: ['h2', 'http/1.1'] })
    client.client.write(GET('/'))
    await vi.waitFor(() => expect(wrote(client)).toContain('200 OK'))
    expect(seen).toEqual([undefined, 'http/1.1', true])
    server.close()
  })

  it('answers a request over a secure socket, with the http server\'s own framing', async () => {
    const { fake, server } = await started(SERVER_PAIR, (req: { url: string }, res: { setHeader: (name: string, value: string) => void, end: (body: string) => void }) => {
      res.setHeader('Content-Type', 'text/plain')
      res.end(`you asked for ${req.url}`)
    })
    const client = fake.deliver()
    client.client.write(GET('/hello?x=1'))
    await vi.waitFor(() => expect(wrote(client)).toContain('you asked for /hello?x=1'))

    expect(wrote(client)).toMatch(/^HTTP\/1\.1 200 OK\r\n/)
    expect(wrote(client)).toContain('Content-Length: 24\r\n')
    server.close()
  })

  it('serves the connection once: attached on \'connection\' alone, not again on \'secureConnection\'', async () => {
    const handler = vi.fn((_req: unknown, res: { end: (body: string) => void }) => res.end('once'))
    const { fake, https, server } = await started(SERVER_PAIR, handler as never)
    const client = fake.deliver()
    client.client.write(GET('/'))
    await vi.waitFor(() => expect(wrote(client)).toContain('once'))
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(handler).toHaveBeenCalledOnce()
    expect(wrote(client).match(/HTTP\/1\.1 200/g)).toHaveLength(1)
    const { kConnections } = await import('../server.js')
    expect((server as unknown as Record<symbol, ReadonlySet<unknown>>)[kConnections]?.size).toBe(1)
    expect(https.default.createServer).toBe(https.createServer)
    server.close()
  })

  it('reads the handshake through req.socket and req.connection', async () => {
    let seen: Record<string, unknown> = {}
    const { fake, server } = await started({ ...SERVER_PAIR, ca: CA, requestCert: true }, ((req: { socket: Record<string, unknown> & { getPeerCertificate: () => Record<string, unknown> }, connection: unknown }, res: { end: () => void }) => {
      seen = {
        encrypted: req.socket.encrypted,
        authorized: req.socket.authorized,
        authorizationError: req.socket.authorizationError,
        alpnProtocol: req.socket.alpnProtocol,
        servername: req.socket.servername,
        cn: (req.socket.getPeerCertificate().subject as { CN?: string } | undefined)?.CN,
        sameSocket: req.connection === req.socket,
        remoteAddress: req.socket.remoteAddress
      }
      res.end()
    }) as never)
    const client = fake.deliver({ remoteAddress: '198.51.100.4' }, { key: CLIENT_KEY, cert: CLIENT_CERT, ALPNProtocols: ['http/1.1'] })
    client.client.write(GET('/'))
    await vi.waitFor(() => expect(wrote(client)).toContain('200 OK'))

    expect(seen).toEqual({
      encrypted: true,
      authorized: true,
      authorizationError: null,
      alpnProtocol: 'http/1.1',
      servername: 'localhost',
      cn: expect.any(String),
      sameSocket: true,
      remoteAddress: '198.51.100.4'
    })
    server.close()
  })

  it('emits \'connection\' and then \'secureConnection\' with its TLSSocket, and keeps http\'s own events', async () => {
    const { fake, server } = await started(SERVER_PAIR, ((_req: unknown, res: { end: () => void }) => res.end()) as never)
    const events: Array<[string, unknown]> = []
    server.on('connection', (socket) => events.push(['connection', socket]))
    server.on('secureConnection', (socket) => events.push(['secureConnection', socket]))
    server.on('request', () => events.push(['request', undefined]))
    const client = fake.deliver()
    client.client.write(GET('/'))
    await vi.waitFor(() => expect(events.map(([name]) => name)).toEqual(['connection', 'secureConnection', 'request']))

    expect((events[0]?.[1] as { encrypted?: boolean }).encrypted).toBeUndefined()
    expect((events[1]?.[1] as { encrypted?: boolean }).encrypted).toBe(true)
    server.close()
  })

  it('takes the secure options in the request-listener form too, and listens with net.listen alone', async () => {
    const fake = installFakeTlsListen()
    const https = await import('../https.js')
    const listener = vi.fn()
    const server = https.createServer(listener)
    expect(server.listeners('request')).toEqual([listener])
    expect(new https.Server(SERVER_PAIR, listener)).toBeInstanceOf(https.Server)
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })

    expect(fake.listenCalls).toEqual([{ port: 8443, scope: 'local' }])
    server.close()
  })

  it('passes the http options to the server', async () => {
    installFakeTlsListen()
    const https = await import('../https.js')
    const server = https.createServer({ ...SERVER_PAIR, keepAliveTimeout: 1234 })
    expect(server.keepAliveTimeout).toBe(1234)
  })

  it('is an http server over a net.Server, and a tls.Server as in Node', async () => {
    installFakeTlsListen()
    const https = await import('../https.js')
    const http = await import('../http.js')
    const { Server: NetServer } = await import('../../net/server.js')
    const tls = await import('../../net/tls.js')
    const server = https.createServer(SERVER_PAIR)
    expect(server).toBeInstanceOf(NetServer)
    expect(server).toBeInstanceOf(http.Server)
    expect(server).toBeInstanceOf(tls.Server)
  })

  it('close() lets a request in flight finish, then closes the listener', async () => {
    let release: (() => void) | undefined
    const { fake, server } = await started(SERVER_PAIR, ((_req: unknown, res: { end: (body: string) => void }) => { release = () => res.end('late') }) as never)
    const client = fake.deliver()
    client.client.write(GET('/slow'))
    await vi.waitFor(() => expect(release).toBeDefined())

    const closed = vi.fn()
    server.close(closed)
    expect(fake.server.closed()).toBe(false)
    release?.()
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
    expect(wrote(client)).toContain('late')
    expect(fake.server.closed()).toBe(true)
  })
})

describe('https.createServer', () => {
  it('reads undefined for a name Node\'s https does not have, as Node does', async () => {
    installFakeTlsListen()
    const https = await import('../https.js')
    expect((https.default as unknown as Record<string, unknown>).setMaxIdleHTTPParsers).toBeUndefined()
  })
})

describe('a listen that fails is an \'error\' event, never a throw out of listen()', () => {
  it('a port that is taken', async () => {
    const taken = Object.assign(new Error('no free port in the granted range'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
    installFakeTlsListen({ reject: taken })
    const https = await import('../https.js')
    const server = https.createServer(SERVER_PAIR)
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    server.listen(9443, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EADDRINUSE', message: 'listen EADDRINUSE: address already in use 127.0.0.1:9443' })
  })
})
