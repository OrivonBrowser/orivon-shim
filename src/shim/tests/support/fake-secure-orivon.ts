// A fake `orivon.net.listenSecure` for exercising net/tls.ts's Server and
// http/https-server.ts without a broker, a preload or an Electron launch: the
// listening counterpart of the stubbed `connectSecure` in net/tests/tls.test.ts.
// The listener it returns is a real highWaterMark: 0 stream (fake-tcp-server.ts),
// and `deliver()` hands the app a connection as the broker does once its
// handshake is done: plaintext, plus what the handshake established. Under
// tests/support/, not tests/, so vitest.config.ts's `include` never picks it up
// as a test.

import type { Orivon } from '../../../contracts/capability-api.js'
import type { AcceptedHandshake, AcceptedSecureSocket } from '../../../contracts/secure-listen.js'
import { createFakeTcpServer, type FakeTcpServer } from './fake-tcp-server.js'
import { createFakeTcpSocket, type FakeTcpSocket, type FakeTcpSocketOptions } from './fake-tcp-socket.js'

export interface FakeSecureOrivon {
  /** The arguments of every `listenSecure` call, in order. */
  readonly listenCalls: Array<Record<string, unknown>>
  /** The arguments of every plain `listen` call: a secure server must never make one. */
  readonly plainListenCalls: Array<Record<string, unknown>>
  readonly server: FakeTcpServer
  /** Delivers one connection whose handshake completed with `handshake` (a client that sent no certificate and no SNI by default). */
  deliver (handshake?: Partial<AcceptedHandshake>, socket?: FakeTcpSocketOptions): FakeTcpSocket
}

export interface FakeSecureOptions {
  /** Every `listenSecure` call fails with this. */
  readonly reject?: Error
  /** A `listenSecure` at scope 'network' is refused as 'denied'; one at 'local' succeeds (an app holding only the local grant). */
  readonly denyNetwork?: boolean
  readonly localPort?: number
  /** The test expects a server on the shim's own TLS, which listens with `net.listen`. */
  readonly plain?: boolean
}

/** Installs the fake as `globalThis.orivon`; the caller deletes it afterwards. */
export function installFakeSecureOrivon (options: FakeSecureOptions = {}): FakeSecureOrivon {
  const server = createFakeTcpServer({ localAddress: '127.0.0.1', localPort: options.localPort ?? 8443 })
  const listenCalls: Array<Record<string, unknown>> = []
  const plainListenCalls: Array<Record<string, unknown>> = []
  ;(globalThis as { orivon?: Orivon }).orivon = {
    net: {
      listen: async (opts: Record<string, unknown>) => {
        plainListenCalls.push(opts)
        if (options.plain !== true) throw new Error('a secure server must not call plain listen')
        return server.server
      },
      listenSecure: async (opts: Record<string, unknown>) => {
        listenCalls.push(opts)
        if (options.reject !== undefined) throw options.reject
        if (options.denyNetwork === true && opts.scope === 'network') {
          throw Object.assign(new Error('tcp.listen.network is not granted'), { name: 'OrivonError', code: 'denied' })
        }
        return server.server
      }
    }
  } as unknown as Orivon
  return {
    listenCalls,
    plainListenCalls,
    server,
    deliver (handshake = {}, socket = {}) {
      const fake = createFakeTcpSocket(socket)
      const facts: AcceptedHandshake = { authorized: false, alpnProtocol: false, peerCertificate: null, servername: false, ...handshake }
      server.deliver(Object.assign(fake.socket, facts) as AcceptedSecureSocket)
      return fake
    }
  }
}
