// A connected datagram socket is told that nobody listens where it sends, in a browser that can be asked to connect its own.

import { describe, expect, it } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { E } from '../kernel/errno.js'
import { anyAddress } from '../kernel/sockets/address.js'
import type { Endpoint } from '../kernel/sockets/address.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { Option } from '../kernel/sockets/options.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'
import { errnoOf } from './support/kernel-call.js'

const call = undefined as unknown as Call
const at = (last: number, port = 9): Endpoint => ({ address: { tag: 'ipv4', val: [192, 0, 2, last] }, port })
const turn = async (ms = 5): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

/** orivon.net whose sockets are told of a closed port as a connected one is; `connects: false` is a browser without `connect`, and `allows: false` one that refuses it. */
function fake ({ connects = true, allows = true } = {}): { net: FamilyNet, said: string[] } {
  const said: string[] = []
  let chosen = 40_000
  const net = {
    udpBind: async ({ port }: { port: number }) => {
      let refuse!: ReadableStreamDefaultController<object>
      let peer: string | undefined
      return {
        localPort: port === 0 ? ++chosen : port,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream<object>({ start: (controller) => { refuse = controller } }),
        writable: new WritableStream<Datagram>({
          write: ({ address, port }) => {
            const to = `${address}:${port}`
            said.push(`send ${to}`)
            if (peer === to) refuse.enqueue({ address, port, code: 'unreachable', platformCode: 'ECONNREFUSED' })
          }
        }),
        ...(connects
          ? {
              connect: async ({ address, port }: { address: string, port: number }) => {
                await turn(1)
                said.push(`connect ${address}:${port}`)
                if (!allows) throw Object.assign(new Error('no'), { code: 'denied' })
                peer = `${address}:${port}`
              },
              disconnect: async () => { said.push('disconnect'); peer = undefined }
            }
          : {}),
        close: async () => { said.push('close') }
      }
    }
  } as unknown as SocketNet
  return { net: new FamilyNet(net), said }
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

describe('a datagram to a closed port', () => {
  it('is said once by the next call of a connected socket: a receive, a send or poll', async () => {
    const { net, said } = fake()
    const { socket, send, receive } = open(net)
    await socket.connect(call, at(1))
    expect(said).toEqual([])
    expect(await send()).toBe(0)
    await turn(20)
    expect(socket.readiness().error).toBe(E.CONNREFUSED)
    expect([await receive(), await receive(), await send()]).toEqual([E.CONNREFUSED, E.AGAIN, 0])
    await turn(20)
    expect([await send(), await send()]).toEqual([E.CONNREFUSED, 0])
    await turn(20)
    expect(said).toEqual(['connect 192.0.2.1:9', 'send 192.0.2.1:9', 'send 192.0.2.1:9', 'send 192.0.2.1:9'])
  })

  it('is said to no socket that is not connected, and to a connected one of its own peer alone', async () => {
    const { net, said } = fake()
    const loose = open(net)
    expect(await loose.send(at(1))).toBe(0)
    await turn(20)
    expect([await loose.receive(), said]).toEqual([E.AGAIN, ['send 192.0.2.1:9']])
    const { socket, send, receive } = open(net)
    await socket.connect(call, at(1))
    expect(await send(at(2))).toBe(0)
    await turn(20)
    expect([await receive(), await send()]).toEqual([E.AGAIN, 0])
    await turn(20)
    expect(await receive()).toBe(E.CONNREFUSED)
  })

  it.each([['has no connect', { connects: false }], ['refuses it', { allows: false }]])('leaves everything as it was where the browser %s', async (_name, browser) => {
    const { net, said } = fake(browser)
    const { socket, send, receive } = open(net)
    await socket.connect(call, at(1))
    expect([await send(), await send()]).toEqual([0, 0])
    await turn(20)
    expect(await receive()).toBe(E.AGAIN)
    expect(said.filter((each) => each.startsWith('send'))).toHaveLength(2)
    expect(said.filter((each) => each.startsWith('connect')).length).toBeLessThan(2)
  })
})

describe('the browser\'s socket hears one peer alone only while that is all it is for', () => {
  it('is let go when the program connects elsewhere or to nobody', async () => {
    const { net, said } = fake()
    const { socket, send } = open(net)
    await socket.bind(call, { address: anyAddress(4), port: 7000 })
    await socket.connect(call, at(1))
    await send()
    await turn(20)
    await socket.recv(call, 1, {}).catch(() => {})
    await socket.connect(call, at(2))
    await turn(20)
    await send()
    await turn(20)
    socket.disconnect()
    await turn(20)
    expect(said).toEqual(['connect 192.0.2.1:9', 'send 192.0.2.1:9', 'disconnect', 'connect 192.0.2.2:9', 'send 192.0.2.2:9', 'disconnect'])
  })

  it('is let go when another socket shares its port', async () => {
    const { net, said } = fake()
    const [one, two] = [open(net), open(net)]
    for (const { socket } of [one, two]) socket.setFlag(Option.REUSE_PORT, true)
    await one.socket.bind(call, { address: anyAddress(4), port: 7000 })
    await one.socket.connect(call, at(1))
    await one.send()
    await turn(20)
    await two.socket.bind(call, { address: anyAddress(4), port: 7000 })
    await turn(20)
    expect(said.at(-1)).toBe('disconnect')
    await one.receive()
    await one.send()
    await turn(20)
    expect(said.at(-1)).toBe('send 192.0.2.1:9')
  })
})
