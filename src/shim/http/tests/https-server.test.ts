// http/https-server.ts over a fake orivon.net.listenSecure
// (tests/support/fake-secure-orivon.ts): the http server's request loop on the
// secure sockets a secure listener accepts. The fake delivers a connection as
// the broker does after its handshake, so a request is written into the socket
// and the response is read from what the server wrote back.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeSecureOrivon } from '../../tests/support/fake-secure-orivon.js'
import type { FakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { PeerCertificate } from '../../../contracts/handles.js'

const CLIENT_CERT: PeerCertificate = {
  subject: { CN: 'client.example' },
  issuer: { CN: 'ca.example' },
  subjectaltname: 'DNS:client.example',
  valid_from: 'Sep 23 00:00:00 2026 GMT',
  valid_to: 'Sep 23 00:00:00 2027 GMT',
  serialNumber: '0B',
  fingerprint: 'EE:FF',
  fingerprint256: 'AA:BB',
  raw: new Uint8Array([48, 130, 2])
}

afterEach(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

const GET = (path: string, extra = ''): Uint8Array => new TextEncoder().encode(`GET ${path} HTTP/1.1\r\nHost: app.example\r\n${extra}\r\n`)

function wrote (fake: FakeTcpSocket): string {
  return fake.written.map((chunk) => new TextDecoder().decode(chunk)).join('')
}

async function started (options: Record<string, unknown> = { cert: 'C', key: 'K' }, handler?: (req: never, res: never) => void) {
  const fake = installFakeSecureOrivon()
  const https = await import('../https.js')
  const server = https.createServer(options, handler as never)
  await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })
  await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))
  return { fake, https, server }
}

describe('https.createServer', () => {
  it('answers a request over a secure socket, with the http server\'s own framing', async () => {
    const { fake, server } = await started({ cert: 'C', key: 'K' }, (req: { url: string }, res: { setHeader: (name: string, value: string) => void, end: (body: string) => void }) => {
      res.setHeader('Content-Type', 'text/plain')
      res.end(`you asked for ${req.url}`)
    })
    const client = fake.deliver()
    client.push(GET('/hello?x=1'))
    await vi.waitFor(() => expect(wrote(client)).toContain('you asked for /hello?x=1'))

    expect(wrote(client)).toMatch(/^HTTP\/1\.1 200 OK\r\n/)
    expect(wrote(client)).toContain('Content-Length: 24\r\n')
    server.close()
  })

  it('serves the connection once: attached on \'connection\' alone, not again on \'secureConnection\'', async () => {
    const handler = vi.fn((_req: unknown, res: { end: (body: string) => void }) => res.end('once'))
    const { fake, https, server } = await started({ cert: 'C', key: 'K' }, handler as never)
    const client = fake.deliver()
    client.push(GET('/'))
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
    const { fake, server } = await started({ cert: 'C', key: 'K', requestCert: true }, ((req: { socket: Record<string, unknown> & { getPeerCertificate: () => Record<string, unknown> }, connection: unknown }, res: { end: () => void }) => {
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
    const client = fake.deliver({ authorized: true, alpnProtocol: 'http/1.1', servername: 'app.example', peerCertificate: CLIENT_CERT }, { remoteAddress: '198.51.100.4' })
    client.push(GET('/'))
    await vi.waitFor(() => expect(wrote(client)).toContain('200 OK'))

    expect(seen).toEqual({
      encrypted: true,
      authorized: true,
      authorizationError: null,
      alpnProtocol: 'http/1.1',
      servername: 'app.example',
      cn: 'client.example',
      sameSocket: true,
      remoteAddress: '198.51.100.4'
    })
    server.close()
  })

  it('emits \'connection\' and then \'secureConnection\' with the same socket, and keeps http\'s own events', async () => {
    const { fake, server } = await started({ cert: 'C', key: 'K' }, ((_req: unknown, res: { end: () => void }) => res.end()) as never)
    const events: Array<[string, unknown]> = []
    server.on('connection', (socket) => events.push(['connection', socket]))
    server.on('secureConnection', (socket) => events.push(['secureConnection', socket]))
    server.on('request', () => events.push(['request', undefined]))
    const client = fake.deliver()
    client.push(GET('/'))
    await vi.waitFor(() => expect(events.map(([name]) => name)).toEqual(['connection', 'secureConnection', 'request']))

    expect(events[0]?.[1]).toBe(events[1]?.[1])
    server.close()
  })

  it('takes the secure options in the request-listener form too, and listens through listenSecure alone', async () => {
    const fake = installFakeSecureOrivon()
    const https = await import('../https.js')
    const listener = vi.fn()
    const server = https.createServer(listener)
    expect(server.listeners('request')).toEqual([listener])
    expect(new https.Server({ cert: 'C', key: 'K' }, listener)).toBeInstanceOf(https.Server)
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })

    expect(fake.listenCalls).toEqual([{ port: 8443, scope: 'local' }])
    expect(fake.plainListenCalls).toEqual([])
    server.close()
  })

  it('passes the TLS options to listenSecure and the http options to the server', async () => {
    const fake = installFakeSecureOrivon()
    const https = await import('../https.js')
    const server = https.createServer({ cert: Buffer.from('C'), key: 'K', ca: 'CA', requestCert: true, ALPNProtocols: ['http/1.1'], keepAliveTimeout: 1234, minVersion: 'TLSv1.3' })
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })

    expect(fake.listenCalls).toEqual([{ cert: 'C', key: 'K', ca: 'CA', requestCert: true, alpnProtocols: ['http/1.1'], port: 8443, scope: 'local' }])
    expect(server.keepAliveTimeout).toBe(1234)
    server.close()
  })

  it('is an http server over a net.Server, and not a tls.Server', async () => {
    installFakeSecureOrivon()
    const https = await import('../https.js')
    const http = await import('../http.js')
    const { Server: NetServer } = await import('../../net/server.js')
    const tls = await import('../../net/tls.js')
    const server = https.createServer({ cert: 'C', key: 'K' })
    expect(server).toBeInstanceOf(NetServer)
    expect(server).toBeInstanceOf(http.Server)
    expect(server).not.toBeInstanceOf(tls.Server)
  })

  it('close() lets a request in flight finish, then closes the listener', async () => {
    let release: (() => void) | undefined
    const { fake, server } = await started({ cert: 'C', key: 'K' }, ((_req: unknown, res: { end: (body: string) => void }) => { release = () => res.end('late') }) as never)
    const client = fake.deliver()
    client.push(GET('/slow'))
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

describe('https.createServer refuses by name what the broker cannot serve', () => {
  it('ignores secureContext, which a Node 24 server never reads', async () => {
    const fake = installFakeSecureOrivon()
    const https = await import('../https.js')
    const tls = await import('../../net/tls.js')
    const server = https.createServer({ cert: 'C', key: 'K', secureContext: tls.createSecureContext({ cert: 'CONTEXT-CERT', key: 'CONTEXT-KEY' }) })
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })
    expect(fake.listenCalls).toEqual([{ cert: 'C', key: 'K', port: 8443, scope: 'local' }])
    server.close()
  })

  it('an option that picks a certificate or a context by another route', async () => {
    installFakeSecureOrivon()
    const https = await import('../https.js')
    const { OrivonShimError } = await import('../../errors.js')
    for (const name of ['SNICallback', 'ALPNCallback', 'sessionTimeout', 'ticketKeys', 'pskCallback']) {
      const build = (): unknown => https.createServer({ cert: 'C', key: 'K', [name]: () => undefined })
      expect(build).toThrow(OrivonShimError)
      expect(build).toThrow(new RegExp(`https\\.createServer: the '${name}' option is not available -- .*Orivon`))
    }
    expect(() => https.createServer({ cert: ['A', 'B'], key: ['A', 'B'] })).toThrow(/https\.createServer: this 'cert' shape is not available/)
  })

  it('the four server methods, when called', async () => {
    installFakeSecureOrivon()
    const https = await import('../https.js')
    const { OrivonShimError } = await import('../../errors.js')
    const server = https.createServer({ cert: 'C', key: 'K' })
    for (const method of ['addContext', 'setSecureContext', 'setTicketKeys', 'getTicketKeys'] as const) {
      expect(typeof server[method]).toBe('function')
      expect(() => server[method]()).toThrow(OrivonShimError)
      expect(() => server[method]()).toThrow(new RegExp(`https\\.Server#${method} is not available -- Orivon`))
    }
  })

  it('a member https still lacks names itself on the default export', async () => {
    installFakeSecureOrivon()
    const https = await import('../https.js')
    expect(() => (https.default as unknown as { setMaxIdleHTTPParsers: () => void }).setMaxIdleHTTPParsers()).toThrow(/https\.setMaxIdleHTTPParsers .*the server \(createServer, Server\)/)
  })
})

describe('a listen that fails is an \'error\' event, never a throw out of listen()', () => {
  it('credentials the broker rejects', async () => {
    const invalid = Object.assign(new Error('the certificate does not match the key'), { name: 'OrivonError', code: 'invalid' })
    installFakeSecureOrivon({ reject: invalid })
    const https = await import('../https.js')
    const server = https.createServer({ cert: 'C', key: 'WRONG' })
    const error = new Promise<Error & { code?: string }>((resolve) => server.once('error', resolve))
    expect(() => server.listen(8443, '127.0.0.1')).not.toThrow()
    expect((await error).code).toBe('invalid')
  })

  it('a port that is taken', async () => {
    const taken = Object.assign(new Error('no free port in the granted range'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
    installFakeSecureOrivon({ reject: taken })
    const https = await import('../https.js')
    const server = https.createServer({ cert: 'C', key: 'K' })
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    server.listen(9443, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EADDRINUSE', message: 'listen EADDRINUSE: address already in use 127.0.0.1:9443' })
  })
})
