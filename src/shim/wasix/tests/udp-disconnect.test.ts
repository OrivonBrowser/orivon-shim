// What a connected datagram socket gives back when it is disconnected.

import { describe, expect, it } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { E } from '../kernel/errno.js'
import { anyAddress } from '../kernel/sockets/address.js'
import type { Endpoint } from '../kernel/sockets/address.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'
import { errnoOf } from './support/kernel-call.js'

const call = undefined as unknown as Call
const at = (last: number, port = 9): Endpoint => ({ address: { tag: 'ipv4', val: [192, 0, 2, last] }, port })
const turn = async (ms = 5): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

/** orivon.net that chooses its ports in order and says what is done with them. */
function fake (): { net: FamilyNet, said: string[], hear: (from: Endpoint) => void } {
  const said: string[] = []
  let chosen = 40_000
  let hear: (from: Endpoint) => void = () => {}
  const net = {
    udpBind: async ({ port }: { port: number }) => {
      let arrive!: ReadableStreamDefaultController<Datagram>
      hear = ({ address, port }) => { arrive.enqueue({ data: new Uint8Array(1), address: address.val.join('.'), port, family: 'IPv4' }) }
      return {
        localPort: port === 0 ? ++chosen : port,
        localAddress: '0.0.0.0',
        readable: new ReadableStream<Datagram>({ start: (controller) => { arrive = controller } }),
        refusals: new ReadableStream(),
        writable: new WritableStream<Datagram>({
          write: ({ address, port }) => { said.push(`send ${address}:${port}`) }
        }),
        close: async () => { said.push('close') }
      }
    }
  } as unknown as SocketNet
  return { net: new FamilyNet(net), said, hear: (from) => { hear(from) } }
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

describe('a socket that is disconnected', () => {
  it('gives up a port the system chose, keeps what had come, and takes a new port when it sends', async () => {
    const { net, said, hear } = fake()
    const { socket, send, receive } = open(net)
    await socket.connect(call, at(1))
    expect(socket.localEndpoint().port).toBe(40_001)
    hear(at(1))
    await turn()
    socket.disconnect()
    expect(socket.localEndpoint()).toEqual({ address: anyAddress(4), port: 0 })
    await turn(20)
    expect(said).toEqual(['close'])
    expect([await receive(), await receive()]).toEqual([0, E.AGAIN])
    expect([await send(), await send(at(2))]).toEqual([E.DESTADDRREQ, 0])
    expect(socket.localEndpoint().port).toBe(40_002)
  })

  it('keeps the port the program named', async () => {
    const { net, said } = fake()
    const { socket } = open(net)
    await socket.bind(call, { address: anyAddress(4), port: 7000 })
    await socket.connect(call, at(1))
    socket.disconnect()
    expect(socket.localEndpoint()).toEqual({ address: anyAddress(4), port: 7000 })
    expect(said).toEqual([])
  })
})
