// What a program hears of a datagram the browser did not send: the refusal comes after the send has answered.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Datagram, SendRefusal } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { E } from '../kernel/errno.js'
import { anyAddress } from '../kernel/sockets/address.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import type { Endpoint } from '../kernel/sockets/address.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'
import { bitsOf, EPOLL, Epoll } from '../kernel/waiting/epoll.js'
import { errnoOf } from './support/kernel-call.js'

const call = undefined as unknown as Call
const at = (last: number, port = 9): Endpoint => ({ address: { tag: 'ipv4', val: [192, 0, 2, last] }, port })
const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

/** orivon.net that refuses what is sent to the addresses `refused` names, each with its code. */
function fake (refused: Readonly<Record<string, SendRefusal['code']>>, own: readonly string[] | undefined = undefined): { net: FamilyNet, sent: string[] } {
  const sent: string[] = []
  const net = {
    ...(own === undefined ? {} : { localAddresses: async () => own.map((address) => ({ address, family: 'IPv4' })) }),
    udpBind: async () => {
      let refuse!: ReadableStreamDefaultController<SendRefusal>
      return {
        localPort: 40_000,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream<SendRefusal>({ start: (controller) => { refuse = controller } }),
        writable: new WritableStream<Datagram>({
          write: ({ address, port }) => {
            sent.push(`${address}:${port}`)
            const code = refused[address]
            if (code !== undefined) refuse.enqueue({ address, port, code })
          }
        }),
        close: async () => {}
      }
    }
  } as unknown as SocketNet
  return { net: new FamilyNet(net), sent }
}

function open (net: FamilyNet): { socket: UdpSocket, send: (to?: Endpoint) => Promise<number>, receive: () => Promise<number> } {
  const socket = new UdpSocket(net, 4)
  socket.flags = NONBLOCK
  return {
    socket,
    send: async (to) => await errnoOf(async () => await socket.send(call, new Uint8Array(1), to === undefined ? {} : { to })),
    receive: async () => await errnoOf(async () => await socket.recv(call, 10, {}))
  }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('a datagram the browser refused', () => {
  it('to one client of a server is said of the next one to it, and by no other call', async () => {
    const { net, sent } = fake({ '192.0.2.1': 'denied', '192.0.2.2': 'unreachable' })
    const { socket, send, receive } = open(net)
    await socket.bind(call, { address: anyAddress(4), port: 53 })
    expect([await send(at(1)), await send(at(2))]).toEqual([0, 0])
    await turn()
    expect(socket.readiness().error).toBe(0)
    expect(await receive()).toBe(E.AGAIN)
    expect(await send(at(3))).toBe(0)
    expect([await send(at(1)), await send(at(2)), await send(at(1, 10))]).toEqual([E.ACCES, E.NETUNREACH, 0])
    expect(sent).toEqual(['192.0.2.1:9', '192.0.2.2:9', '192.0.2.3:9', '192.0.2.1:10'])
  })

  it('is said by the next call of a socket that was never bound and talks to that destination alone', async () => {
    const { net } = fake({ '192.0.2.1': 'denied' })
    const { send, receive } = open(net)
    expect(await send(at(1))).toBe(0)
    await turn()
    expect([await receive(), await receive()]).toEqual([E.ACCES, E.AGAIN])
  })

  it('is said of another destination by no call of a socket that talks to several', async () => {
    const { net } = fake({ '192.0.2.1': 'denied' })
    const { send, receive } = open(net)
    expect([await send(at(1)), await send(at(2))]).toEqual([0, 0])
    await turn()
    expect([await receive(), await send(at(2))]).toEqual([E.AGAIN, 0])
  })

  it('is said once by a connected socket, by a receive or by the send that follows', async () => {
    const { net } = fake({ '192.0.2.1': 'unreachable' })
    const { socket, send, receive } = open(net)
    await socket.connect(call, at(1))
    expect(await send()).toBe(0)
    await turn()
    expect(socket.readiness().error).toBe(E.NETUNREACH)
    expect([await send(), await receive()]).toEqual([E.NETUNREACH, E.AGAIN])
  })
})

describe('on a computer with no network', () => {
  const offline = (): void => { vi.stubGlobal('navigator', { onLine: false }) }

  it('a send is told at once that no route goes there, and so is a connect; this computer is still reached', async () => {
    offline()
    const { net } = fake({ '192.0.2.1': 'unreachable' }, [])
    const { socket, send, receive } = open(net)
    expect([await send(at(1)), await receive()]).toEqual([E.NETUNREACH, E.AGAIN])
    expect(await errnoOf(async () => { await socket.connect(call, at(1)) })).toBe(E.NETUNREACH)
    const here: Endpoint = { address: { tag: 'ipv4', val: [127, 0, 0, 1] }, port: 9 }
    expect(await errnoOf(async () => { await socket.connect(call, here) })).toBe(0)
    expect(await send()).toBe(0)
  })

  it('a site that may not ask for addresses hears it from the send alone', async () => {
    offline()
    const { net } = fake({ '192.0.2.1': 'unreachable' })
    const { socket, send } = open(net)
    expect(await errnoOf(async () => { await socket.connect(call, at(1)) })).toBe(0)
    expect(await send()).toBe(E.NETUNREACH)
  })

  it('a send something of this computer carries, as a proxy does, is taken', async () => {
    offline()
    const { net, sent } = fake({})
    expect(await open(net).send(at(1))).toBe(0)
    expect(sent).toEqual(['192.0.2.1:9'])
  })
})

describe('a program that waits for input alone', () => {
  it.each(['denied', 'unreachable'] as const)('is woken by a datagram the browser did not send (%s): edge-triggered epoll and poll', async (code) => {
    const { net } = fake({ '192.0.2.1': code })
    const { socket, send } = open(net)
    await socket.connect(call, at(1))
    const epoll = new Epoll()
    epoll.add(3, socket, EPOLL.IN | EPOLL.ET, { ptr: 0, fd: 3, data1: 0, data2: 0n }, () => true)
    expect(epoll.take(10)).toEqual([])
    expect(await send()).toBe(0)
    await turn()
    expect(epoll.take(10).map((report) => report.events & (EPOLL.IN | EPOLL.ERR))).toEqual([EPOLL.IN | EPOLL.ERR])
    // What `ppoll` answers a POLLIN request from.
    expect(bitsOf({ events: EPOLL.IN, file: socket }, socket.readiness())).toBe(EPOLL.IN | EPOLL.ERR)
  })
})
