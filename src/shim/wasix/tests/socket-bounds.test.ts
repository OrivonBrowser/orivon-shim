// What sockets and their neighbours hold of the kernel is given back, and has a limit.

import { describe, expect, it } from 'vitest'
import type { Datagram, SendRefusal } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { budgetOf } from '../kernel/budget.js'
import { linuxInotify } from '../kernel/calls/linux-inotify.js'
import { linuxMessages } from '../kernel/calls/linux-messages.js'
import { linuxSockets } from '../kernel/calls/linux-sockets.js'
import { pipesCalls } from '../kernel/calls/pipes.js'
import { E } from '../kernel/errno.js'
import { LIMITS } from '../kernel/limits.js'
import { anyAddress } from '../kernel/sockets/address.js'
import { Ancillary } from '../kernel/sockets/ancillary.js'
import { FamilyNet, familyNet } from '../kernel/sockets/family.js'
import { EX } from '../kernel/sockets/linux-numbers.js'
import { NETLINK, NetlinkSocket } from '../kernel/sockets/netlink.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import { createSocketPair, UnixSocket } from '../kernel/sockets/unix.js'
import { createPipe } from '../kernel/waiting/pipe.js'
import { errnoOf, host, testCall, type TestCall } from './support/kernel-call.js'

const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7)
const AF_UNIX = 3n
const SOCK_STREAM = 1n

/** `socketpair`, as the program calls it. */
async function pairOf (call: TestCall): Promise<[number, number]> {
  const out = call.place(8)
  await linuxSockets[199]?.(call, AF_UNIX, SOCK_STREAM, 0n, BigInt(out), 0n, 0n)
  return [call.memory.readU32(out), call.memory.readU32(out + 4)]
}

/** `sendmsg` of one byte that carries `fds`. */
async function sendFds (call: TestCall, over: number, fds: readonly number[]): Promise<void> {
  const words = (at: number, ...values: number[]): number => {
    values.forEach((value, i) => { call.memory.u32(at + i * 4, value) })
    return at
  }
  const iov = words(call.place(8), call.place(1), 1)
  const length = 12 + 4 * fds.length
  // `struct cmsghdr`: length, SOL_SOCKET, SCM_RIGHTS, then the descriptors.
  const control = words(call.place(length), length, 0x7fffffff, 1, ...fds)
  const header = words(call.place(28), 0, 0, iov, 1, control, length, 0)
  await linuxMessages[211]?.(call, BigInt(over), BigInt(header), 0n, 0n, 0n, 0n)
}

/** The write end of a pipe, and whether its reader has heard the end: nothing holds it any more. */
function watchedPipe (call: TestCall): { fd: number, ended: () => boolean } {
  const [reading, writing] = createPipe()
  return { fd: call.fds.add(writing), ended: () => reading.readiness().hangup }
}

describe('a send that fails lets go of the descriptors it carried', () => {
  it('to nobody, to a name nobody holds, and past the longest message', async () => {
    const call = testCall()
    const [a] = createSocketPair('dgram')
    const lone = new UnixSocket(familyNet(call.kernel), 'dgram')
    const sends = [
      async (attached: Ancillary) => await lone.send(call, bytes(1), { attached }),
      async (attached: Ancillary) => await lone.send(call, bytes(1), { attached, toName: { kind: 'abstract', name: 'nobody' } }),
      async (attached: Ancillary) => await a.send(call, bytes(300_000), { attached })
    ]
    for (const send of sends) {
      const [reading, writing] = createPipe()
      const attached = new Ancillary({ pid: 1, uid: 0, gid: 0 }, [writing])
      expect(await errnoOf(async () => await send(attached))).not.toBe(0)
      expect(reading.readiness().hangup).toBe(true)
    }
  })
})

describe('descriptors in flight', () => {
  it('are refused past the limit of open descriptors, with ETOOMANYREFS', async () => {
    const call = testCall()
    call.fds.limit = 8
    const [a, b] = await pairOf(call)
    let sent = 0
    while (sent < 100 && await errnoOf(async () => { await sendFds(call, a, [b, b]) }) === 0) sent++
    expect(sent).toBeLessThanOrEqual(5)
    expect(await errnoOf(async () => { await sendFds(call, a, [b]) })).toBe(EX.TOOMANYREFS)
  })

  it('are let go when a socket is left holding only itself', async () => {
    const call = testCall()
    const [a, b] = await pairOf(call)
    const pipe = watchedPipe(call)
    await sendFds(call, a, [b, pipe.fd])
    await call.fds.close(pipe.fd)
    await call.fds.close(a)
    await call.fds.close(b)
    expect(pipe.ended()).toBe(true)
    expect(budgetOf(call.kernel).used).toBe(0)
  })

  it('are let go when two sockets hold only each other', async () => {
    const call = testCall()
    const [a, b] = await pairOf(call)
    const [c, d] = await pairOf(call)
    const pipe = watchedPipe(call)
    await sendFds(call, a, [d, pipe.fd])
    await sendFds(call, c, [b])
    for (const fd of [pipe.fd, a, b, c, d]) await call.fds.close(fd)
    expect(pipe.ended()).toBe(true)
    expect(budgetOf(call.kernel).used).toBe(0)
  })

  it('are kept while a descriptor still reaches them', async () => {
    const call = testCall()
    const [a, b] = await pairOf(call)
    const [c, d] = await pairOf(call)
    const pipe = watchedPipe(call)
    // `d` waits in `b`, and holds the pipe in its own queue: whoever reads `b` gets it.
    await sendFds(call, a, [d])
    await sendFds(call, c, [pipe.fd])
    for (const fd of [pipe.fd, c, d]) await call.fds.close(fd)
    expect(pipe.ended()).toBe(false)
    await call.fds.close(a)
    await call.fds.close(b)
    expect(pipe.ended()).toBe(true)
  })
})

describe('a UDP batch of segments', () => {
  const to = { address: { tag: 'ipv4' as const, val: [192, 0, 2, 1] as [number, number, number, number] }, port: 443 }

  /** A socket over an orivon.net that takes no datagram: what was handed to it is what is under way. `before` go ahead of the batch, each by itself. */
  async function segmented (length: number, segment: number, before = 0): Promise<{ errno: number, sent: number, socket: UdpSocket }> {
    let sent = 0
    const net = {
      udpBind: async () => ({
        localPort: 40_000,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream(),
        writable: { getWriter: () => ({ write: async (_: Datagram) => { sent++; await new Promise(() => {}) } }) },
        close: async () => {}
      })
    } as unknown as SocketNet
    const socket = new UdpSocket(new FamilyNet(net), 4)
    await socket.bind(testCall(), { address: anyAddress(4), port: 0 })
    socket.flags = NONBLOCK
    for (let i = 0; i < before; i++) await socket.send(testCall(), bytes(1), { to })
    socket.options.kept.set('17:103', segment)
    const errno = await errnoOf(async () => await socket.send(testCall(), bytes(length), { to }))
    return { errno, sent, socket }
  }

  it('goes whole, past the sends a socket keeps under way', async () => {
    const { errno, sent, socket } = await segmented(64 * 1000, 1000, 1)
    expect({ errno, sent }).toEqual({ errno: 0, sent: 65 })
    expect(socket.readiness().writable).toBe(false)
  })

  it('is refused past 64 segments, or past one datagram of bytes, with nothing sent', async () => {
    expect(await segmented(65 * 10, 10)).toMatchObject({ errno: E.INVAL, sent: 0 })
    expect(await segmented(65_508, 1400)).toMatchObject({ errno: E.MSGSIZE, sent: 0 })
  })

  it('refuses a corked datagram that grows past one', async () => {
    const socket = new UdpSocket(new FamilyNet(undefined), 4)
    const call = testCall()
    for (let i = 0; i < 6; i++) await socket.send(call, bytes(10_000), { to, more: true })
    expect(await errnoOf(async () => await socket.send(call, bytes(10_000), { to, more: true }))).toBe(E.MSGSIZE)
  })
})

describe('recvmmsg', () => {
  it('leaves an error that waits behind a datagram to the next call', async () => {
    let incoming!: ReadableStreamDefaultController<Datagram>
    let refusing!: ReadableStreamDefaultController<SendRefusal>
    const net = {
      udpBind: async () => ({
        localPort: 40_000, localAddress: '0.0.0.0', writable: new WritableStream<Datagram>(), close: async () => {},
        readable: new ReadableStream<Datagram>({ start: (controller) => { incoming = controller } }),
        refusals: new ReadableStream<SendRefusal>({ start: (controller) => { refusing = controller } })
      })
    } as unknown as SocketNet
    const call = testCall()
    const socket = new UdpSocket(new FamilyNet(net), 4)
    await socket.connect(call, { address: { tag: 'ipv4', val: [192, 0, 2, 1] }, port: 9 })
    socket.flags = NONBLOCK
    incoming.enqueue({ data: bytes(3), address: '192.0.2.1', port: 9, family: 'IPv4' })
    refusing.enqueue({ address: '192.0.2.1', port: 9, code: 'denied' })
    await expect.poll(() => { const { available, error } = socket.readiness(); return [available, error] }).toEqual([3, E.ACCES])

    // Two `struct mmsghdr` of one buffer each.
    const messages = call.place(64)
    for (const at of [messages, messages + 32]) {
      const iov = call.place(8)
      call.memory.u32(iov, call.place(16))
      call.memory.u32(iov + 4, 16)
      call.memory.u32(at + 8, iov)
      call.memory.u32(at + 12, 1)
    }
    const fd = BigInt(call.fds.add(socket))
    const receive = async (): Promise<unknown> => await linuxMessages[243]?.(call, fd, BigInt(messages), 2n, 0n, 0n, 0n)
    expect(await receive()).toBe(1)
    expect(call.memory.readU32(messages + 28)).toBe(3)
    expect(await errnoOf(receive)).toBe(E.ACCES)
  })
})

describe('netlink replies', () => {
  it('stop at the receive buffer with ENOBUFS, and are given back on close', async () => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const socket = new NetlinkSocket(net, NETLINK.ROUTE, 3)
    // RTM_GETLINK dumps, one after another.
    const requests = new Uint8Array(20_000 * 20)
    const view = new DataView(requests.buffer)
    for (let at = 0; at < requests.length; at += 20) {
      view.setUint32(at, 20, true)
      view.setUint16(at + 4, 18, true)
      view.setUint16(at + 6, 0x301, true)
    }
    await socket.send(call, requests, {})
    expect(net.budget.used).toBeGreaterThan(0)
    expect(net.budget.used).toBeLessThan(1 << 20)
    expect(await errnoOf(async () => await socket.recv(call, 65_536, {}))).toBe(E.NOBUFS)
    await socket.recv(call, 65_536, {})
    socket.release()
    expect(net.budget.used).toBe(0)
  })
})

describe('two new descriptors and a table with room for one, or none', () => {
  it.each([
    ['pipe', async (call: TestCall) => { await host(pipesCalls.fd_pipe)(call, call.place(4), call.place(4)) }],
    ['socketpair', async (call: TestCall) => { await pairOf(call) }]
  ])('%s: leaves neither end open', async (_name, open) => {
    for (const limit of [0, 1]) {
      const call = testCall()
      call.fds.limit = limit
      // An open end that writes listens to the family's budget until it is released.
      const budget = budgetOf(call.kernel)
      const listening = new Set<() => void>()
      const onChange = budget.onChange.bind(budget)
      budget.onChange = (listener) => {
        listening.add(listener)
        const stop = onChange(listener)
        return () => { listening.delete(listener); stop() }
      }
      expect(await errnoOf(async () => { await open(call) })).toBe(E.MFILE)
      await new Promise((resolve) => { setTimeout(resolve, 0) })
      expect(listening.size).toBe(0)
    }
  })
})

describe('inotify instances', () => {
  it('are 128 at most, and a closed one is forgotten', async () => {
    const call = testCall()
    const init = async (): Promise<unknown> => await linuxInotify[26]?.(call, 0n, 0n, 0n, 0n, 0n, 0n)
    const fds: number[] = []
    for (let i = 0; i < LIMITS.inotifyInstances; i++) fds.push(await init() as number)
    expect(await errnoOf(init)).toBe(E.MFILE)
    await call.fds.close(fds[0] as number)
    expect(await errnoOf(init)).toBe(0)
    expect(LIMITS.inotifyInstances).toBe(128)
  })
})
