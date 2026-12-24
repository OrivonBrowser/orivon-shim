// A closed UDP socket gives back all it held of the family's buffers, whatever was still on its way to it.

import { describe, expect, it } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { Budget } from '../kernel/budget.js'
import { anyAddress } from '../kernel/sockets/address.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'

const noCall = undefined as unknown as Call

/** orivon.net whose sockets hear one datagram as they are used and one more while they close. */
function busyNet (): SocketNet {
  let port = 40_000
  return {
    udpBind: async () => {
      let hear!: (datagram: Datagram) => void
      let end!: () => void
      const readable = new ReadableStream<Datagram>({ start: (controller) => { hear = (datagram) => { controller.enqueue(datagram) }; end = () => { controller.close() } } })
      const datagram = (): Datagram => ({ data: new Uint8Array(1000), address: '192.0.2.1', port: 9, family: 'IPv4' })
      hear(datagram())
      return {
        localPort: ++port,
        localAddress: '0.0.0.0',
        readable,
        refusals: new ReadableStream(),
        writable: new WritableStream(),
        close: async () => {
          hear(datagram())
          await new Promise((resolve) => { setTimeout(resolve, 1) })
          end()
        }
      }
    }
  } as unknown as SocketNet
}

describe('a UDP socket that is closed', () => {
  it('leaves nothing of the budget taken, with datagrams under way when it closed', async () => {
    const budget = new Budget()
    const net = new FamilyNet(busyNet(), budget)
    for (let batch = 0; batch < 10; batch++) {
      const sockets = Array.from({ length: 30 }, () => new UdpSocket(net, 4))
      await Promise.all(sockets.map(async (socket) => { await socket.bind(noCall, { address: anyAddress(4), port: 0 }) }))
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      expect(budget.used).toBeGreaterThan(0)
      for (const socket of sockets) socket.release()
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
    expect(budget.used).toBe(0)
  })
})
