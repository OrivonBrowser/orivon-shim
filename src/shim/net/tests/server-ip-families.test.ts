// `listen` in a browser that opens IPv6 listeners (`family`): the versions asked for and `address()` for each form of
// host, as Node 24.11.1 answers them; an IPv4 peer of a listener of both versions reads `::ffff:a.b.c.d`; a port taken
// is Node's EADDRINUSE. The stand-in listens with Node's own sockets on loopback and reports peers in the plain form, as
// the browser does. A browser without the option is what the other server tests run in.

import { createServer as nodeServer, connect as nodeConnect, type AddressInfo, type Server as NodeServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { TcpServer, TcpSocket } from '../../../contracts/handles.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
interface Asked { port: number, scope?: string, family?: string }

const opened: NodeServer[] = []
const asked: Asked[] = []

/** A listener on loopback standing for one of every interface: it reports `::` or `0.0.0.0` by what was asked. */
async function listen (options: Asked): Promise<TcpServer> {
  asked.push({ ...options })
  const network = options.scope === 'network'
  const six = options.family === 'ipv6' || options.family === 'both'
  const server = nodeServer()
  opened.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => { reject(Object.assign(new Error('taken'), { name: 'OrivonError', code: 'limit', platformCode: error.code })) })
    server.listen(options.port, '127.0.0.1', resolve)
  })
  let deliver: ReadableStreamDefaultController<TcpSocket>
  const connections = new ReadableStream<TcpSocket>({ start: (controller) => { deliver = controller } }, { highWaterMark: 0 })
  server.on('connection', (socket) => {
    deliver.enqueue({
      id: 'accepted', closed: new Promise<void>(() => {}), close: async () => { socket.destroy() },
      remoteAddress: '127.0.0.1', remotePort: socket.remotePort as number, localAddress: '127.0.0.1', localPort: socket.localPort as number,
      readable: new ReadableStream(), writable: new WritableStream(),
      setNoDelay: async () => {}, setKeepAlive: async () => {}
    } as unknown as TcpSocket)
  })
  return {
    id: 'server', closed: new Promise<void>(() => {}), connections,
    localAddress: six ? (network ? '::' : '::1') : (network ? '0.0.0.0' : '127.0.0.1'),
    localPort: (server.address() as AddressInfo).port,
    close: async () => { server.close() }
  } as unknown as TcpServer
}

function install (families = true, open = listen): void {
  ;(globalThis as GlobalWithOrivon).orivon = { net: { listen: open, ...(families ? { localAddresses: async () => [] } : {}) } } as unknown as Orivon
}

afterEach(() => {
  for (const server of opened.splice(0)) server.close()
  asked.length = 0
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const load = async (): Promise<typeof import('../net.js')> => await import('../net.js')

async function listening (options: Record<string, unknown>): Promise<import('../server.js').Server> {
  const net = await load()
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options, resolve) })
  return server
}

describe('listen in a browser with IPv6 listeners', () => {
  it.each([
    [{}, 'both', '::', 'IPv6'],
    [{ host: '::' }, 'both', '::', 'IPv6'],
    [{ ipv6Only: true }, 'ipv6', '::', 'IPv6'],
    [{ host: '::', ipv6Only: true }, 'ipv6', '::', 'IPv6'],
    [{ host: '::1' }, 'ipv6', '::1', 'IPv6'],
    [{ host: '0.0.0.0' }, undefined, '0.0.0.0', 'IPv4'],
    [{ host: '127.0.0.1', ipv6Only: true }, undefined, '127.0.0.1', 'IPv4']
  ] as const)('%o asks for %s and address() answers %s', async (options, family, address, name) => {
    install()
    const server = await listening({ port: 0, ...options })
    expect(asked[0]?.family).toBe(family)
    expect(server.address()).toMatchObject({ address, family: name })
    server.close()
  })

  it('answers address() before the listen is answered as Node does with no host', async () => {
    install()
    const net = await load()
    const server = net.createServer().listen(0)
    expect(server.address()).toMatchObject({ address: '::', family: 'IPv6' })
    server.close()
  })

  it('reports an IPv4 peer of a listener of both versions as ::ffff:a.b.c.d, and a block list sees it', async () => {
    install()
    const net = await load()
    const server = await listening({ port: 0 })
    const accepted = new Promise<import('../socket.js').Socket>((resolve) => { server.once('connection', resolve) })
    const client = nodeConnect((server.address() as { port: number }).port, '127.0.0.1')
    const socket = await accepted
    expect([socket.remoteAddress, socket.remoteFamily, socket.localAddress, socket.localFamily]).toEqual(['::ffff:127.0.0.1', 'IPv6', '::ffff:127.0.0.1', 'IPv6'])
    const list = new net.BlockList()
    list.addAddress('127.0.0.1')
    server.blockList = list
    let seen = 0
    server.on('connection', () => { seen++ })
    const refused = nodeConnect((server.address() as { port: number }).port, '127.0.0.1')
    await new Promise((resolve) => { refused.once('close', resolve); refused.on('error', () => {}) })
    expect(seen).toBe(0)
    client.destroy()
    server.close()
  })

  it('reads a port taken as EADDRINUSE at ::', async () => {
    install()
    const first = await listening({ port: 0 })
    const { port } = first.address() as { port: number }
    vi.resetModules()
    await expect(listening({ port })).rejects.toMatchObject({ code: 'EADDRINUSE', address: '::', message: `listen EADDRINUSE: address already in use :::${String(port)}` })
    first.close()
  })

  it('asks a browser without the option for nothing new', async () => {
    install(false)
    const server = await listening({ port: 0, ipv6Only: true })
    expect(asked[0]).toEqual({ port: 0, scope: 'network' })
    expect(server.address()).toMatchObject({ address: '0.0.0.0', family: 'IPv4' })
    server.close()
  })
})
