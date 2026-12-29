// The dgram counterpart of http/tests/real-server.test.ts's
// connectViaRealSocket: bridges a real `node:dgram` socket into the exact
// UdpSocket shape (handles.ts) net/dgram-socket.ts consumes, so a test can
// bind two independent shim sockets on real loopback UDP ports without a
// broker, a preload or an Electron launch. This is what makes it possible to
// drive a real vendored dependency (k-rpc-socket, bittorrent-dht) against
// this shim end to end, over an actual OS socket.

import { createSocket as createRealDgramSocket } from 'node:dgram'
import type { Datagram, SendRefusal, UdpSocket } from '../../../contracts/handles.js'
import { LIMITS } from '../../../contracts/limits.js'
import type { UdpBindFn } from '../../net/dgram-socket.js'

export function bindViaRealUdp (): UdpBindFn {
  return async ({ port, scope }) => {
    const raw = createRealDgramSocket('udp4')
    await new Promise<void>((resolve, reject) => {
      raw.once('error', reject)
      raw.bind(port, '127.0.0.1', () => resolve())
    })
    const address = raw.address()

    let readableController!: ReadableStreamDefaultController<Datagram>
    const readable = new ReadableStream<Datagram>({
      start (controller) { readableController = controller }
    })
    const heard = (data: Buffer, rinfo: { address: string, port: number, family: string }): void => {
      readableController.enqueue({
        data: new Uint8Array(data),
        address: rinfo.address,
        port: rinfo.port,
        family: rinfo.family === 'IPv6' ? 'IPv6' : 'IPv4'
      })
    }
    raw.on('message', heard)
    raw.on('error', (error) => readableController.error(error))
    // A socket of the network scope talks to other computers, such as a name server, and one bound to 127.0.0.1 cannot. What it sends them
    // leaves by a second socket, whose port nobody was told: this computer opens no port of the program's to its network.
    let outward: ReturnType<typeof createRealDgramSocket> | undefined
    const from = (address: string): typeof raw => {
      if (scope !== 'network' || address.startsWith('127.') || address === 'localhost') return raw
      return outward ??= createRealDgramSocket('udp4').on('message', heard).on('error', () => {})
    }

    // As in the browser: a write waits only while as many sends as the window holds are with the system.
    let underWay = 0
    let room: (() => void) | undefined
    const writable = new WritableStream<Datagram>({
      async write (datagram, controller) {
        if (underWay >= LIMITS.outboundDatagramWindow) await new Promise<void>((resolve) => { room = resolve })
        underWay++
        from(datagram.address).send(datagram.data, datagram.port, datagram.address, (error) => {
          underWay--
          if (error !== null) controller.error(error)
          room?.()
          room = undefined
        })
      }
    }, new CountQueuingStrategy({ highWaterMark: LIMITS.outboundDatagramWindow }))

    const refusals = new ReadableStream<SendRefusal>({ start () {} })

    const handle: UdpSocket = {
      id: 'real-udp-bridge',
      closed: new Promise(() => {}),
      close: async () => { raw.close(); outward?.close() },
      readable,
      writable,
      localAddress: address.address,
      localPort: address.port,
      droppedInbound: 0,
      droppedOutbound: 0,
      refusals
    }
    return handle
  }
}
