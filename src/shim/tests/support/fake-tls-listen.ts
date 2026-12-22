// A fake `orivon.net.listen` for a secure server (net/tls.ts, http/https-server.ts): the listener is a real
// highWaterMark: 0 stream (fake-tcp-server.ts), and `deliver()` hands the server a fake socket whose other end is a
// Node TLS client, so a test chooses the peer's address and reads what each side did. Under tests/support/, not
// tests/, so vitest.config.ts's `include` never picks it up as a test.

import { connect, type ConnectionOptions, type TLSSocket } from 'node:tls'
import { Duplex } from 'node:stream'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeTcpServer, type FakeTcpServer } from './fake-tcp-server.js'
import { createFakeTcpSocket, type FakeTcpSocket, type FakeTcpSocketOptions } from './fake-tcp-socket.js'
import { CA, SERVER_CERT, SERVER_KEY } from '../../tls-engine/tests/fixtures/certs.js'

/** A certificate and key a server under test can serve, signed by the `CA` the peer trusts. */
export const SERVER_PAIR = { cert: SERVER_CERT, key: SERVER_KEY }

export interface FakeTlsPeer {
  /** The server's end, as the broker would hand it over. */
  readonly fake: FakeTcpSocket
  /** The client's end. */
  readonly client: TLSSocket
  /** What the client has read, as text. */
  received (): string
}

export interface FakeTlsListen {
  /** The arguments of every `listen` call, in order. */
  readonly listenCalls: Array<Record<string, unknown>>
  readonly server: FakeTcpServer
  deliver (socket?: FakeTcpSocketOptions, client?: ConnectionOptions): FakeTlsPeer
}

/** Installs the fake as `globalThis.orivon`; the caller deletes it afterwards. */
export function installFakeTlsListen (options: { readonly reject?: Error, readonly localPort?: number } = {}): FakeTlsListen {
  const server = createFakeTcpServer({ localAddress: '127.0.0.1', localPort: options.localPort ?? 8443 })
  const listenCalls: Array<Record<string, unknown>> = []
  ;(globalThis as { orivon?: Orivon }).orivon = {
    net: {
      listen: async (opts: Record<string, unknown>) => {
        listenCalls.push(opts)
        if (options.reject !== undefined) throw options.reject
        return server.server
      }
    }
  } as unknown as Orivon
  return {
    listenCalls,
    server,
    deliver (socketOptions = {}, clientOptions = {}) {
      const fake = createFakeTcpSocket(socketOptions)
      const chunks: Buffer[] = []
      const wire = new Duplex({
        read () {},
        write (chunk: Buffer, _encoding, callback) {
          if (!fake.closed()) fake.push(new Uint8Array(chunk))
          callback()
        }
      })
      const push = fake.written.push.bind(fake.written)
      fake.written.push = (...written: Uint8Array[]) => {
        for (const chunk of written) wire.push(Buffer.from(chunk))
        return push(...written)
      }
      const client = connect({ socket: wire, ca: CA, servername: 'localhost', ...clientOptions })
      client.on('data', (chunk) => { chunks.push(chunk) })
      client.on('error', () => {})
      server.deliver(fake.socket)
      return { fake, client, received: () => Buffer.concat(chunks).toString() }
    }
  }
}
