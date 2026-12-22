// net/tls.ts's Server over orivon.net.listen: what the listening side does besides the handshake, which
// ../../tls-engine/tests/server.test.ts measures beside Node. The scope it listens at, its failures to listen, the
// options its accepted sockets take and what close() waits for.

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
// The page's Buffer (the `buffer` package, as the shim itself imports it), not Node's.
import { Buffer as PageBuffer } from 'buffer'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

const PAIR = { cert: certs.SERVER_CERT, key: certs.SERVER_KEY }
const closers: Array<() => void> = []

/** Loaded after each reset with the shim's own modules: a class imported at the top would be another instance. */
async function tlsModule (): Promise<typeof import('../tls.js')> {
  return await import('../tls.js')
}

function install (listen: (opts: { port: number, scope: string }) => Promise<unknown>): void {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { listen } } as unknown as Orivon
}

/** A listen that answers a fake listener, recording what it was asked. */
function fakeListen (answer: (opts: { port: number, scope: string }) => void = () => {}): Array<{ port: number, scope: string }> {
  const calls: Array<{ port: number, scope: string }> = []
  const fake = createFakeTcpServer({ localAddress: '127.0.0.1', localPort: 8443 })
  install(async (opts) => {
    calls.push(opts)
    answer(opts)
    return fake.server
  })
  return calls
}

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
  vi.resetModules()
})

function listening (server: { listen: (...args: any[]) => unknown, once: (event: string, fn: () => void) => unknown }, ...args: unknown[]): Promise<void> {
  return new Promise((resolve) => { server.once('listening', resolve); server.listen(...args) })
}

async function realServer (options: Record<string, unknown> = {}, handler?: (socket: any) => void): Promise<{ server: any, port: number }> {
  install(listenViaRealSocket() as never)
  const tls = await tlsModule()
  const server = tls.createServer({ ...PAIR, ...options }, handler as never)
  await listening(server, 0, '127.0.0.1')
  closers.push(() => { server.close() })
  return { server, port: (server.address() as nodeNet.AddressInfo).port }
}

describe('tls.createServer listens with orivon.net.listen', () => {
  it('asks at the scope net.Server does: every interface by default, narrowed to loopback when only the local grant is held', async () => {
    const calls = fakeListen((opts) => {
      if (opts.scope === 'network') throw Object.assign(new Error('tcp.listen.network is not granted'), { name: 'OrivonError', code: 'denied' })
    })
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    await listening(server, 8443)

    expect(calls.map((call) => call.scope)).toEqual(['network', 'local'])
    expect(server.address()).toEqual({ address: '127.0.0.1', port: 8443, family: 'IPv4' })
    server.close()
  })

  it('refuses a host the browser cannot bind, as net.Server does', async () => {
    fakeListen()
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    const unavailable = new Promise<Error & { code?: string }>((resolve) => server.once('error', resolve))
    server.listen(8443, '192.168.1.20')
    expect((await unavailable).code).toBe('EADDRNOTAVAIL')
  })

  it('listens at a local path without asking the browser for a port', async () => {
    const calls = fakeListen()
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    await listening(server, '/tmp/app.sock')
    expect(server.address()).toBe('/tmp/app.sock')
    expect(calls).toEqual([])
    server.close()
  })

  it('is a net.Server, and its methods of certificates and tickets work before and after it listens', async () => {
    const calls = fakeListen()
    const tls = await tlsModule()
    const { Server: NetServer } = await import('../server.js')
    const server = new tls.Server(PAIR)
    expect(server).toBeInstanceOf(NetServer)
    expect(tls.default.Server).toBe(tls.Server)
    expect(tls.default.createServer).toBe(tls.createServer)
    server.setTicketKeys(PageBuffer.alloc(48, 7))
    await listening(server, 8443, '127.0.0.1')
    server.addContext('a.example', PAIR)
    expect(server.getTicketKeys()).toEqual(PageBuffer.alloc(48, 7))
    // A new context has new keys, as in Node, unless the options name them; the ones a server was given it keeps.
    server.setSecureContext(PAIR)
    expect(server.getTicketKeys()).not.toEqual(PageBuffer.alloc(48, 7))
    server.setSecureContext({ ...PAIR, ticketKeys: PageBuffer.alloc(48, 8) })
    server.setSecureContext(PAIR)
    expect(server.getTicketKeys()).toEqual(PageBuffer.alloc(48, 8))
    server.setTicketKeys(PageBuffer.alloc(48, 9))
    expect(server.getTicketKeys()).toEqual(PageBuffer.alloc(48, 9))
    expect(calls).toHaveLength(1)
    server.close()
  })
})

describe('an accepted connection', () => {
  it('takes allowHalfOpen, noDelay and keepAlive, as net.createServer does', async () => {
    const accepted: any[] = []
    const { port } = await realServer({ allowHalfOpen: true, noDelay: true, keepAlive: true }, (socket) => { accepted.push(socket) })
    const client = nodeTls.connect({ port, host: '127.0.0.1', ca: certs.CA, servername: 'localhost' })
    await vi.waitFor(() => expect(accepted).toHaveLength(1))

    expect(accepted[0].allowHalfOpen).toBe(true)
    expect(accepted[0].encrypted).toBe(true)
    expect(accepted[0].remoteAddress).toBe('127.0.0.1')
    expect(accepted[0].remotePort).toBe(client.localPort)
    expect(accepted[0].connecting).toBe(false)
    client.destroy()
  })

  it('stays open through the server\'s close(), which completes once it ends, and counts as a connection until it does', async () => {
    const accepted: any[] = []
    const { server, port } = await realServer({}, (socket) => { accepted.push(socket); socket.on('data', () => {}) })
    const client = nodeTls.connect({ port, host: '127.0.0.1', ca: certs.CA, servername: 'localhost' })
    await vi.waitFor(() => expect(accepted).toHaveLength(1))

    expect(await new Promise((resolve) => server.getConnections((_error: unknown, count: number) => resolve(count)))).toBe(1)
    let done = false
    const closed = new Promise<void>((resolve) => server.close(() => { done = true; resolve() }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect([done, accepted[0].destroyed, client.destroyed]).toEqual([false, false, false])
    client.end()
    await closed
  })
})

describe('a listen that fails is an \'error\' event, never a throw out of listen()', () => {
  it('a grant the app does not hold', async () => {
    const denied = Object.assign(new Error('tcp.listen.local is not granted'), { name: 'OrivonError', code: 'denied' })
    install(async () => { throw denied })
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    const error = new Promise<Error & { code?: string }>((resolve) => server.once('error', resolve))
    server.listen(8443, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EACCES', orivonCode: 'denied' })
  })

  it('a port that is taken, worded as Node words it', async () => {
    const taken = Object.assign(new Error('no free port in the granted range'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
    install(async () => { throw taken })
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    server.listen(9000, '127.0.0.1')
    expect(await error).toMatchObject({ code: 'EADDRINUSE', errno: -98, syscall: 'listen', message: 'listen EADDRINUSE: address already in use 127.0.0.1:9000' })
  })

  it('a page with no orivon yet', async () => {
    const tls = await tlsModule()
    const server = tls.createServer(PAIR)
    const error = new Promise<Error>((resolve) => server.once('error', resolve))
    expect(() => server.listen(8443, '127.0.0.1')).not.toThrow()
    expect((await error).message).toMatch(/window\.orivon is not present/)
  })
})
