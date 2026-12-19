// net/tls.ts's Server over a fake orivon.net.listenSecure
// (tests/support/fake-secure-orivon.ts). The fake stands in for the broker, so
// what is proven here is the shim's half: which options reach listenSecure,
// which refuse by name, what an accepted connection reports, and how a listen
// failure reaches the app.

import { afterEach, describe, expect, it, vi } from 'vitest'
// The page's Buffer (the `buffer` package, as the shim itself imports it), not Node's.
import { Buffer as PageBuffer } from 'buffer'
import { installFakeSecureOrivon } from '../../tests/support/fake-secure-orivon.js'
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
  raw: new Uint8Array([48, 130, 2]),
  pubkey: new Uint8Array([4, 6])
}

async function tlsModule (): Promise<typeof import('../tls.js')> {
  return await import('../tls.js')
}

/** Loaded after each reset with the shim's own modules: a class imported at the top would be another instance. */
async function shimErrorClass (): Promise<typeof import('../../errors.js').OrivonShimError> {
  return (await import('../../errors.js')).OrivonShimError
}

afterEach(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

function listening (server: { listen: (...args: unknown[]) => unknown, once: (event: string, fn: () => void) => unknown }, ...args: unknown[]): Promise<void> {
  return new Promise((resolve) => { server.once('listening', resolve); server.listen(...args) })
}

describe('tls.createServer asks listenSecure for the app\'s own certificate', () => {
  it('passes cert, key, ca, passphrase, requestCert, rejectUnauthorized and ALPNProtocols in the broker\'s shapes', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({
      cert: Buffer.from('CERT-PEM'),
      key: [Buffer.from('KEY-PEM')],
      ca: [Buffer.from('CA-ONE'), 'CA-TWO'],
      passphrase: 'pw',
      requestCert: true,
      rejectUnauthorized: false,
      ALPNProtocols: ['h2', Buffer.from('http/1.1')]
    })
    await listening(server, 8443, '127.0.0.1')

    expect(fake.listenCalls).toEqual([{
      cert: 'CERT-PEM',
      key: 'KEY-PEM',
      ca: ['CA-ONE', 'CA-TWO'],
      passphrase: 'pw',
      requestCert: true,
      rejectUnauthorized: false,
      alpnProtocols: ['h2', 'http/1.1'],
      port: 8443,
      scope: 'local'
    }])
    expect(fake.plainListenCalls).toEqual([])
    server.close()
  })

  it('takes a PEM chain as one string, a single ca as one string, and a PKCS#12 bundle as bytes', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ pfx: [PageBuffer.from([1, 2, 3])], passphrase: 'pw', ca: 'CA-PEM', cert: 'LEAF\nINTERMEDIATE', key: 'KEY' })
    await listening(server, 8443, '127.0.0.1')

    expect(fake.listenCalls[0]).toEqual({
      pfx: new Uint8Array([1, 2, 3]),
      passphrase: 'pw',
      ca: 'CA-PEM',
      cert: 'LEAF\nINTERMEDIATE',
      key: 'KEY',
      port: 8443,
      scope: 'local'
    })
    expect(fake.listenCalls[0]?.pfx).toBeInstanceOf(Uint8Array)
    server.close()
  })

  it('reads ALPNProtocols in wire format', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K', ALPNProtocols: Buffer.from([2, 0x68, 0x32, 8, ...Buffer.from('http/1.1')]) })
    await listening(server, 8443, '127.0.0.1')

    expect(fake.listenCalls[0]?.alpnProtocols).toEqual(['h2', 'http/1.1'])
    server.close()
  })

  it('sends neither requestCert nor rejectUnauthorized when the app left them at Node\'s defaults', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K', requestCert: false, rejectUnauthorized: true })
    await listening(server, 8443, '127.0.0.1')

    expect(fake.listenCalls[0]).toEqual({ cert: 'C', key: 'K', port: 8443, scope: 'local' })
    server.close()
  })

  it('drops the options tls.connect drops, without an error', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({
      cert: 'C',
      key: 'K',
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.3',
      ciphers: 'TLS_AES_128_GCM_SHA256',
      honorCipherOrder: true,
      ecdhCurve: 'prime256v1',
      handshakeTimeout: 5000,
      secureOptions: 0,
      crl: 'CRL',
      dhparam: 'DH',
      sessionIdContext: 'app',
      pauseOnConnect: true
    })
    await listening(server, 8443, '127.0.0.1')

    expect(fake.listenCalls[0]).toEqual({ cert: 'C', key: 'K', port: 8443, scope: 'local' })
    server.close()
  })

  it('listens at the scope net.Server does: every interface by default, narrowed to loopback when only the local grant is held', async () => {
    const fake = installFakeSecureOrivon({ denyNetwork: true })
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    await listening(server, 8443)

    expect(fake.listenCalls.map((call) => call.scope)).toEqual(['network', 'local'])
    expect(server.address()).toEqual({ address: '127.0.0.1', port: 8443, family: 'IPv4' })
    server.close()
  })

  it('refuses a host the broker cannot bind, as net.Server does', async () => {
    installFakeSecureOrivon()
    const tls = await tlsModule()
    const OrivonShimError = await shimErrorClass()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    expect(() => server.listen(8443, '192.168.1.20')).toThrow(OrivonShimError)
    expect(() => server.listen('/tmp/app.sock')).toThrow(/local IPC endpoint/)
  })

  it('is a net.Server, and the secure listener is never the plain one', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const { Server: NetServer } = await import('../server.js')
    const server = new tls.Server({ cert: 'C', key: 'K' })
    expect(server).toBeInstanceOf(NetServer)
    expect(tls.default.Server).toBe(tls.Server)
    expect(tls.default.createServer).toBe(tls.createServer)
    await listening(server, 8443, '127.0.0.1')
    expect(fake.plainListenCalls).toEqual([])
    server.close()
  })
})

describe('what the broker cannot serve refuses by name, when the server is built', () => {
  const NOT_OFFERED: Array<[string, unknown]> = [
    ['SNICallback', () => undefined],
    ['ALPNCallback', () => 'h2'],
    ['sessionTimeout', 300],
    ['ticketKeys', Buffer.alloc(48)],
    ['pskCallback', () => undefined]
  ]

  it.each(NOT_OFFERED)('%s', async (name, value) => {
    installFakeSecureOrivon()
    const tls = await tlsModule()
    const OrivonShimError = await shimErrorClass()
    const build = (): unknown => tls.createServer({ cert: 'C', key: 'K', [name]: value })
    expect(build).toThrow(OrivonShimError)
    expect(build).toThrow(new RegExp(`tls\\.createServer: the '${name}' option is not available -- .*Orivon`))
    expect(() => new tls.Server({ [name]: value })).toThrow(OrivonShimError)
  })

  it('ignores secureContext, as Node 24 does: a server builds its context from its own cert and key', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const secureContext = tls.createSecureContext({ cert: 'CONTEXT-CERT', key: 'CONTEXT-KEY' })
    const server = tls.createServer({ cert: 'C', key: 'K', secureContext })
    await listening(server, 8443, '127.0.0.1')
    expect(fake.listenCalls).toEqual([{ cert: 'C', key: 'K', port: 8443, scope: 'local' }])
    server.close()
    expect(() => tls.createServer({ secureContext: {} })).not.toThrow()
  })

  it('treats an option that is undefined or null as absent', async () => {
    installFakeSecureOrivon()
    const tls = await tlsModule()
    expect(() => tls.createServer({ cert: 'C', key: 'K', SNICallback: undefined, secureContext: null, ticketKeys: undefined })).not.toThrow()
  })

  it('refuses several certificates or keys, and an object that carries its own passphrase', async () => {
    installFakeSecureOrivon()
    const tls = await tlsModule()
    expect(() => tls.createServer({ cert: ['RSA-CERT', 'EC-CERT'], key: ['RSA-KEY', 'EC-KEY'] })).toThrow(/tls\.createServer: this 'cert' shape is not available/)
    expect(() => tls.createServer({ cert: 'C', key: ['RSA-KEY', 'EC-KEY'] })).toThrow(/this 'key' shape/)
    expect(() => tls.createServer({ cert: 'C', key: [{ pem: 'K', passphrase: 'pw' }] })).toThrow(/this 'key' shape/)
    expect(() => tls.createServer({ cert: 'C', key: { pem: 'K', passphrase: 'pw' } })).toThrow(/this 'key' shape/)
    expect(() => tls.createServer({ pfx: [{ buf: Buffer.from('P'), passphrase: 'pw' }] })).toThrow(/this 'pfx' shape/)
    expect(() => tls.createServer({ pfx: 'not bytes' })).toThrow(/this 'pfx' shape/)
    expect(() => tls.createServer({ ca: [1, 2] })).toThrow(/this 'ca' shape/)
    expect(() => tls.createServer({ ca: 42 })).toThrow(/this 'ca' shape/)
  })

  it('names the four methods Orivon does not offer when one is called, and still has them for feature detection', async () => {
    installFakeSecureOrivon()
    const tls = await tlsModule()
    const OrivonShimError = await shimErrorClass()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    for (const method of ['addContext', 'setSecureContext', 'setTicketKeys', 'getTicketKeys'] as const) {
      expect(typeof server[method]).toBe('function')
      expect(() => server[method]()).toThrow(OrivonShimError)
      expect(() => server[method]()).toThrow(new RegExp(`tls\\.Server#${method} is not available -- Orivon`))
    }
  })
})

describe('an accepted connection', () => {
  it('arrives after its handshake as a TLSSocket, announced as \'connection\' and then \'secureConnection\'', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const events: string[] = []
    const sockets: unknown[] = []
    const server = tls.createServer({ cert: 'C', key: 'K' }, (socket) => { events.push('listener'); sockets.push(socket) })
    server.on('connection', (socket) => { events.push('connection'); sockets.push(socket) })
    server.on('secureConnection', (socket) => { events.push('secureConnection'); sockets.push(socket) })
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    fake.deliver({ alpnProtocol: 'h2', servername: 'app.example' }, { remoteAddress: '203.0.113.9', remotePort: 51000 })
    await vi.waitFor(() => expect(events).toEqual(['connection', 'listener', 'secureConnection']))
    expect(new Set(sockets).size).toBe(1)

    const socket = sockets[0] as InstanceType<typeof tls.TLSSocket>
    expect(socket).toBeInstanceOf(tls.TLSSocket)
    expect(socket.encrypted).toBe(true)
    expect(socket.remoteAddress).toBe('203.0.113.9')
    expect(socket.remotePort).toBe(51000)
    expect(socket.connecting).toBe(false)
    expect(socket.alpnProtocol).toBe('h2')
    expect(socket.servername).toBe('app.example')
    server.close()
  })

  it('reports what the handshake established, and that no client certificate was asked for', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const accepted = new Promise<InstanceType<typeof tls.TLSSocket>>((resolve) => server.once('secureConnection', resolve))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    fake.deliver()
    const socket = await accepted
    expect(socket.authorized).toBe(false)
    expect(socket.authorizationError).toBeNull()
    expect(socket.alpnProtocol).toBe(false)
    expect(socket.servername).toBe(false)
    expect(socket.getPeerCertificate()).toEqual({})
    expect(socket.getProtocol()).toBeNull()
    server.close()
  })

  it('reports the client\'s certificate in Node\'s shape, and an authorized one as authorized', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K', requestCert: true })
    const accepted = new Promise<InstanceType<typeof tls.TLSSocket>>((resolve) => server.once('secureConnection', resolve))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    fake.deliver({ authorized: true, peerCertificate: CLIENT_CERT })
    const socket = await accepted
    expect(socket.authorized).toBe(true)
    expect(socket.authorizationError).toBeNull()
    const cert = socket.getPeerCertificate() as Record<string, unknown>
    expect(cert).toMatchObject({ subject: { CN: 'client.example' }, issuer: { CN: 'ca.example' }, fingerprint256: 'AA:BB', serialNumber: '0B' })
    expect(PageBuffer.isBuffer(cert.raw)).toBe(true)
    expect([...(cert.raw as Buffer)]).toEqual([48, 130, 2])
    server.close()
  })

  it('reports why an unverified client certificate that rejectUnauthorized: false let through failed', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K', requestCert: true, rejectUnauthorized: false })
    const accepted = new Promise<InstanceType<typeof tls.TLSSocket>>((resolve) => server.once('secureConnection', resolve))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    fake.deliver({ authorized: false, authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT', peerCertificate: CLIENT_CERT })
    const socket = await accepted
    expect(socket.authorized).toBe(false)
    expect(socket.authorizationError).toBe('DEPTH_ZERO_SELF_SIGNED_CERT')
    expect(socket.getPeerCertificate()).toMatchObject({ subject: { CN: 'client.example' } })
    server.close()
  })

  it('reads and writes plaintext, never fires \'connect\' or \'secureConnect\', and serves the next connection', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const sockets: Array<InstanceType<typeof tls.TLSSocket>> = []
    server.on('secureConnection', (socket) => sockets.push(socket))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    const first = fake.deliver()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const sawHandshakeEvent = vi.fn()
    sockets[0]?.on('connect', sawHandshakeEvent)
    sockets[0]?.on('secureConnect', sawHandshakeEvent)
    const received = new Promise<string>((resolve) => sockets[0]?.once('data', (chunk: Uint8Array) => resolve(new TextDecoder().decode(chunk))))
    first.push(new TextEncoder().encode('hello'))
    expect(await received).toBe('hello')
    sockets[0]?.write('world')
    await vi.waitFor(() => expect(first.written.map((chunk) => new TextDecoder().decode(chunk)).join('')).toBe('world'))
    expect(sawHandshakeEvent).not.toHaveBeenCalled()

    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(2))
    fake.deliver({ servername: 'second.example' })
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    expect(sockets[1]?.servername).toBe('second.example')
    server.close()
  })

  it('applies allowHalfOpen, noDelay and keepAlive to the accepted socket, as net.createServer does', async () => {
    const fake = installFakeSecureOrivon()
    const noDelay = vi.fn(async () => {})
    const keepAlive = vi.fn(async () => {})
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K', allowHalfOpen: true, noDelay: true, keepAlive: true, keepAliveInitialDelay: 1500 })
    const accepted = new Promise<InstanceType<typeof tls.TLSSocket>>((resolve) => server.once('secureConnection', resolve))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))

    const delivered = fake.deliver()
    Object.assign(delivered.socket, { setNoDelay: noDelay, setKeepAlive: keepAlive })
    const socket = await accepted
    expect(socket.allowHalfOpen).toBe(true)
    await vi.waitFor(() => expect(noDelay).toHaveBeenCalledWith(true))
    expect(keepAlive).toHaveBeenCalledWith(true, 1500)
    server.close()
  })

  it('closes with the server, and counts as a connection until it does', async () => {
    const fake = installFakeSecureOrivon()
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const accepted = new Promise((resolve) => server.once('secureConnection', resolve))
    await listening(server, 8443, '127.0.0.1')
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))
    fake.deliver()
    await accepted

    expect(await new Promise((resolve) => server.getConnections((_error, count) => resolve(count)))).toBe(1)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(fake.server.closed()).toBe(true)
  })
})

describe('a listen that fails is an \'error\' event, never a throw out of listen()', () => {
  it('a certificate or key the broker rejects as invalid', async () => {
    const invalid = Object.assign(new Error('the certificate does not match the key'), { name: 'OrivonError', code: 'invalid' })
    installFakeSecureOrivon({ reject: invalid })
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'WRONG' })
    const error = new Promise<Error & { code?: string, orivonCode?: string }>((resolve) => server.once('error', resolve))
    expect(() => server.listen(8443, '127.0.0.1')).not.toThrow()
    expect(await error).toMatchObject({ code: 'invalid', orivonCode: 'invalid', syscall: 'listen', port: 8443 })
    expect(server.listening).toBe(false)
  })

  it('no credentials at all', async () => {
    const invalid = Object.assign(new Error('a listener needs a certificate and a key'), { name: 'OrivonError', code: 'invalid' })
    installFakeSecureOrivon({ reject: invalid })
    const tls = await tlsModule()
    const server = tls.createServer()
    const error = new Promise<Error & { code?: string }>((resolve) => server.once('error', resolve))
    server.listen(8443)
    expect((await error).code).toBe('invalid')
  })

  it('a grant the app does not hold', async () => {
    const denied = Object.assign(new Error('tcp.listen.local is not granted'), { name: 'OrivonError', code: 'denied' })
    installFakeSecureOrivon({ reject: denied })
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const error = new Promise<Error & { code?: string }>((resolve) => server.once('error', resolve))
    server.listen(8443, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EACCES', orivonCode: 'denied' })
  })

  it('a port that is taken, worded as Node words it', async () => {
    const taken = Object.assign(new Error('no free port in the granted range'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
    installFakeSecureOrivon({ reject: taken })
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    server.listen(9000, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EADDRINUSE', errno: -98, syscall: 'listen', message: 'listen EADDRINUSE: address already in use 127.0.0.1:9000' })
  })

  it('a page with no orivon yet', async () => {
    const tls = await tlsModule()
    const server = tls.createServer({ cert: 'C', key: 'K' })
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    expect(() => server.listen(8443, '127.0.0.1')).not.toThrow()
    expect((await error).message).toMatch(/window\.orivon is not present/)
  })
})
