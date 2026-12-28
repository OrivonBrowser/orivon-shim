// The engine route of `tls` against Node's own `tls` over loopback, both directions. `orivon.net.connect` and
// `listen` are real sockets; the browser's TLS calls are absent, so a case that reaches them fails.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import * as nodeNet from 'node:net'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from './fixtures/certs.js'
import { NAMES_CA, NAMES_CERT, NAMES_KEY, PEM_INSIDE_CERT } from './fixtures/comma-names.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

type Shim = typeof import('../../net/tls.js')

let shim: Shim
let secureCalls = 0
const closers: Array<() => void> = []

beforeEach(async () => {
  vi.resetModules()
  secureCalls = 0
  const dial = connectViaRealSocket()
  const listen = listenViaRealSocket()
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: {
      connect: dial,
      listen,
      connectSecure: async () => { secureCalls++; throw new Error('connectSecure') },
      listenSecure: async () => { secureCalls++; throw new Error('listenSecure') }
    }
  } as unknown as Orivon
  shim = await import('../../net/tls.js')
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
})

interface Handshake { server: nodeTls.Server, port: number }

async function nodeServer (options: nodeTls.TlsOptions = {}, handler: (socket: nodeTls.TLSSocket) => void = (s) => { s.on('data', (d) => s.end(`echo:${String(d)}`)) }): Promise<Handshake> {
  const server = nodeTls.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT, ...options }, handler)
  server.on('tlsClientError', () => {})
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => server.close())
  return { server, port: (server.address() as nodeNet.AddressInfo).port }
}

interface Seen { error?: Error & { code?: string }, data?: string, protocol?: string | null, authorized?: boolean, authorizationError?: unknown, reused?: boolean, socket: any }

/** A connect by the shim (on the engine) that writes `hi` and collects the answer. */
async function shimConnect (options: Record<string, unknown>, onSocket: (socket: any) => void = () => {}): Promise<Seen> {
  return await new Promise<Seen>((resolve) => {
    // minDHSize is an engine option, so every case here runs on the engine.
    const socket = shim.connect({ host: 'localhost', ca: certs.CA, minDHSize: 1024, ...options })
    const seen: Seen = { socket }
    onSocket(socket)
    const chunks: Buffer[] = []
    socket.on('error', (error: Error) => { seen.error = error })
    socket.on('secureConnect', () => {
      seen.protocol = socket.getProtocol()
      seen.authorized = socket.authorized
      seen.authorizationError = socket.authorizationError
      seen.reused = socket.isSessionReused()
      socket.write('hi')
    })
    socket.on('data', (chunk: Buffer) => chunks.push(chunk))
    socket.on('close', () => { seen.data = Buffer.concat(chunks).toString(); resolve(seen) })
  })
}

describe('a client on the engine against a Node server', () => {
  it('reads the peer\'s certificate from the bytes it sent, not from PEM text one of them holds', async () => {
    const { port } = await nodeServer({ key: NAMES_KEY, cert: PEM_INSIDE_CERT })
    let ours: unknown[] = []
    await shimConnect({ port, ca: NAMES_CA }, (socket) => {
      socket.on('secureConnect', () => { ours = [socket.getPeerX509Certificate().subject, socket.getPeerX509Certificate().fingerprint256, socket.getPeerCertificate().fingerprint256] })
    })
    expect(ours).toEqual(['CN=localhost', ours[2], ours[2]])
  })

  // A name that holds a comma is one name, whatever it reads like: Node quotes it, and so must the identity check.
  it.each(['victim.example', 'mail.victim.example'])('never takes %s from inside another name, and prints the names as Node does', async (servername) => {
    const { port } = await nodeServer({ key: NAMES_KEY, cert: NAMES_CERT })
    const node = await new Promise<{ code: string | undefined, names: unknown[] }>((resolve) => {
      const socket = nodeTls.connect({ port, host: '127.0.0.1', servername, ca: NAMES_CA, checkServerIdentity: () => undefined }, () => {
        const cert = socket.getPeerCertificate()
        const code = (nodeTls.checkServerIdentity(servername, cert) as (Error & { code?: string }) | undefined)?.code
        socket.destroy()
        resolve({ code, names: [cert.subjectaltname, { ...cert.infoAccess }] })
      })
    })
    const refused = await shimConnect({ port, servername, ca: NAMES_CA })
    expect([node.code, refused.error?.code]).toEqual(['ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_CERT_ALTNAME_INVALID'])
    const accepted = await shimConnect({ port, servername: 'localhost', ca: NAMES_CA })
    expect(accepted.authorized).toBe(true)
    let ours: unknown[] = []
    await shimConnect({ port, servername: 'localhost', ca: NAMES_CA }, (socket) => { socket.on('secureConnect', () => { const cert = socket.getPeerCertificate(); ours = [cert.subjectaltname, { ...cert.infoAccess }] }) })
    expect(ours).toEqual(node.names)
  })

  it.each([['TLSv1.3', {}], ['TLSv1.2', { maxVersion: 'TLSv1.2' as const }]])('does a %s handshake and carries data', async (version, extra) => {
    const { port } = await nodeServer(extra)
    const seen = await shimConnect({ port, servername: 'localhost' })
    expect(seen.error).toBeUndefined()
    expect(seen.protocol).toBe(version)
    expect(seen.authorized).toBe(true)
    expect(seen.data).toBe('echo:hi')
    expect(secureCalls).toBe(0)
  })

  it.each([
    ['a wrong name', {}, { servername: 'wrong.example' }, 'ERR_TLS_CERT_ALTNAME_INVALID'],
    ['an expired certificate', { key: certs.EXPIRED_KEY, cert: certs.EXPIRED_CERT }, {}, 'CERT_HAS_EXPIRED'],
    ['a self-signed certificate', { key: certs.SELF_KEY, cert: certs.SELF_CERT }, {}, 'DEPTH_ZERO_SELF_SIGNED_CERT']
  ])('refuses %s with Node\'s code', async (_name, serverOptions, options, code) => {
    const { port } = await nodeServer(serverOptions)
    const node = await new Promise<Error & { code?: string }>((resolve) => {
      const socket = nodeTls.connect({ port, host: 'localhost', ca: certs.CA, ...options })
      socket.on('error', resolve)
    })
    const seen = await shimConnect({ port, ...options })
    expect(node.code).toBe(code)
    expect(seen.error?.code).toBe(code)
    expect(seen.data).toBe('')
  })

  it('goes on past a bad certificate under rejectUnauthorized: false, saying why', async () => {
    const { port } = await nodeServer({ key: certs.SELF_KEY, cert: certs.SELF_CERT })
    const seen = await shimConnect({ port, rejectUnauthorized: false })
    expect(seen.authorized).toBe(false)
    expect(seen.authorizationError).toBe('DEPTH_ZERO_SELF_SIGNED_CERT')
    expect(seen.data).toBe('echo:hi')
  })

  it('reports a version the server refuses with Node\'s code', async () => {
    const { port } = await nodeServer({ maxVersion: 'TLSv1.2' })
    const seen = await shimConnect({ port, minVersion: 'TLSv1.3' })
    expect(seen.error?.code).toBe('ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION')
  })

  it.each(['TLSv1.3', 'TLSv1.2'] as const)('resumes a %s session it was given', async (version) => {
    const { port } = await nodeServer({ maxVersion: version }, (s) => { s.on('data', () => s.end('ok')) })
    let session: Buffer | undefined
    await shimConnect({ port }, (socket) => socket.on('session', (s: Buffer) => { session = s }))
    expect(session?.length).toBeGreaterThan(0)
    const again = await shimConnect({ port, session })
    expect(again.reused).toBe(true)
    expect(again.data).toBe('ok')
  })

  it('answers getCipher, the certificate chain, ALPN, finished messages and keying material as Node does', async () => {
    const { port } = await nodeServer({ ALPNProtocols: ['h2', 'http/1.1'] })
    const facts = (socket: any): Record<string, unknown> => ({
      cipher: socket.getCipher(),
      alpn: socket.alpnProtocol,
      peer: (() => {
        const cert = socket.getPeerCertificate(true)
        const issuer = cert.issuerCertificate
        return {
          subject: { ...cert.subject }, issuer: { ...cert.issuer }, san: cert.subjectaltname, valid_to: cert.valid_to,
          fingerprint256: cert.fingerprint256, serialNumber: cert.serialNumber, bits: cert.bits, exponent: cert.exponent,
          modulus: cert.modulus, raw: cert.raw.toString('base64'), pubkey: cert.pubkey.toString('base64'),
          ca: cert.ca, root: issuer.fingerprint256, selfLink: issuer.issuerCertificate === issuer
        }
      })(),
      ephemeral: socket.getEphemeralKeyInfo(),
      sigalgs: socket.getSharedSigalgs(),
      finished: socket.getFinished()?.length,
      peerFinished: socket.getPeerFinished()?.length,
      exported: socket.exportKeyingMaterial(32, 'label').length,
      reused: socket.isSessionReused()
    })
    const node = await new Promise<Record<string, unknown>>((resolve) => {
      const socket = nodeTls.connect({ port, host: 'localhost', servername: 'localhost', ca: certs.CA, ALPNProtocols: ['http/1.1'] }, () => { resolve(facts(socket)); socket.destroy() })
    })
    let mine: Record<string, unknown> = {}
    await shimConnect({ port, servername: 'localhost', ALPNProtocols: ['http/1.1'] }, (socket) => socket.once('secureConnect', () => { mine = facts(socket) }))
    expect(mine).toEqual(node)
  })

  it('upgrades a connected net.Socket (STARTTLS)', async () => {
    const server = nodeNet.createServer((plain) => {
      plain.once('data', () => {
        plain.write('220 go\n')
        const secure = new nodeTls.TLSSocket(plain, { isServer: true, key: certs.SERVER_KEY, cert: certs.SERVER_CERT })
        secure.on('data', (d) => secure.end(`secure:${String(d)}`))
      })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    closers.push(() => server.close())
    const net = await import('../../net/net.js')
    const raw = net.connect((server.address() as nodeNet.AddressInfo).port, '127.0.0.1')
    await new Promise<void>((resolve) => { raw.once('data', () => resolve()); raw.write('STARTTLS\n') })
    const events: string[] = []
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = shim.connect({ socket: raw, ca: certs.CA, host: 'localhost' })
      for (const event of ['connect', 'secureConnect']) socket.on(event, () => events.push(event))
      socket.on('error', reject)
      socket.on('secureConnect', () => socket.write('mail'))
      socket.on('data', (d: Buffer) => resolve(String(d)))
    })
    expect(answer).toBe('secure:mail')
    expect(events).toEqual(['secureConnect'])
  })

  // How a dropped connection reads is the host system's.
  it.runIf(HOST_IS_LINUX)('reports a peer that drops the connection before the handshake as Node does', async () => {
    const server = nodeNet.createServer((s) => s.destroy())
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    closers.push(() => server.close())
    const seen = await shimConnect({ port: (server.address() as nodeNet.AddressInfo).port })
    expect(seen.error?.code).toBe('ECONNRESET')
    expect(seen.error?.message).toBe('Client network socket disconnected before secure TLS connection was established')
  })

  it('authenticates with a pre-shared key', async () => {
    const key = Buffer.from('0123456789abcdef0123456789abcdef')
    const { port } = await nodeServer({ key: undefined, cert: undefined, pskCallback: () => key, ciphers: 'PSK' })
    const seen = await shimConnect({ port, ca: undefined, ciphers: 'PSK', pskCallback: () => ({ psk: key, identity: 'me' }), checkServerIdentity: () => undefined })
    expect(seen.error).toBeUndefined()
    expect(seen.data).toBe('echo:hi')
  })

  it('presents a client certificate from a PKCS#12 bundle', async () => {
    const { port } = await nodeServer({ requestCert: true, ca: certs.CA }, (s) => { s.end(String(s.getPeerCertificate().subject.CN)) })
    const seen = await shimConnect({ port, pfx: Buffer.from(certs.CLIENT_PFX_BASE64, 'base64'), passphrase: 'secret' })
    expect(seen.data).toBe('alice')
  })
})

async function shimServer (options: Record<string, unknown>, handler?: (socket: any) => void): Promise<{ server: any, port: number }> {
  const server: any = shim.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT, ...options } as never,
    handler ?? ((s: any) => { s.on('data', (d: Buffer) => s.end(`echo:${String(d)}`)) }))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  closers.push(() => server.close())
  return { server, port: server.address().port }
}

/** A connect by Node that writes `hi` and collects the answer. */
async function nodeConnect (options: nodeTls.ConnectionOptions): Promise<{ data: string, cn?: string | string[] | undefined, protocol: string | null, alpn: string | false | null, error?: string | undefined, reused: boolean, session?: Buffer }> {
  return await new Promise((resolve) => {
    const socket = nodeTls.connect({ host: '127.0.0.1', servername: 'localhost', ca: certs.CA, ...options })
    const out: Awaited<ReturnType<typeof nodeConnect>> = { data: '', protocol: null, alpn: null, reused: false }
    const chunks: Buffer[] = []
    socket.on('secureConnect', () => {
      out.cn = socket.getPeerCertificate().subject?.CN
      out.protocol = socket.getProtocol()
      out.alpn = socket.alpnProtocol
      out.reused = socket.isSessionReused()
      socket.write('hi')
    })
    socket.on('session', (session) => { out.session = session })
    socket.on('error', (error: Error & { code?: string }) => { out.error = error.code })
    socket.on('data', (chunk) => chunks.push(chunk))
    socket.on('close', () => { out.data = Buffer.concat(chunks).toString(); resolve(out) })
  })
}

describe('a server on the engine against a Node client', () => {
  it('chooses a certificate by name with SNICallback and addContext, as Node does', async () => {
    const other = { key: certs.OTHER_KEY, cert: certs.OTHER_CERT }
    const bySni = await shimServer({
      SNICallback: (name: string, done: (e: null, c?: unknown) => void) => { done(null, name === 'other.example' ? shim.createSecureContext(other) : undefined) }
    })
    expect((await nodeConnect({ port: bySni.port, servername: 'other.example' })).cn).toBe('other.example')
    expect((await nodeConnect({ port: bySni.port })).cn).toBe('localhost')
    const server: any = shim.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT }, (s: any) => s.end('x'))
    server.addContext('*.example', other)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => server.close())
    expect((await nodeConnect({ port: server.address().port, servername: 'other.example' })).cn).toBe('other.example')
    expect(secureCalls).toBe(0)
  })

  it('serves TLS 1.3, resumes its own session and agrees a protocol by ALPNCallback', async () => {
    const { port } = await shimServer({ ALPNCallback: ({ protocols }: { protocols: string[] }) => protocols[1] })
    const first = await nodeConnect({ port, ALPNProtocols: ['a', 'b'] })
    expect(first).toMatchObject({ data: 'echo:hi', protocol: 'TLSv1.3', alpn: 'b', reused: false })
    const second = await nodeConnect({ port, ALPNProtocols: ['a', 'b'], session: first.session })
    expect(second.reused).toBe(true)
  })

  it('holds a version pin, and tells tlsClientError with Node\'s code', async () => {
    const { server, port } = await shimServer({ minVersion: 'TLSv1.3' })
    const told = new Promise<string | undefined>((resolve) => { server.on('tlsClientError', (error: { code?: string }) => resolve(error.code)) })
    const seen = await nodeConnect({ port, maxVersion: 'TLSv1.2' })
    expect(seen.error).toBe('ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION')
    expect(await told).toBe('ERR_SSL_UNSUPPORTED_PROTOCOL')
  })

  it('asks for a client certificate and says whether it is trusted', async () => {
    const seen: unknown[] = []
    const { port } = await shimServer({ requestCert: true, rejectUnauthorized: false, ca: certs.CA, minVersion: 'TLSv1.3' }, (s: any) => {
      seen.push([s.authorized, s.authorizationError, s.getPeerCertificate().subject?.CN, s.servername])
      s.on('data', () => s.end('ok'))
    })
    await nodeConnect({ port, key: certs.CLIENT_KEY, cert: certs.CLIENT_CERT })
    await nodeConnect({ port })
    expect(seen).toEqual([[true, null, 'alice', 'localhost'], [false, 'UNABLE_TO_GET_ISSUER_CERT', undefined, 'localhost']])
  })

  it('times a silent client out as Node does', async () => {
    const { server, port } = await shimServer({ handshakeTimeout: 100 })
    const told = new Promise<string | undefined>((resolve) => { server.on('tlsClientError', (error: { code?: string }) => resolve(error.code)) })
    const raw = nodeNet.connect(port, '127.0.0.1')
    raw.on('error', () => {})
    expect(await told).toBe('ERR_TLS_HANDSHAKE_TIMEOUT')
  })
})

describe('a servername that is an address', () => {
  it('is warned of once, as Node does', async () => {
    const { port } = await nodeServer()
    const warned = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    await shimConnect({ port, servername: '127.0.0.1' })
    await shimConnect({ port, servername: '127.0.0.1' })
    expect(warned.mock.calls.filter((call) => (call as unknown[])[2] === 'DEP0123')).toHaveLength(1)
    warned.mockRestore()
  })
})
