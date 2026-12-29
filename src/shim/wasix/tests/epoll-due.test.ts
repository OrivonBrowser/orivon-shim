// An epoll over connections asks only the ones that told of a change, and still says what Linux says of each.

import { describe, expect, it } from 'vitest'
import { loopbackAddress } from '../kernel/sockets/address.js'
import { FamilyNet, familyNet } from '../kernel/sockets/family.js'
import { LinkEnd } from '../kernel/sockets/link.js'
import { Option, SocketOptions } from '../kernel/sockets/options.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { linuxSockets } from '../kernel/calls/linux-sockets.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { EPOLL, Epoll } from '../kernel/waiting/epoll.js'
import { host, testCall } from './support/kernel-call.js'

const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7)
const data = (fd: number): { ptr: number, fd: number, data1: number, data2: bigint } => ({ ptr: 0, fd, data1: 0, data2: 0n })
const held = (): boolean => true

function pair (net: FamilyNet, port = 1000): [TcpSocket, TcpSocket] {
  const at = (port: number): { address: ReturnType<typeof loopbackAddress>, port: number } => ({ address: loopbackAddress(4), port })
  const [one, other] = LinkEnd.pair(at(port), at(80))
  const sockets = [TcpSocket.connected(net, 4, new SocketOptions(), one, at(port), at(80)), TcpSocket.connected(net, 4, new SocketOptions(), other, at(80), at(port))] as [TcpSocket, TcpSocket]
  for (const socket of sockets) socket.flags = NONBLOCK
  return sockets
}

describe('an epoll over many connections', () => {
  it('asks the one that something came for, and none of those that are quiet', async () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const epoll = new Epoll()
    let asked = 0
    const pairs = Array.from({ length: 500 }, (_, index) => pair(net, 1000 + index))
    pairs.forEach(([, server], index) => {
      const readiness = server.readiness.bind(server)
      server.readiness = () => { asked++; return readiness() }
      epoll.add(index, server, EPOLL.IN, data(index), held)
    })
    expect(epoll.take(1000)).toEqual([])
    asked = 0
    for (let round = 0; round < 20; round++) {
      const at = (round * 37) % 500
      const [client, server] = pairs[at] as [TcpSocket, TcpSocket]
      await client.write(call, bytes(3))
      expect(epoll.take(1000).map((report) => report.data.fd)).toEqual([at])
      // Level-triggered: it is told again until what came is read.
      expect(epoll.take(1000).map((report) => report.data.fd)).toEqual([at])
      expect((await server.read(call, 10)).length).toBe(3)
      expect(epoll.take(1000)).toEqual([])
    }
    expect(asked).toBeLessThanOrEqual(100)
  })

  it('tells each of several that are ready in turn, however few are asked for', async () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const epoll = new Epoll()
    const pairs = [0, 1, 2].map((index) => pair(net, 1000 + index))
    pairs.forEach(([, server], index) => { epoll.add(index, server, EPOLL.IN, data(index), held) })
    for (const [client] of [...pairs].reverse()) await client.write(call, bytes(1))
    const told = Array.from({ length: 6 }, () => epoll.take(1)[0]?.data.fd)
    expect([...told].sort()).toEqual([0, 0, 1, 1, 2, 2])
    expect(new Set(told.slice(0, 3)).size).toBe(3)
  })

  it('tells first of what was ready first, also of a file that does not tell of every change', async () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const epoll = new Epoll()
    const quiet = pair(net, 900)[1]
    // As a signalfd: it stays among those a wait looks at.
    Object.defineProperty(quiet, 'tellsAll', { value: false })
    let ready = false
    let tell = (): void => {}
    const { onChange, readiness } = quiet
    quiet.onChange = (listener) => { tell = listener; return onChange.call(quiet, listener) }
    quiet.readiness = () => ({ ...readiness.call(quiet), readable: ready })
    epoll.add(99, quiet, EPOLL.IN, data(99), held)
    const pairs = [0, 1].map((index) => pair(net, 1000 + index))
    pairs.forEach(([, server], index) => { epoll.add(index, server, EPOLL.IN, data(index), held) })
    expect(epoll.take(8)).toEqual([])
    await pairs[1]?.[0].write(call, bytes(1))
    ready = true
    tell()
    await pairs[0]?.[0].write(call, bytes(1))
    tell()
    expect(epoll.take(1).map((report) => report.data.fd)).toEqual([1])
    expect(epoll.take(8).map((report) => report.data.fd)).toEqual([99, 0, 1])
  })

  it('tells an edge once, and again for what comes after', async () => {
    const call = testCall()
    const [client, server] = pair(familyNet(call.kernel))
    const epoll = new Epoll()
    epoll.add(3, server, EPOLL.IN | EPOLL.ET, data(3), held)
    const take = (): number[] => epoll.take(8).map((report) => report.events)
    expect(take()).toEqual([])
    await client.write(call, bytes(2))
    expect(take()).toEqual([EPOLL.IN])
    expect(take()).toEqual([])
    await client.write(call, bytes(2))
    expect(take()).toEqual([EPOLL.IN])
    client.shutdown(false, true)
    expect(take()).toEqual([EPOLL.IN])
    epoll.modify(3, server, EPOLL.IN | EPOLL.ET | EPOLL.ONESHOT, data(3))
    expect(take()).toEqual([EPOLL.IN])
    await server.read(call, 10)
    expect(take()).toEqual([])
    epoll.modify(3, server, EPOLL.IN, data(3))
    expect(take()).toEqual([EPOLL.IN])
  })

  it('tells of room again once the peer has read, and once the buffer is larger', async () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const [client, server] = pair(net)
    const epoll = new Epoll()
    epoll.add(3, client, EPOLL.OUT, data(3), held)
    let written = 0
    for (;;) {
      const part = await client.write(call, bytes(100_000)).catch(() => 0)
      if (part === 0) break
      written += part
    }
    expect(epoll.take(8)).toEqual([])
    // SO_SNDBUF.
    call.fds.add(client, { minimum: 3 })
    const value = call.place(4)
    call.memory.u32(value, 8 * 1024 * 1024)
    expect(await host(linuxSockets[208])(call, 3n, 0x7fffffffn, BigInt(Option.SEND_BUF_SIZE), BigInt(value), 4n, 0n)).toBe(0)
    expect(client.options.buffer(Option.SEND_BUF_SIZE)).toBeGreaterThan(written)
    expect(epoll.take(8).map((report) => report.events)).toEqual([EPOLL.OUT])
    for (;;) if (await client.write(call, bytes(1_000_000)).catch(() => 0) === 0) break
    expect(epoll.take(8)).toEqual([])
    while ((await server.read(call, 1_000_000).catch(() => bytes(0))).length > 0);
    expect(epoll.take(8).map((report) => report.events)).toEqual([EPOLL.OUT])
  })

  it('forgets one whose last descriptor has closed, and takes the same socket anew', async () => {
    const call = testCall()
    const [client, server] = pair(familyNet(call.kernel))
    const epoll = new Epoll()
    let open = true
    epoll.add(3, server, EPOLL.IN, data(3), () => open)
    await client.write(call, bytes(1))
    open = false
    expect(epoll.take(8)).toEqual([])
    expect(() => { epoll.modify(3, server, EPOLL.IN, data(3)) }).toThrow()
    epoll.add(3, server, EPOLL.IN, data(3), held)
    expect(epoll.take(8).length).toBe(1)
    open = false
    expect(() => { epoll.add(3, server, EPOLL.IN, data(3), held) }).toThrow()
  })

  it('lets go of closed ones as others come, with no wait between', () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const epoll = new Epoll()
    for (let index = 0; index < 1000; index++) {
      const [, server] = pair(net, index + 1)
      let open = true
      epoll.add(3, server, EPOLL.IN, data(3), () => open)
      open = false
    }
    expect(epoll.describe().length).toBeLessThan(130)
  })
})
