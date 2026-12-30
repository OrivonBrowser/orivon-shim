// A browser that tells no card gives a program the stand-in, which is opened on every address. libtorrent binds the
// loopback first and then each card on the same port: on Linux both open, and its DHT runs on the card's.

import { describe, expect, it } from 'vitest'
import type { UdpSocket as OrivonUdpSocket } from '../../../contracts/handles.js'
import { createFakeUdpSocket, type FakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import { parseAddress, type IpAddress, type SocketNet } from '../../wasi-p2/addresses.js'
import { type Endpoint, STAND_IN } from '../kernel/sockets/address.js'
import { E } from '../kernel/sockets/errnos.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'

const PORT = 6881
const at = (address: string): Endpoint => ({ address: parseAddress(address) as IpAddress, port: PORT })
const call = {} as Call
const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 20)) }

/** orivon.net of a computer that opens a port once, and tells no address. */
function computer (noWide = false): { net: FamilyNet, open: Array<{ scope: string, socket: FakeUdpSocket, shut: boolean }> } {
  const open: Array<{ scope: string, socket: FakeUdpSocket, shut: boolean }> = []
  const net = new FamilyNet({
    udpBind: async (asked: { port: number, scope?: string }) => {
      const scope = asked.scope ?? 'local'
      if ((noWide && scope === 'network') || open.some((one) => !one.shut)) throw Object.assign(new Error('in use'), { code: 'failed', platformCode: 'EADDRINUSE' })
      const socket = createFakeUdpSocket({ localAddress: scope === 'local' ? '127.0.0.1' : '0.0.0.0', localPort: asked.port })
      const held = { scope, socket, shut: false }
      const close = socket.socket.close.bind(socket.socket)
      socket.socket.close = async () => { held.shut = true; await close() }
      open.push(held)
      return socket.socket as OrivonUdpSocket
    },
    localAddresses: async () => []
  } as unknown as SocketNet)
  return { net, open }
}

const stand: Endpoint = { address: STAND_IN, port: PORT }

describe('a port bound on the loopback and on the stand-in', () => {
  it('opens one wide socket, and gives each what is sent to it', async () => {
    const { net, open } = computer()
    const [loopback, card] = [new UdpSocket(net, 4), new UdpSocket(net, 4)]
    await loopback.bind(call, at('127.0.0.1'))
    await card.bind(call, stand)
    expect(open.map((one) => [one.scope, one.shut])).toEqual([['local', true], ['network', false]])
    const wide = open[1]!.socket
    wide.deliver({ data: new Uint8Array([1]), address: '127.0.0.1', port: 5000, family: 'IPv4' })
    await settled()
    expect([loopback.readiness().readable, card.readiness().readable]).toEqual([true, false])
    wide.deliver({ data: new Uint8Array([2]), address: '203.0.113.9', port: 5001, family: 'IPv4' })
    await settled()
    expect(card.readiness().readable).toBe(true)
    await loopback.send(call, new Uint8Array(1), { to: { address: parseAddress('127.0.0.1') as IpAddress, port: 7000 } })
    await settled()
    expect(wide.sent).toHaveLength(1)
  })

  it('sends nothing to other computers from the socket bound to the loopback, as Linux has it', async () => {
    const { net, open } = computer()
    const loopback = new UdpSocket(net, 4)
    await loopback.bind(call, at('127.0.0.1'))
    await new UdpSocket(net, 4).bind(call, stand)
    const outside = { address: parseAddress('203.0.113.9') as IpAddress, port: 7000 }
    await expect(loopback.send(call, new Uint8Array(1), { to: outside })).rejects.toMatchObject({ errno: E.INVAL })
    await expect(loopback.connect(call, outside)).rejects.toMatchObject({ errno: E.INVAL })
    await settled()
    expect(open.at(-1)!.socket.sent).toHaveLength(0)
  })

  it('shares the wide socket where the stand-in was bound first', async () => {
    const { net, open } = computer()
    await new UdpSocket(net, 4).bind(call, stand)
    await new UdpSocket(net, 4).bind(call, at('127.0.0.1'))
    expect(open.map((one) => one.scope)).toEqual(['network'])
  })

  it('leaves the loopback socket working where no wide one opens', async () => {
    const { net, open } = computer(true)
    const loopback = new UdpSocket(net, 4)
    await loopback.bind(call, at('127.0.0.1'))
    await expect(new UdpSocket(net, 4).bind(call, stand)).rejects.toBeDefined()
    open.at(-1)!.socket.deliver({ data: new Uint8Array([1]), address: '127.0.0.1', port: 5000, family: 'IPv4' })
    await settled()
    expect(loopback.readiness().readable).toBe(true)
  })
})
