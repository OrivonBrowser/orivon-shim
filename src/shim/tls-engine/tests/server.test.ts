// A server on the engine beside Node's own, over loopback: each case runs the same server code against `node:tls` and
// against the shim, with Node's `tls.connect` as the client both times, and the two answers must be equal.
// `orivon.net.listen` is a real socket; the browser's TLS calls are absent, so a case that reaches them fails.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
import { constants } from 'node:crypto'
import { createServer as createNetServer } from 'node:net'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from './fixtures/certs.js'

type Tls = typeof nodeTls

let shim: Tls
const closers: Array<() => void> = []

beforeEach(async () => {
  vi.resetModules()
  const refuse = async (): Promise<never> => { throw new Error('the browser\'s TLS was asked') }
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: { listen: listenViaRealSocket(), connectSecure: refuse, listenSecure: refuse }
  } as unknown as Orivon
  shim = await import('../../net/tls.js') as unknown as Tls
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
})

const PAIR = { key: certs.SERVER_KEY, cert: certs.SERVER_CERT }

/** Both answers to one scenario, Node's first. */
async function both<T> (scenario: (tls: Tls) => Promise<T>): Promise<[T, T]> {
  return [await scenario(nodeTls), await scenario(shim)]
}

async function listen (server: nodeTls.Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { server.close() })
  return (server.address() as nodeNet.AddressInfo).port
}

interface Answer { error?: string, protocol?: string | null, cipher?: string, subject?: string, alpn?: string | false | null, reused?: boolean, authorized?: boolean, data: string, session?: Buffer | undefined }

/** A Node client that writes `hi` and reads to the end. */
async function client (port: number, options: nodeTls.ConnectionOptions = {}): Promise<Answer> {
  return await new Promise((resolve) => {
    const socket = nodeTls.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, ...options })
    const answer: Answer = { data: '' }
    socket.on('session', (session) => { answer.session = session })
    socket.on('secureConnect', () => {
      answer.protocol = socket.getProtocol()
      answer.cipher = socket.getCipher().name
      answer.subject = socket.getPeerCertificate().subject?.CN as string
      answer.alpn = socket.alpnProtocol
      answer.reused = socket.isSessionReused()
      answer.authorized = socket.authorized
      socket.write('hi')
    })
    socket.on('data', (chunk) => { answer.data += String(chunk) })
    socket.on('error', (error: NodeJS.ErrnoException) => { answer.error = error.code ?? error.message })
    socket.on('close', () => { resolve(answer) })
  })
}

const echo = (socket: nodeTls.TLSSocket): void => {
  socket.on('error', () => {})
  socket.on('data', (data) => { socket.end(`echo:${String(data)}`) })
}

const without = (answer: Answer): Omit<Answer, 'session'> => {
  const { session: _session, ...rest } = answer
  return rest
}

describe('a server on the engine beside Node\'s', () => {
  it('emits \'connection\' with the plain socket, then \'secureConnection\' with a TLSSocket that reads the handshake', async () => {
    const [node, ours] = await both(async (tls) => {
      const events: unknown[] = []
      const server = tls.createServer({ ...PAIR, ALPNProtocols: ['h2'] })
      server.on('connection', (socket: nodeNet.Socket) => { events.push(['connection', (socket as { encrypted?: boolean }).encrypted ?? false]) })
      server.on('secureConnection', (socket) => {
        events.push(['secureConnection', socket.encrypted, socket.getProtocol(), socket.getCipher().name, socket.alpnProtocol, socket.servername,
          socket.authorized, String(socket.authorizationError ?? null), (socket as { server?: unknown }).server === server])
        echo(socket)
      })
      const answer = await client(await listen(server), { ALPNProtocols: ['h2'] })
      return { events, answer: without(answer) }
    })
    expect(ours).toEqual(node)
  })

  it('serves the certificate setSecureContext gives it while it listens, and drops what the new options leave out', async () => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer({ ...PAIR, maxVersion: 'TLSv1.2' }, echo)
      const port = await listen(server)
      const before = without(await client(port))
      server.setSecureContext({ key: certs.OTHER_KEY, cert: certs.OTHER_CERT })
      const after = await client(port, { servername: 'other.example' })
      return { before, after: { protocol: after.protocol, subject: after.subject } }
    })
    expect(ours).toEqual(node)
    expect(ours.after.protocol).toBe('TLSv1.3')
    expect(ours.after.subject).not.toBe(ours.before.subject)
  })

  it('takes a name added by addContext while it listens', async () => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer(PAIR, echo)
      const port = await listen(server)
      server.addContext('*.example', { key: certs.OTHER_KEY, cert: certs.OTHER_CERT })
      const named = await client(port, { servername: 'other.example' })
      const other = await client(port)
      return [named.subject, other.subject]
    })
    expect(ours).toEqual(node)
  })

  it.each(['TLSv1.3', 'TLSv1.2'] as const)('resumes a %s session with the ticket keys it was given, on a second server too', async (version) => {
    const [node, ours] = await both(async (tls) => {
      const keys = Buffer.alloc(48, 7)
      const first = tls.createServer(PAIR, echo)
      const second = tls.createServer(PAIR, echo)
      const port = await listen(first)
      first.setTicketKeys(keys)
      second.setTicketKeys(keys)
      const other = await listen(second)
      const initial = await client(port, { maxVersion: version })
      const again = await client(port, { maxVersion: version, session: initial.session })
      const elsewhere = await client(other, { maxVersion: version, session: initial.session })
      first.setTicketKeys(Buffer.alloc(48, 9))
      const rotated = await client(port, { maxVersion: version, session: initial.session })
      return { keys: first.getTicketKeys().length, reused: [initial.reused, again.reused, elsewhere.reused, rotated.reused] }
    })
    expect(ours).toEqual(node)
  })

  /** What the server says of one client on its first visit and on the one that resumes its session. */
  async function visits (tls: Tls, version: 'TLSv1.2' | 'TLSv1.3', credentials: nodeTls.ConnectionOptions): Promise<unknown[]> {
    const seen: unknown[] = []
    const server = tls.createServer({ ...PAIR, ca: certs.CA, requestCert: true, rejectUnauthorized: false }, (socket) => {
      seen.push([socket.isSessionReused(), socket.authorized, String(socket.authorizationError ?? null)])
      echo(socket)
    })
    const port = await listen(server)
    const first = await client(port, { maxVersion: version, ...credentials })
    await client(port, { maxVersion: version, session: first.session, ...credentials })
    return seen
  }

  // Stricter than Node, which takes any resumed TLS 1.3 session as verified, a client's without a certificate included.
  it.each(['TLSv1.3', 'TLSv1.2'] as const)('never says a client that showed no certificate is authorized, on a resumed %s session either', async (version) => {
    expect(await visits(shim, version, {})).toEqual([
      [false, false, 'UNABLE_TO_GET_ISSUER_CERT'],
      [true, false, 'UNABLE_TO_GET_ISSUER_CERT']
    ])
  })

  it.each(['TLSv1.3', 'TLSv1.2'] as const)('keeps a client that showed its certificate authorized when its %s session resumes', async (version) => {
    const [node, ours] = await both(async (tls) => await visits(tls, version, { cert: certs.CLIENT_CERT, key: certs.CLIENT_KEY }))
    expect(ours).toEqual(node)
    expect(ours[1]).toEqual([true, true, 'null'])
  })

  it.each(['TLSv1.3', 'TLSv1.2'] as const)('takes a pre-shared key as a %s client\'s authentication', async (version) => {
    const psk = Buffer.alloc(32, 1)
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      const server = tls.createServer({ ...PAIR, requestCert: true, rejectUnauthorized: false, ciphers: 'PSK-AES128-GCM-SHA256:TLS_AES_128_GCM_SHA256', pskCallback: () => psk }, (socket) => {
        seen.push([socket.authorized, String(socket.authorizationError ?? null)])
        echo(socket)
      })
      const answer = await client(await listen(server), { maxVersion: version, ciphers: 'PSK-AES128-GCM-SHA256:TLS_AES_128_GCM_SHA256', pskCallback: () => ({ psk, identity: 'me' }), checkServerIdentity: () => undefined })
      return { seen, data: answer.data }
    })
    expect(ours).toEqual(node)
  })

  it('keeps a TLS 1.3 client that proved a pre-shared key authorized when its session resumes', async () => {
    const psk = Buffer.alloc(32, 1)
    const suite = { minVersion: 'TLSv1.3', ciphers: 'TLS_AES_128_GCM_SHA256' } as const
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      const server = tls.createServer({ ...PAIR, requestCert: true, pskCallback: (_socket: unknown, identity: string) => identity === 'me' ? psk : null }, (socket) => {
        seen.push([socket.isSessionReused(), socket.authorized])
        echo(socket)
      })
      const port = await listen(server)
      const first = await client(port, { ...suite, pskCallback: () => ({ psk, identity: 'me' }), checkServerIdentity: () => undefined })
      const second = await client(port, { ...suite, session: first.session, checkServerIdentity: () => undefined })
      return { seen, data: [first.data, second.data] }
    })
    expect(ours).toEqual(node)
    expect(ours.seen).toEqual([[true, true], [true, true]])
  })

  // OpenSSL takes a callback's key for SHA-256, and goes on without it where the suite has another digest.
  it('does not take a key the handshake left unused for a client\'s authentication', async () => {
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      let asked = 0
      const server = tls.createServer({ ...PAIR, requestCert: true, rejectUnauthorized: false, pskCallback: () => { asked++; return Buffer.alloc(32, 1) } }, (socket) => {
        seen.push([socket.isSessionReused(), socket.authorized, String(socket.authorizationError ?? null)])
        echo(socket)
      })
      const answer = await client(await listen(server), { minVersion: 'TLSv1.3', ciphers: 'TLS_AES_256_GCM_SHA384', pskCallback: () => ({ psk: Buffer.alloc(32, 2), identity: 'me' }) })
      return { seen, asked, data: answer.data }
    })
    expect(ours).toEqual(node)
    expect(ours.asked).toBe(1)
    expect(ours.seen).toEqual([[false, false, 'UNABLE_TO_GET_ISSUER_CERT']])
  })

  it('asks the app for a TLS 1.2 session it keeps itself, without tickets', async () => {
    const [node, ours] = await both(async (tls) => {
      const stored = new Map<string, Buffer>()
      let asked = 0
      const server = tls.createServer({ ...PAIR, secureOptions: constants.SSL_OP_NO_TICKET, maxVersion: 'TLSv1.2' }, echo)
      server.on('newSession', (id: Buffer, data: Buffer, done: () => void) => { stored.set(id.toString('hex'), data); done() })
      server.on('resumeSession', (id: Buffer, done: (error: null, data: Buffer | null) => void) => { asked++; done(null, stored.get(id.toString('hex')) ?? null) })
      const port = await listen(server)
      const initial = await client(port)
      const again = await client(port, { session: initial.session })
      return { stored: stored.size, asked, reused: again.reused }
    })
    expect(ours).toEqual(node)
  })

  it.each([
    ['a client that sends a certificate its ca trusts', true, { key: certs.CLIENT_KEY, cert: certs.CLIENT_CERT }],
    ['a client that sends none, refused', true, {}],
    ['a client that sends none, let through', false, {}]
  ])('requestCert: %s', async (_name, rejectUnauthorized, credentials) => {
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      const server = tls.createServer({ ...PAIR, ca: certs.CA, requestCert: true, rejectUnauthorized }, (socket) => {
        seen.push([socket.authorized, String(socket.authorizationError), socket.getPeerCertificate().subject?.CN ?? null])
        echo(socket)
      })
      server.on('tlsClientError', (error: NodeJS.ErrnoException) => { seen.push(['tlsClientError', error.code]) })
      const answer = await client(await listen(server), credentials)
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { seen, data: answer.data }
    })
    expect(ours).toEqual(node)
  })

  it('chooses the protocol by ALPNCallback, and refuses a client when it answers nothing', async () => {
    const [node, ours] = await both(async (tls) => {
      const calls: unknown[] = []
      const server = tls.createServer({
        ...PAIR,
        ALPNCallback: ({ servername, protocols }: { servername: string, protocols: string[] }) => {
          calls.push([servername, protocols])
          return protocols.includes('b') ? 'b' : undefined
        }
      }, echo)
      server.on('tlsClientError', (error: NodeJS.ErrnoException) => { calls.push(error.code) })
      const port = await listen(server)
      const chosen = await client(port, { ALPNProtocols: ['a', 'b'] })
      const refused = await client(port, { ALPNProtocols: ['a'] })
      return { calls, chosen: chosen.alpn, refused: refused.error }
    })
    expect(ours).toEqual(node)
  })

  // RFC 8701 reserves names that are no text for any client to offer: they are bytes, and are counted as bytes.
  it('answers the protocol ALPNCallback chose when a name offered before it is not UTF-8', async () => {
    const offered = Buffer.from([2, 0xca, 0xca, 4, ...Buffer.from('good'), 3, ...Buffer.from('bad')])
    const [node, ours] = await both(async (tls) => {
      const seen: string[][] = []
      const server = tls.createServer({
        ...PAIR,
        ALPNCallback: ({ protocols }: { protocols: string[] }) => {
          seen.push(protocols)
          return 'good'
        }
      }, echo)
      const answer = await client(await listen(server), { ALPNProtocols: offered })
      return { seen, alpn: answer.alpn, data: answer.data }
    })
    expect(ours).toEqual(node)
    expect(ours.alpn).toBe('good')
  })

  it('agrees on a name of ALPNProtocols given as bytes that are no text', async () => {
    const list = Buffer.from([2, 0xca, 0xca])
    const [node, ours] = await both(async (tls) => {
      const answer = await client(await listen(tls.createServer({ ...PAIR, ALPNProtocols: list }, echo)), { ALPNProtocols: list })
      return { alpn: answer.alpn, data: answer.data }
    })
    expect(ours).toEqual(node)
  })

  it.each([true, false])('takes the cipher by the server\'s order or the client\'s: honorCipherOrder %s', async (honorCipherOrder) => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer({ ...PAIR, honorCipherOrder, maxVersion: 'TLSv1.2', ciphers: 'ECDHE-RSA-AES256-GCM-SHA384:ECDHE-RSA-AES128-GCM-SHA256' }, echo)
      return (await client(await listen(server), { ciphers: 'ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384' })).cipher
    })
    expect(ours).toBe(node)
  })

  it.each([
    ['a cipher list with a security level', { ciphers: 'ECDHE-RSA-AES128-SHA@SECLEVEL=0', minVersion: 'TLSv1' as const }, { ciphers: 'ECDHE-RSA-AES128-SHA@SECLEVEL=0', minVersion: 'TLSv1' as const, maxVersion: 'TLSv1.1' as const }],
    ['a cipher the client does not have', { ciphers: 'ECDHE-RSA-AES256-GCM-SHA384', maxVersion: 'TLSv1.2' as const }, { ciphers: 'ECDHE-RSA-AES128-GCM-SHA256' }],
    ['a version the server refuses', { minVersion: 'TLSv1.3' as const }, { maxVersion: 'TLSv1.2' as const }],
    // SSL_OP_ALL holds bit 31, so JavaScript's `|` of it with another option is a negative number.
    ['a version secureOptions turns off beside SSL_OP_ALL', { secureOptions: constants.SSL_OP_ALL | constants.SSL_OP_NO_TLSv1_2 }, { maxVersion: 'TLSv1.2' as const }],
    ['DHE with a server\'s own parameters', { dhparam: 'auto', ciphers: 'DHE-RSA-AES128-GCM-SHA256', maxVersion: 'TLSv1.2' as const }, { ciphers: 'DHE-RSA-AES128-GCM-SHA256' }]
  ])('answers %s as Node does, with its error codes on both sides', async (_name, serverOptions, clientOptions) => {
    const [node, ours] = await both(async (tls) => {
      let failed: string | undefined
      const server = tls.createServer({ ...PAIR, ...serverOptions }, echo)
      server.on('tlsClientError', (error: NodeJS.ErrnoException) => { failed = error.code })
      const answer = await client(await listen(server), clientOptions)
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { failed, error: answer.error, protocol: answer.protocol, cipher: answer.cipher, data: answer.data }
    })
    expect(ours).toEqual(node)
  })

  it('checks its options when it is made, as Node does', async () => {
    const [node, ours] = await both(async (tls) => {
      const codes: string[] = []
      for (const options of [{ handshakeTimeout: 'soon' }, { SNICallback: 1 }, { pskCallback: 1 }, { pskIdentityHint: 1 }, { ALPNCallback: () => 'a', ALPNProtocols: ['a'] }]) {
        try {
          tls.createServer(options as never)
          codes.push('none')
        } catch (error) {
          codes.push((error as NodeJS.ErrnoException).code!)
        }
      }
      return codes
    })
    expect(ours).toEqual(node)
  })

  it('calls SNICallback and pskCallback with the same receiver as Node', async () => {
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      const psk = Buffer.alloc(32, 1)
      const server = tls.createServer({
        ...PAIR,
        ciphers: 'DEFAULT:PSK-AES128-GCM-SHA256',
        maxVersion: 'TLSv1.2',
        SNICallback (this: unknown, name: string, done: (error: null) => void) { seen.push(['sni', name, (this as object | undefined)?.constructor.name]); done(null) },
        pskCallback (this: unknown, socket: nodeTls.TLSSocket, identity: string) { seen.push(['psk', identity, socket.constructor.name]); return psk }
      }, echo)
      const answer = await client(await listen(server), { ciphers: 'PSK-AES128-GCM-SHA256', pskCallback: () => ({ psk, identity: 'me' }), checkServerIdentity: () => undefined })
      return { seen, data: answer.data }
    })
    expect(ours).toEqual(node)
  })
})

describe('what a server does with what its app answers wrongly', () => {
  it('reports an SNICallback\'s non-context in Node\'s words', async () => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer({ ...PAIR, SNICallback: (_name, done) => { done(null, {} as nodeTls.SecureContext) } })
      const reported = new Promise<string>((resolve) => { server.on('tlsClientError', (error: Error) => { resolve(`${error.name}: ${error.message}`) }) })
      await client(await listen(server))
      return await reported
    })
    expect(ours).toBe(node)
  })

  it('keeps an open connection working after another\'s ALPNCallback answers a protocol that was not offered', async () => {
    // The shim alone: Node raises the wrong answer as an uncaught exception.
    const ours = await (async (tls) => {
      const server = tls.createServer({ ...PAIR, ALPNCallback: ({ protocols }: { protocols: string[] }) => protocols.includes('b') ? 'b' : 'x' }, (socket) => {
        socket.on('error', () => {})
        socket.on('data', (data) => { socket.write(`echo:${String(data)}`) })
      })
      server.on('tlsClientError', () => {})
      const port = await listen(server)
      const open = nodeTls.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, ALPNProtocols: ['b'] })
      const answers: string[] = []
      const answer = async (): Promise<void> => { await new Promise<void>((resolve) => { open.once('data', (data) => { answers.push(String(data)); resolve() }); open.once('close', () => { resolve() }) }) }
      open.on('error', (error: NodeJS.ErrnoException) => { answers.push(error.code ?? error.message) })
      await new Promise<void>((resolve) => { open.once('secureConnect', () => { resolve() }) })
      await client(port, { ALPNProtocols: ['a'] })
      const next = answer()
      open.write('hi')
      await next
      open.destroy()
      return answers
    })(shim)
    expect(ours).toEqual(['echo:hi'])
  })

  it('destroys the connection with what an async secureConnection listener rejects with', async () => {
    const [node, ours] = await both(async (tls) => {
      const thrown = new Error('kaboom')
      const server = tls.createServer(PAIR)
      const seen = new Promise<boolean>((resolve) => {
        server.on('secureConnection', (socket) => {
          socket.on('error', (error) => { resolve(error === thrown) })
          const handler = (server as unknown as Record<symbol, (...args: unknown[]) => void>)[Symbol.for('nodejs.rejection')]!
          handler.call(server, thrown, 'secureConnection', socket)
        })
      })
      await client(await listen(server))
      return await seen
    })
    expect([node, ours]).toEqual([true, true])
  })
})

describe('a socket the app hands the server itself', () => {
  it('is served as an accepted one is', async () => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer(PAIR, echo)
      const plain = createNetServer((socket) => { server.emit('connection', socket) })
      await new Promise<void>((resolve) => { plain.listen(0, '127.0.0.1', resolve) })
      closers.push(() => { plain.close() })
      return without(await client((plain.address() as nodeNet.AddressInfo).port))
    })
    expect(ours).toEqual(node)
    expect(ours.data).toBe('echo:hi')
  })
})
