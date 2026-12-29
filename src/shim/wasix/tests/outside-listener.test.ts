// Who holds the listener or the socket of orivon.net that sockets of a family share on one port: it lasts while any of
// them does, and accepted connections outlive the listener that took them.

import { describe, expect, it } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { Budget } from '../kernel/budget.js'
import { E } from '../kernel/errno.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { Option } from '../kernel/sockets/options.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import { errnoOf, testCall } from './support/kernel-call.js'

const ANY = { tag: 'ipv4' as const, val: [0, 0, 0, 0] as const }
const ANY6 = { tag: 'ipv6' as const, val: [0, 0, 0, 0, 0, 0, 0, 0] as const }
const at = (port: number, six = false): never => ({ address: six ? ANY6 : ANY, port }) as never
const turns = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 20)) }

/** orivon.net as far as these sockets use it: one listener or UDP socket per port, whoever asks. */
function outside (): { net: SocketNet, open: Set<string>, connect: (port: number) => Promise<{ closed: boolean }>, datagram: (port: number, text: string, from?: number) => void, sent: string[] } {
  const open = new Set<string>()
  const taken = (): Error => Object.assign(new Error('in use'), { code: 'limit', platformCode: 'EADDRINUSE' })
  const servers = new Map<number, { push: (value: unknown) => void, connections: Set<() => void> }>()
  const udps = new Map<number, (value: unknown) => void>()
  const sent: string[] = []
  let next = 40000
  const listen = async ({ port: asked }: { port: number }): Promise<unknown> => {
    const port = asked === 0 ? next++ : asked
    const key = `tcp:${port}`
    if (open.has(key)) throw taken()
    open.add(key)
    let controller!: ReadableStreamDefaultController<unknown>
    const connections = new ReadableStream<unknown>({ start: (c) => { controller = c } })
    const given = new Set<() => void>()
    servers.set(port, { push: (value) => { controller.enqueue(value) }, connections: given })
    const close = async (): Promise<void> => {
      open.delete(key)
      servers.delete(port)
      for (const end of given) end()
      try { controller.close() } catch {}
    }
    return { connections, localAddress: '0.0.0.0', localPort: port, close }
  }
  const udpBind = async ({ port: asked }: { port: number }): Promise<unknown> => {
    const port = asked === 0 ? next++ : asked
    const key = `udp:${port}`
    if (open.has(key)) throw taken()
    open.add(key)
    let controller!: ReadableStreamDefaultController<unknown>
    let shut = false
    const readable = new ReadableStream<unknown>({ start: (c) => { controller = c } })
    udps.set(port, (value) => { if (!shut) controller.enqueue(value) })
    const writable = new WritableStream<{ data: Uint8Array }>({ write: ({ data }) => { if (shut) throw new Error('closed'); sent.push(new TextDecoder().decode(data)) } })
    const close = async (): Promise<void> => { shut = true; open.delete(key); udps.delete(port); try { controller.close() } catch {} }
    return { readable, writable, refusals: new ReadableStream(), localAddress: '0.0.0.0', localPort: port, close }
  }
  const connect = async (port: number): Promise<{ closed: boolean }> => {
    const server = servers.get(port)
    const state = { closed: false }
    if (server === undefined) { state.closed = true; return state }
    let done!: () => void
    const closed = new Promise<void>((resolve) => { done = resolve })
    const end = (): void => { state.closed = true; done() }
    server.connections.add(end)
    server.push({
      readable: new ReadableStream(), writable: new WritableStream(), closed,
      remoteAddress: '10.0.0.2', remotePort: 5000, localAddress: '10.0.0.1', localPort: port,
      close: async () => { end() }, setNoDelay: async () => {}, setKeepAlive: async () => {}
    })
    await turns()
    return state
  }
  const datagram = (port: number, text: string, from = 6000): void => { udps.get(port)?.({ data: new TextEncoder().encode(text), address: '10.0.0.2', port: from, family: 'IPv4' }) }
  return { net: { listen, udpBind, connect: async () => { throw Object.assign(new Error('x'), { code: 'connection-refused', platformCode: 'ECONNREFUSED' }) }, lookup: async () => [] } as unknown as SocketNet, open, connect, datagram, sent }
}

const call = testCall()

async function listener (family: FamilyNet, port: number, { reuse = false, six = false, only = false } = {}): Promise<TcpSocket> {
  const socket = new TcpSocket(family, six ? 6 : 4)
  if (reuse) socket.setFlag(Option.REUSE_PORT, true)
  if (only) socket.setFlag(Option.ONLY_V6, true)
  await socket.bind(call, at(port, six))
  await socket.listen(call, 5)
  return socket
}

const accepts = async (socket: TcpSocket): Promise<number> => await errnoOf(async () => await socket.accept(call, true))

describe('listeners that share a port', () => {
  it('stay reachable from outside when the first of them closes', async () => {
    const world = outside()
    const family = new FamilyNet(world.net, new Budget())
    const first = await listener(family, 8080, { reuse: true })
    const second = await listener(family, 8080, { reuse: true })
    first.release()
    await turns()
    const client = await world.connect(8080)
    expect(client.closed).toBe(false)
    expect(await accepts(second)).toBe(0)
    second.release()
    await turns()
  })

  it.each([[8086, 'a port of its own'], [0, 'any port']])('are reached at 127.0.0.1 when bound to :: on %i, %s, where the site was given the loopback alone', async (port) => {
    const world = outside()
    const listen = world.net.listen.bind(world.net)
    const local = { ...world.net, listen: async (asked: never) => ({ ...await listen(asked), localAddress: '127.0.0.1' }) } as unknown as SocketNet
    const reach = async (only: boolean, to: typeof ANY | typeof ANY6): Promise<number> => {
      const family = new FamilyNet(local, new Budget())
      const server = await listener(family, port, { six: true, only })
      const caller = new TcpSocket(family, to.tag === 'ipv4' ? 4 : 6)
      const got = await errnoOf(async () => await caller.connect(call, { address: to, port: server.localEndpoint()?.port } as never))
      caller.release()
      server.release()
      await turns()
      return got
    }
    expect(await reach(false, { tag: 'ipv4', val: [127, 0, 0, 1] } as never)).toBe(0)
    expect(await reach(false, { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0, 0, 1] } as never)).toBe(0)
    expect(await reach(true, { tag: 'ipv4', val: [127, 0, 0, 1] } as never)).toBe(E.CONNREFUSED)
  })

  it('keep what was accepted, and listen again while a client is still connected', async () => {
    const world = outside()
    const family = new FamilyNet(world.net, new Budget())
    const old = await listener(family, 8081)
    const client = await world.connect(8081)
    const { file } = await old.accept(call, true)
    old.release()
    await turns()
    expect(client.closed).toBe(false)
    const caller = new TcpSocket(family, 4)
    expect(await errnoOf(async () => await caller.connect(call, { address: { tag: 'ipv4', val: [127, 0, 0, 1] }, port: 8081 }))).toBe(E.CONNREFUSED)
    const next = await listener(family, 8081)
    await world.connect(8081)
    const second = await next.accept(call, true)
    expect(client.closed).toBe(false)
    next.release()
    void second.file.release()
    void file.release()
    await turns()
    expect(world.open.has('tcp:8081')).toBe(false)
  })

  it('give a listener on the loopback nothing from the network, over one that was open to it', async () => {
    const world = outside()
    const family = new FamilyNet(world.net, new Budget())
    const old = await listener(family, 8084)
    await world.connect(8084)
    const { file } = await old.accept(call, true)
    old.release()
    const narrow = new TcpSocket(family, 4)
    await narrow.bind(call, { address: { tag: 'ipv4', val: [127, 0, 0, 1] }, port: 8084 } as never)
    await narrow.listen(call, 5)
    const client = await world.connect(8084)
    expect(client.closed).toBe(true)
    expect(await accepts(narrow)).not.toBe(0)
    narrow.release()
    void file.release()
    await turns()
  })

  it('give up the port when the last of them closes', async () => {
    const world = outside()
    const family = new FamilyNet(world.net, new Budget())
    const first = await listener(family, 8082, { reuse: true })
    const second = await listener(family, 8082, { reuse: true })
    first.release()
    second.release()
    await turns()
    expect(world.open.has('tcp:8082')).toBe(false)
  })

  it('tell the truth when another application holds the port', async () => {
    const world = outside()
    world.open.add('tcp:8083')
    const family = new FamilyNet(world.net, new Budget())
    const six = new TcpSocket(family, 6)
    six.setFlag(Option.ONLY_V6, true)
    const four = new TcpSocket(family, 4)
    await six.bind(call, at(8083, true))
    await four.bind(call, at(8083))
    expect(await errnoOf(async () => await six.listen(call, 1))).toBe(E.ADDRINUSE)
    expect(await errnoOf(async () => await four.listen(call, 1))).toBe(E.ADDRINUSE)
    const a = new TcpSocket(family, 4)
    const b = new TcpSocket(family, 4)
    a.setFlag(Option.REUSE_PORT, true)
    b.setFlag(Option.REUSE_PORT, true)
    world.open.add('tcp:8084')
    await a.bind(call, at(8084))
    await b.bind(call, at(8084))
    expect(await errnoOf(async () => await a.listen(call, 1))).toBe(E.ADDRINUSE)
  })
})

describe('UDP sockets that share a port', () => {
  it('go on hearing and sending when the first of them closes', async () => {
    const world = outside()
    const family = new FamilyNet(world.net, new Budget())
    const make = async (): Promise<UdpSocket> => {
      const socket = new UdpSocket(family, 4)
      socket.setFlag(Option.REUSE_PORT, true)
      await socket.bind(call, at(9000))
      return socket
    }
    const first = await make()
    const second = await make()
    first.release()
    await turns()
    world.datagram(9000, 'still here')
    await turns()
    const got = await second.recv(call, 100, { dontWait: true })
    expect(new TextDecoder().decode(got.data)).toBe('still here')
    await second.send(call, new TextEncoder().encode('reply'), { to: { address: { tag: 'ipv4', val: [10, 0, 0, 2] }, port: 6000 } })
    await turns()
    expect(world.sent).toEqual(['reply'])
    second.release()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(world.open.has('udp:9000')).toBe(false)
  })
})

describe('a listen that failed', () => {
  it('asks outside again when the program listens again', async () => {
    const world = outside()
    world.open.add('tcp:8090')
    const family = new FamilyNet(world.net, new Budget())
    const socket = new TcpSocket(family, 4)
    await socket.bind(call, at(8090))
    expect(await errnoOf(async () => await socket.listen(call, 1))).toBe(E.ADDRINUSE)
    expect(await errnoOf(async () => await socket.listen(call, 1))).toBe(E.ADDRINUSE)
    world.open.delete('tcp:8090')
    await socket.listen(call, 1)
    expect((await world.connect(8090)).closed).toBe(false)
    socket.release()
    await turns()
  })
})

describe('binds made at the same moment', () => {
  const peer = { to: { address: { tag: 'ipv4' as const, val: [10, 0, 0, 2] as const }, port: 6000 } } as never
  const text = new TextEncoder().encode('x')

  it('give two first sends on a UDP socket one outside socket', async () => {
    const world = outside()
    const socket = new UdpSocket(new FamilyNet(world.net, new Budget()), 4)
    await Promise.all([socket.send(call, text, peer), socket.send(call, text, peer)])
    expect(world.open.size).toBe(1)
    socket.release()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(world.open.size).toBe(0)
  })

  it('give a UDP bind and a send one outside socket', async () => {
    const world = outside()
    const socket = new UdpSocket(new FamilyNet(world.net, new Budget()), 4)
    const bound = errnoOf(async () => await socket.bind(call, at(0)))
    await socket.send(call, text, peer)
    await bound
    expect(world.open.size).toBe(1)
    socket.release()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(world.open.size).toBe(0)
  })

  it('refuse the second of two TCP binds', async () => {
    const world = outside()
    const socket = new TcpSocket(new FamilyNet(world.net, new Budget()), 4)
    const answers = await Promise.all([1, 2].map(async () => await errnoOf(async () => await socket.bind(call, at(0)))))
    expect(answers.filter((errno) => errno === E.INVAL)).toHaveLength(1)
    expect(world.open.size).toBe(1)
    socket.release()
    await turns()
    expect(world.open.size).toBe(0)
  })
})
