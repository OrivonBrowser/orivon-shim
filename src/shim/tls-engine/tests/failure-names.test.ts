// What a handshake that fails leaves behind, beside Node: the server name on each side, and the code of an error the
// handle under the engine raises.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from './fixtures/certs.js'

type Tls = typeof nodeTls

let shim: Tls
const closers: Array<() => void> = []
const PAIR = { key: certs.SERVER_KEY, cert: certs.SERVER_CERT }

function install (net: Record<string, unknown>): void {
  ;(globalThis as { orivon?: unknown }).orivon = { net } as unknown as Orivon
}

beforeEach(async () => {
  vi.resetModules()
  install({ listen: listenViaRealSocket(), connect: connectViaRealSocket() })
  shim = await import('../../net/tls.js') as unknown as Tls
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
})

async function refusedName (tls: Tls): Promise<{ server: unknown, client: unknown }> {
  let serverName: unknown
  const server = tls.createServer({ ...PAIR, SNICallback: (name, done) => { done(new Error(`no ${name}`)) } })
  const failed = new Promise<void>((resolve) => {
    server.on('tlsClientError', (_error, socket: nodeTls.TLSSocket) => { serverName = socket.servername; resolve() })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { server.close() })
  // `minDHSize` takes the shim's client to its own TLS.
  const socket = tls.connect({ port: (server.address() as nodeNet.AddressInfo).port, host: '127.0.0.1', servername: 'x.test', rejectUnauthorized: false, minDHSize: 1024 })
  const closed = new Promise<void>((resolve) => { socket.on('error', () => {}); socket.on('close', () => { resolve() }) })
  await Promise.all([failed, closed])
  return { server: serverName, client: socket.servername }
}

describe('a handshake that fails', () => {
  it('leaves the server socket the name asked for and the client none, as Node does', async () => {
    const node = await refusedName(nodeTls)
    expect(node).toEqual({ server: 'x.test', client: null })
    expect(await refusedName(shim)).toEqual(node)
  })

  it('reports a connection the handle reset as ECONNRESET from a read', async () => {
    const fake = createFakeTcpSocket({ remotePort: 443 })
    install({ connect: async () => fake.socket })
    const socket = shim.connect({ port: 443, host: 'localhost', minDHSize: 1024 })
    const failure = new Promise<NodeJS.ErrnoException>((resolve) => { socket.on('error', resolve) })
    await vi.waitFor(() => { expect(fake.written.length).toBeGreaterThan(0) })
    fake.fail('unreachable', 'the connection failed', 'ECONNRESET')
    expect(await failure).toMatchObject({ code: 'ECONNRESET', syscall: 'read' })
  })

  it('takes a falsy `session` option as none, as Node does', async () => {
    const connected = async (tls: Tls): Promise<string> => {
      const server = tls.createServer(PAIR, (socket) => { socket.end() })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      closers.push(() => { server.close() })
      const socket = tls.connect({ port: (server.address() as nodeNet.AddressInfo).port, host: '127.0.0.1', rejectUnauthorized: false, minDHSize: 1024, session: false as unknown as Buffer })
      return await new Promise((resolve) => {
        socket.on('secureConnect', () => { socket.destroy(); resolve('secure') })
        socket.on('error', (error) => { resolve(error.message) })
      })
    }
    expect(await connected(nodeTls)).toBe('secure')
    expect(await connected(shim)).toBe('secure')
  })
})
