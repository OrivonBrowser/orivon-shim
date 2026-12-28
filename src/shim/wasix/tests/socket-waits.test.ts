// What a waiter on a socket, a timer or a queue is told, driven by the order of events.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { linuxSockets } from '../kernel/calls/linux-sockets.js'
import { socketsCalls } from '../kernel/calls/sockets.js'
import { E } from '../kernel/errno.js'
import { Inotify } from '../kernel/events/inotify.js'
import { IN } from '../kernel/events/masks.js'
import { TimerFile } from '../kernel/events/timer-file.js'
import { credentialsOf } from '../kernel/sockets/ancillary.js'
import { FamilyNet, familyNet } from '../kernel/sockets/family.js'
import { NETLINK, NetlinkSocket } from '../kernel/sockets/netlink.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { mapped } from '../kernel/sockets/address.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { createSocketPair, UnixSocket } from '../kernel/sockets/unix.js'
import { EPOLL, Epoll } from '../kernel/waiting/epoll.js'
import { createPipe } from '../kernel/waiting/pipe.js'
import type { IpAddress } from '../../wasi-p2/addresses.js'
import { errnoOf, host, settled, testCall, type TestCall } from './support/kernel-call.js'

const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7)
const data = { ptr: 0, fd: 3, data1: 0, data2: 0n }

async function listener (call: TestCall, name: string, backlog: number): Promise<UnixSocket> {
  const server = new UnixSocket(familyNet(call.kernel), 'stream')
  await server.bindName(call, { kind: 'abstract', name })
  await server.listen(call, backlog)
  return server
}

async function connect (call: TestCall, name: string): Promise<void> {
  await new UnixSocket(familyNet(call.kernel), 'stream').connectName(call, { kind: 'abstract', name }, credentialsOf(call.process))
}

describe('a Unix connect that waits for room in the backlog', () => {
  it('goes on once the listener accepts', async () => {
    const call = testCall()
    const server = await listener(call, 'a', 1)
    await connect(call, 'a')
    await connect(call, 'a')
    const third = connect(call, 'a')
    expect(await settled(third)).toBe(false)
    await server.accept(call)
    expect(await settled(third)).toBe(true)
    await third
  })

  it('is refused once the listener closes', async () => {
    const call = testCall()
    const server = await listener(call, 'b', 0)
    await connect(call, 'b')
    const second = connect(call, 'b')
    expect(await settled(second)).toBe(false)
    server.release()
    expect(await settled(second)).toBe(true)
    await expect(second).rejects.toMatchObject({ errno: E.CONNREFUSED })
  })
})

describe('a timerfd whose expiry is counted before its own timer fires', () => {
  let now = 1000
  const start = (): TimerFile => {
    now = 1000
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const timer = new TimerFile(1, false)
    timer.set(1010, 0)
    return timer
  }
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('is told to an edge-triggered epoll that another file woke', async () => {
    const timer = start()
    const epoll = new Epoll()
    epoll.add(3, timer, EPOLL.IN | EPOLL.ET, data, () => true)
    expect(epoll.take(8)).toEqual([])
    now = 1011
    expect(epoll.take(8).map((report) => report.events)).toEqual([EPOLL.IN])
    await vi.advanceTimersByTimeAsync(20)
    expect(epoll.take(8)).toEqual([])
  })

  it('reaches a blocked reader after another thread asked for the time left', async () => {
    const timer = start()
    const reading = timer.read(testCall(), 8)
    now = 1011
    timer.setting()
    await vi.advanceTimersByTimeAsync(20)
    expect(new DataView((await reading).buffer).getBigUint64(0, true)).toBe(1n)
  }, 2000)

  it('wakes both of two epolls that wait', async () => {
    const timer = start()
    const call = testCall()
    const waits = [new Epoll(), new Epoll()].map(async (epoll) => {
      epoll.add(3, timer, EPOLL.IN | EPOLL.ET, data, () => true)
      return await call.wait([epoll], () => { const got = epoll.take(8); return got.length > 0 ? got : undefined })
    })
    now = 1011
    timer.readiness()
    await vi.advanceTimersByTimeAsync(20)
    expect((await Promise.all(waits)).map((got) => got?.length)).toEqual([1, 1])
  }, 2000)
})

describe('POLLOUT of a connected Unix datagram socket', () => {
  async function connected (): Promise<{ call: TestCall, client: UnixSocket, server: UnixSocket }> {
    const call = testCall()
    const net = familyNet(call.kernel)
    const server = new UnixSocket(net, 'dgram')
    await server.bindName(call, { kind: 'abstract', name: 'log' })
    const client = new UnixSocket(net, 'dgram')
    await client.connectName(call, { kind: 'abstract', name: 'log' }, credentialsOf(call.process))
    client.flags = NONBLOCK
    return { call, client, server }
  }

  it('is told to an edge-triggered epoll and to two polls once the server has read', async () => {
    const { call, client, server } = await connected()
    const epoll = new Epoll()
    epoll.add(3, client, EPOLL.OUT | EPOLL.ET, data, () => true)
    expect(epoll.take(8)).toHaveLength(1)
    while (await errnoOf(async () => await client.send(call, bytes(4096), {})) === 0);
    expect(client.readiness().writable).toBe(false)
    expect(epoll.take(8)).toEqual([])
    const polls = [0, 1].map(async () => await call.wait([client], () => client.readiness().writable ? true : undefined))
    const waiting = call.wait([epoll], () => { const got = epoll.take(8); return got.length > 0 ? got : undefined })
    expect(await settled(waiting)).toBe(false)
    for (let i = 0; i < 64 && server.readiness().readable; i++) await server.recv(call, 65_536, {})
    expect(await settled(waiting)).toBe(true)
    expect(await Promise.all(polls)).toEqual([true, true])
  }, 2000)

  it('is not told while the message that did not fit still would not', async () => {
    const { call, client, server } = await connected()
    while (await errnoOf(async () => await client.send(call, bytes(8192), {})) === 0);
    expect(client.readiness().writable).toBe(false)
    await server.recv(call, 65_536, {})
    expect(await errnoOf(async () => await client.send(call, bytes(8192), {}))).toBe(0)
  })
})

describe('sock_send_file from a pipe', () => {
  it('waits for room in a full Unix socket, and says AGAIN where it may not wait', async () => {
    const call = testCall()
    const [out, far] = createSocketPair('stream')
    const [reading, writing] = createPipe()
    const outFd = call.fds.add(out)
    const inFd = call.fds.add(reading)
    out.flags = NONBLOCK
    while (await errnoOf(async () => await out.send(call, bytes(4096), {})) === 0);
    await writing.write(call, bytes(100))
    const sent = call.place(8)
    const send = async (): Promise<unknown> => await host(socketsCalls.sock_send_file)(call, outFd, inFd, 0n, 100n, sent)
    expect(await errnoOf(send)).toBe(E.AGAIN)
    out.flags = 0
    const sending = send()
    expect(await settled(sending)).toBe(false)
    await far.recv(call, 65_536, {})
    await writing.release()
    await sending
    expect(call.memory.readU64(sent)).toBe(100n)
  }, 2000)
})

describe('two threads that read one descriptor', () => {
  it('inotify: one gets the event and the other goes on waiting', async () => {
    const instance = new Inotify(false)
    const call = testCall()
    const reads = [instance.read(call, 4096), instance.read(call, 4096)] as const
    reads[1].catch(() => {})
    instance.queue(1, IN.CREATE, 0, 'a')
    expect((await reads[0]).length).toBe(32)
    expect(await settled(reads[1])).toBe(false)
    instance.queue(1, IN.DELETE, 0, 'a')
    expect((await reads[1]).length).toBe(32)
  }, 2000)

  it('netlink: each gets a message of its own', async () => {
    const call = testCall()
    const socket = new NetlinkSocket(new FamilyNet(undefined), NETLINK.ROUTE, 3)
    const reads = [socket.recv(call, 65_536, {}), socket.recv(call, 65_536, {})] as const
    const request = new Uint8Array(20)
    const view = new DataView(request.buffer)
    view.setUint32(0, 20, true)
    view.setUint16(4, 18, true)
    view.setUint16(6, 0x301, true)
    await socket.send(call, request, {})
    const [first, second] = await Promise.all(reads)
    const type = (got: { data: Uint8Array }): number => new DataView(got.data.buffer, got.data.byteOffset).getUint16(4, true)
    expect([type(first), type(second)]).toEqual([16, 3])
  }, 2000)
})

describe('accept with a full descriptor table', () => {
  it('fails with EMFILE and leaves the connection waiting', async () => {
    const call = testCall()
    const server = await listener(call, 'full', 4)
    await connect(call, 'full')
    const fd = call.fds.add(server)
    call.fds.limit = 1
    expect(await errnoOf(async () => await linuxSockets[202]?.(call, BigInt(fd), 0n, 0n, 0n, 0n, 0n))).toBe(E.MFILE)
    expect(await errnoOf(async () => await host(socketsCalls.sock_accept)(call, fd, 0, call.place(4)))).toBe(E.MFILE)
    expect(server.readiness().available).toBe(1)
    call.fds.limit = 2
    await linuxSockets[202]?.(call, BigInt(fd), 0n, 0n, 0n, 0n, 0n)
    expect(server.readiness().available).toBe(0)
  })
})

describe('a TCP connect to an address no stream reaches', () => {
  const v4 = (...val: [number, number, number, number]): IpAddress => ({ tag: 'ipv4', val })
  it.each([
    ['broadcast', 4, v4(255, 255, 255, 255)],
    ['multicast', 4, v4(224, 0, 0, 1)],
    ['mapped broadcast', 6, mapped(v4(255, 255, 255, 255))],
    ['mapped multicast', 6, mapped(v4(224, 0, 0, 1))],
    ['IPv6 multicast', 6, { tag: 'ipv6', val: [0xff02, 0, 0, 0, 0, 0, 0, 1] }]
  ] as const)('%s fails at once', async (_name, family, address) => {
    const call = testCall()
    const socket = new TcpSocket(familyNet(call.kernel), family)
    expect(await errnoOf(async () => { await socket.connect(call, { address: address as IpAddress, port: 80 }) })).toBe(E.NETUNREACH)
  })
})

describe('a Unix stream socket closed while it connects', () => {
  it('is not handed to the server', async () => {
    const call = testCall()
    const name = { kind: 'abstract' as const, name: 'closed-meanwhile' }
    const server = await listener(call, name.name, 5)
    const client = new UnixSocket(familyNet(call.kernel), 'stream')
    const connecting = errnoOf(async () => await client.connectName(call, name, credentialsOf(call.process)))
    client.release()
    expect(await connecting).toBe(E.BADF)
    expect(await errnoOf(async () => await server.accept(call, true))).toBe(E.AGAIN)
  })
})
