// The `blockList` option of a server: which accepted connection it closes, and what the app and the client see of it.
// The cases a real client can observe run Node's own `net.createServer` beside the shim's server (over real loopback
// sockets, tests/support/real-tcp-listen.ts), so what is asserted is Node's behaviour, measured on Node 24.11.1; the
// cases that need an address other than loopback, or a TLS handshake the browser finished, deliver fake connections.

import { BlockList as NodeBlockList, Server as RealServerClass, connect as realConnect, createServer as createRealServer, type Server as RealServer } from 'node:net'
import { createServer as createRealTlsServer } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { installFakeSecureOrivon } from '../../tests/support/fake-secure-orivon.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { BlockList } from '../block-list.js'
import { Server, createServerFactory } from '../server.js'
import { Socket } from '../socket.js'
import { createServer as createShimTlsServer, Server as ShimTlsServer } from '../tls.js'

afterEach(() => { delete (globalThis as { orivon?: Orivon }).orivon })

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** What a call throws, as `[name, code, message]`, or `'no throw'`. */
function thrownBy (call: () => unknown): unknown {
  try { call() } catch (error) { const { name, code, message } = error as { name: string, code?: string, message: string }; return [name, code, message] }
  return 'no throw'
}

/** What a client of a server on loopback sees, and what the server reports of it. */
async function observe (server: RealServer | Server, maxConnections?: number): Promise<{ server: string[], client: string[], open: number }> {
  const serverLog: string[] = []
  if (maxConnections !== undefined) server.maxConnections = maxConnections
  server.on('connection', () => serverLog.push('connection'))
  server.on('drop', () => serverLog.push('drop'))
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as { port: number }
  const client = realConnect({ port, host: '127.0.0.1' })
  const clientLog: string[] = []
  for (const event of ['connect', 'end', 'close']) client.on(event, () => clientLog.push(event))
  client.on('error', (error) => clientLog.push(`error ${(error as { code?: string }).code ?? ''}`))
  client.on('data', () => {})
  await Promise.race([new Promise<void>((resolve) => client.once('close', () => resolve())), sleep(300)])
  const open = await new Promise<number>((resolve) => { server.getConnections((_error, count) => resolve(count)) })
  client.destroy()
  await new Promise<void>((resolve) => { server.close(() => resolve()) })
  return { server: serverLog, client: clientLog, open }
}

const lists = (address: string): { shim: BlockList, node: NodeBlockList } => {
  const shim = new BlockList()
  const node = new NodeBlockList()
  shim.addAddress(address)
  node.addAddress(address)
  return { shim, node }
}

const shimServer = (options?: Record<string, unknown>): Server => createServerFactory(listenViaRealSocket())(options)

describe('the blockList option of net.createServer, checked as Node checks it', () => {
  const bad: unknown[] = [{}, [], 5, 'x', true, 1n, function named () {}, new Date(0), { check: () => true }]
  const falsy: unknown[] = [undefined, null, false, 0, '', Number.NaN, 0n]

  it('throws ERR_INVALID_ARG_TYPE from createServer and the constructor for a value that is no BlockList, with the text Node gives', () => {
    const create = createServerFactory(listenViaRealSocket())
    for (const value of bad) {
      const node = thrownBy(() => createRealServer({ blockList: value } as never))
      expect(node).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.stringContaining('The "options.blockList" property must be an net.BlockList. Received')])
      expect(thrownBy(() => create({ blockList: value }))).toEqual(node)
      expect(thrownBy(() => new Server(listenViaRealSocket(), { blockList: value }))).toEqual(thrownBy(() => new RealServerClass({ blockList: value } as never)))
      expect(thrownBy(() => create({ blockList: value }, () => {}))).toEqual(node)
    }
  })

  it('takes a falsy value as no option, and keeps no property for it', () => {
    for (const value of falsy) {
      const node = createRealServer({ blockList: value } as never)
      const shim = shimServer({ blockList: value })
      expect(Object.hasOwn(node, 'blockList')).toBe(false)
      expect(Object.hasOwn(shim, 'blockList')).toBe(false)
    }
  })

  it('keeps the list as the property blockList of the server, and none on the sockets it accepts', async () => {
    const { shim } = lists('10.9.9.9')
    expect(shimServer({ blockList: shim }).blockList).toBe(shim)
    expect(new Server(listenViaRealSocket(), { blockList: shim }).blockList).toBe(shim)

    const fake = createFakeTcpServer()
    const server = new Server(async () => fake.server, { blockList: shim })
    const accepted: Socket[] = []
    server.on('connection', (socket) => accepted.push(socket))
    server.listen(0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    fake.deliver(createFakeTcpSocket({ remoteAddress: '10.1.1.1' }).socket)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(accepted).toHaveLength(1)
    expect(Object.hasOwn(accepted[0] as Socket, 'blockList')).toBe(false)
    server.close()
  })
})

describe('a connection from an address the list holds', () => {
  it('is closed with no connection event and no drop, and the client sees the connection made and ended, as with Node', async () => {
    const { shim, node } = lists('127.0.0.1')
    const real = await observe(createRealServer({ blockList: node }))
    const shimmed = await observe(shimServer({ blockList: shim }))
    expect(real).toEqual({ server: [], client: ['connect', 'end', 'close'], open: 0 })
    expect(shimmed).toEqual(real)
  })

  it('is let through when the list holds another address', async () => {
    const { shim, node } = lists('127.0.0.2')
    const real = await observe(createRealServer({ blockList: node }))
    const shimmed = await observe(shimServer({ blockList: shim }))
    expect(real).toMatchObject({ server: ['connection'], open: 1 })
    // What the client logs after that is its own teardown, which the two servers time differently.
    expect(shimmed).toMatchObject({ server: ['connection'], open: 1 })
    expect(shimmed.client.slice(0, 1)).toEqual(['connect'])
  })

  it('is checked after maxConnections, so a connection past the cap is a drop whether or not the list holds it', async () => {
    const { shim, node } = lists('127.0.0.1')
    const real = await observe(createRealServer({ blockList: node }), 0)
    const shimmed = await observe(shimServer({ blockList: shim }), 0)
    expect(real.server).toEqual(['drop'])
    expect(shimmed).toEqual(real)
  })

  it('is checked against the property as it is when the connection arrives, so a list assigned later holds', async () => {
    const { shim, node } = lists('127.0.0.1')
    const nodeServer = createRealServer()
    ;(nodeServer as unknown as { blockList?: unknown }).blockList = node
    const shimmedServer = shimServer()
    shimmedServer.blockList = shim
    const real = await observe(nodeServer)
    const shimmed = await observe(shimmedServer)
    expect(real.server).toEqual([])
    expect(shimmed).toEqual(real)
  })

  it('is checked in its own family: an IPv6 address by an IPv6 rule, an IPv4 one by an IPv4 rule, and a mapped one by the IPv4 rule', async () => {
    const list = new BlockList()
    list.addAddress('2001:db8::1', 'ipv6')
    list.addSubnet('10.2.0.0', 16)
    const fake = createFakeTcpServer()
    const server = new Server(async () => fake.server, { blockList: list })
    const accepted: string[] = []
    server.on('connection', (socket: Socket) => accepted.push(socket.remoteAddress as string))
    server.on('drop', () => accepted.push('drop'))
    server.listen(0)
    await sleep(5)
    const sockets = ['2001:db8::1', '2001:db8::2', '10.2.3.4', '10.3.3.4', '::ffff:10.2.3.4', 'not an address'].map((remoteAddress) => createFakeTcpSocket({ remoteAddress }))
    for (const fakeSocket of sockets) {
      fake.deliver(fakeSocket.socket)
      await sleep(10)
    }
    expect(accepted).toEqual(['2001:db8::2', '10.3.3.4', 'not an address'])
    expect(sockets.map((fakeSocket) => fakeSocket.closed())).toEqual([true, false, true, false, true, false])
    server.close()
  })
})

describe('the blockList option of tls.createServer', () => {
  const options = { cert: 'CERT-PEM', key: 'KEY-PEM' }

  it('throws what net.createServer throws for a value that is no BlockList, and takes a falsy one for no option', () => {
    installFakeSecureOrivon()
    for (const value of [{}, 5, 'x', true]) {
      const node = thrownBy(() => createRealTlsServer({ blockList: value } as never))
      expect(node).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.stringContaining('The "options.blockList" property must be an net.BlockList. Received')])
      expect(thrownBy(() => createShimTlsServer({ ...options, blockList: value }))).toEqual(node)
    }
    for (const value of [undefined, null, false, 0, '']) {
      expect(thrownBy(() => createShimTlsServer({ ...options, blockList: value }))).toBe('no throw')
      expect(Object.hasOwn(createShimTlsServer({ ...options, blockList: value }), 'blockList')).toBe(false)
    }
  })

  it('closes a connection from an address the list holds with no connection and no secureConnection, and delivers the others', async () => {
    const fake = installFakeSecureOrivon()
    const list = new BlockList()
    list.addSubnet('10.1.0.0', 16)
    const server = createShimTlsServer({ ...options, blockList: list })
    expect(server).toBeInstanceOf(ShimTlsServer)
    expect(server.blockList).toBe(list)
    const events: string[] = []
    server.on('connection', (socket: Socket) => events.push(`connection ${socket.remoteAddress as string}`))
    server.on('secureConnection', (socket: Socket) => events.push(`secureConnection ${socket.remoteAddress as string}`))
    server.on('drop', () => events.push('drop'))
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })

    const blocked = fake.deliver({}, { remoteAddress: '10.1.2.3' })
    await sleep(10)
    const allowed = fake.deliver({}, { remoteAddress: '10.2.2.3' })
    await sleep(10)
    expect(events).toEqual(['connection 10.2.2.3', 'secureConnection 10.2.2.3'])
    expect(blocked.closed()).toBe(true)
    expect(allowed.closed()).toBe(false)
    server.close()
  })
})
