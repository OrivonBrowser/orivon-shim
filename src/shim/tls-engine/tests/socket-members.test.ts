// The members of a TLSSocket, and what a SecureContext refuses when it is made, beside Node's: the same code runs
// against `node:tls` and against the shim, over loopback with `orivon.net.connect` and `listen` as real sockets.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import { kHandleRef } from '../../net/handle-ref.js'
import * as certs from './fixtures/certs.js'

type Tls = typeof nodeTls

let shim: Tls
const closers: Array<() => void> = []

beforeEach(async () => {
  vi.resetModules()
  const refuse = async (): Promise<never> => { throw new Error('the browser\'s TLS was asked') }
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: { connect: connectViaRealSocket(), listen: listenViaRealSocket(), connectSecure: refuse, listenSecure: refuse }
  } as unknown as Orivon
  shim = await import('../../net/tls.js') as unknown as Tls
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
})

const PAIR = { key: certs.SERVER_KEY, cert: certs.SERVER_CERT }
/** An option the browser's TLS has no field for, so a client that sets it runs on the shim's engine. */
const ENGINE = { minDHSize: 1024 }

async function both<T> (scenario: (tls: Tls) => Promise<T> | T): Promise<[T, T]> {
  return [await scenario(nodeTls), await scenario(shim)]
}

async function listen (server: nodeTls.Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { server.close() })
  return (server.address() as nodeNet.AddressInfo).port
}

const thrown = (act: () => unknown): unknown => {
  try {
    act()
    return 'ok'
  } catch (error) {
    const { name, code } = error as NodeJS.ErrnoException
    return [name, code ?? null]
  }
}

/** The members a program reads from a socket, as far as they compare between two processes' handshakes. */
function read (socket: any): unknown {
  return {
    peerX509: socket.getPeerX509Certificate()?.subject ?? null,
    x509: socket.getX509Certificate()?.subject ?? null,
    finished: socket.getFinished()?.length ?? String(socket.getFinished()),
    peerFinished: socket.getPeerFinished()?.length ?? String(socket.getPeerFinished()),
    ephemeral: socket.getEphemeralKeyInfo() === null ? null : 'object',
    sharedSigalgs: Array.isArray(socket.getSharedSigalgs()),
    reused: socket.isSessionReused(),
    protocol: socket.getProtocol(),
    exported: socket.exportKeyingMaterial(32, 'label').length
  }
}

const gone = (socket: any): unknown => [
  String(socket.getPeerX509Certificate()), String(socket.getX509Certificate()), String(socket.getFinished()), String(socket.getPeerFinished()),
  String(socket.getEphemeralKeyInfo()), String(socket.getSharedSigalgs()), String(socket.getCipher()), String(socket.getSession()),
  String(socket.getProtocol()), String(socket.isSessionReused())
]

describe('a TLSSocket\'s members beside Node\'s', () => {
  it('answer on the client and on the server, and after the socket is destroyed', async () => {
    const [node, ours] = await both(async (tls) => {
      const seen: Record<string, unknown> = {}
      const server = tls.createServer(PAIR, (socket) => { seen.server = read(socket); socket.end('x') })
      const port = await listen(server)
      await new Promise<void>((resolve) => {
        const client = tls.connect({ ...ENGINE, port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA }, () => { seen.client = read(client) })
        client.on('data', () => {})
        client.on('close', () => { seen.gone = gone(client); resolve() })
      })
      return seen
    })
    expect(ours).toEqual(node)
  })

  it('setServername before the handshake names the server, and refuses a server\'s side and a name that is no string', async () => {
    const [node, ours] = await both(async (tls) => {
      const seen: unknown[] = []
      const server = tls.createServer(PAIR, (socket) => {
        seen.push(['name', socket.servername, thrown(() => (socket as any).setServername('z'))])
        socket.end()
      })
      const port = await listen(server)
      await new Promise<void>((resolve) => {
        const client = tls.connect({ ...ENGINE, port, host: '127.0.0.1', ca: certs.CA, checkServerIdentity: () => undefined }, () => {})
        seen.push(thrown(() => (client as any).setServername(5 as never)))
        ;(client as any).setServername('other.example')
        client.on('data', () => {})
        client.on('close', () => { resolve() })
      })
      return seen
    })
    // Node's server side asserts and ends the process when asked; the shim throws the error Node's JavaScript names.
    expect(ours[0]).toEqual(node[0])
    expect((ours[1] as unknown[])[1]).toBe('other.example')
  })

  // Under TLS 1.2 the certificate is chosen before ALPNCallback runs, under TLS 1.3 after it.
  const RSA = { key: certs.OTHER_KEY, cert: certs.OTHER_CERT }
  const EC = { key: certs.EC_KEY, cert: certs.EC_CERT }
  it.each([
    ['TLSv1.3', 'another', PAIR, RSA], ['TLSv1.2', 'another', PAIR, RSA],
    ['TLSv1.3', 'an EC', EC, EC], ['TLSv1.2', 'an EC', EC, EC],
    ['TLSv1.3', 'an EC in place of an RSA', PAIR, EC], ['TLSv1.2', 'an EC in place of an RSA', PAIR, EC]
  ] as const)('setKeyCert from ALPNCallback under %s gives that connection %s certificate as Node does', async (version, _name, first, next) => {
    const [node, ours] = await both(async (tls) => {
      const server = tls.createServer({
        ...first,
        ALPNCallback (this: any, { protocols }: { protocols: string[] }) {
          this.setKeyCert(next)
          return protocols[0]
        }
      } as never, (socket) => { socket.on('error', () => {}); socket.end() })
      server.on('tlsClientError', () => {})
      const port = await listen(server)
      const seen: unknown[] = []
      for (let visit = 0; visit < 2; visit++) {
        seen.push(await new Promise((resolve) => {
          const client = tls.connect({ ...ENGINE, maxVersion: version, port, host: '127.0.0.1', servername: 'localhost', rejectUnauthorized: false, ALPNProtocols: ['a'] }, () => { resolve(client.getPeerCertificate().fingerprint256) })
          client.on('error', (error: NodeJS.ErrnoException) => { resolve(error.code) })
        }))
      }
      return seen
    })
    expect(ours).toEqual(node)
  })
})

describe('unref() of a socket on the shim\'s own TLS', () => {
  it('releases the connection under it, one the shim dialled or a stream it was given', async () => {
    const port = await listen(nodeTls.createServer(PAIR, (socket) => { socket.on('error', () => {}) }))
    const held: boolean[] = []
    const dial = connectViaRealSocket()
    ;(globalThis as unknown as { orivon: { net: { connect: unknown } } }).orivon.net.connect = async (options: Parameters<typeof dial>[0]) =>
      Object.assign(await dial(options), { [kHandleRef]: (value: boolean) => { held.push(value) } })
    const secured = async (socket: nodeTls.TLSSocket): Promise<void> => { await new Promise((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject) }) }

    const dialled = shim.connect({ port, host: '127.0.0.1', rejectUnauthorized: false, ...ENGINE })
    await secured(dialled)
    held.length = 0
    dialled.unref()
    dialled.ref()
    expect(held).toEqual([false, true])
    dialled.destroy()

    const under = (await import('../../net/net.js')).connect(port, '127.0.0.1')
    const released: string[] = []
    const real = { ref: under.ref.bind(under), unref: under.unref.bind(under) }
    under.ref = () => { released.push('ref'); return real.ref() }
    under.unref = () => { released.push('unref'); return real.unref() }
    const wrapped = shim.connect({ socket: under as never, rejectUnauthorized: false, ...ENGINE })
    await secured(wrapped)
    expect(released).toEqual([])
    wrapped.unref()
    wrapped.ref()
    expect(released).toEqual(['unref', 'ref'])
    wrapped.destroy()
  })
})

describe('what a SecureContext refuses when it is made', () => {
  it.each([
    ['a key that does not read', { key: 'x', cert: certs.SERVER_CERT }],
    ['a certificate that does not read', { key: certs.SERVER_KEY, cert: 'x' }],
    ['a key that does not match its certificate', { key: certs.OTHER_KEY, cert: certs.SERVER_CERT }],
    ['a bundle that does not read', { pfx: Buffer.from('abc') }],
    ['a revocation list that does not read', { crl: 'x' }],
    ['ciphers that name nothing', { ciphers: 'NOPE' }],
    ['a curve that names nothing', { ecdhCurve: 'NOPE' }],
    ['a ca that does not read, which Node ignores', { ca: 'x' }],
    ['a certificate and no key', { cert: certs.SERVER_CERT }],
    ['the right pair', PAIR]
  ])('%s', async (_name, options) => {
    const [node, ours] = await both((tls) => [
      thrown(() => tls.createSecureContext(options as never)),
      thrown(() => tls.createServer(options as never))
    ])
    expect(ours).toEqual(node)
  })
})
