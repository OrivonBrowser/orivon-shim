// `orivon` for a page and a child host that run as threads of one Node process (./apart-process.mjs): files of a folder,
// and the loopback of this computer.

import { createSocket } from 'node:dgram'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { connectViaRealSocket } from '../../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../../tests/support/real-tcp-listen.js'

async function udpBind ({ port }: { port: number }): Promise<unknown> {
  const raw = createSocket('udp4')
  await new Promise<void>((resolve) => { raw.bind(port, '127.0.0.1', resolve) })
  return {
    id: 'udp',
    closed: new Promise<void>((resolve) => { raw.once('close', resolve) }),
    close: async () => { raw.close() },
    localAddress: '127.0.0.1',
    localPort: raw.address().port,
    readable: new ReadableStream({
      start (controller) {
        raw.on('message', (data, from) => { controller.enqueue({ data: new Uint8Array(data), address: from.address, port: from.port, family: 'IPv4' }) })
        raw.once('close', () => { controller.close() })
      }
    }),
    writable: new WritableStream({
      write: async (datagram: { data: Uint8Array, port: number, address: string }) => { await new Promise((resolve) => { raw.send(datagram.data, datagram.port, datagram.address, resolve) }) }
    }),
    refusals: new ReadableStream()
  }
}

export async function orivonOver (root: string): Promise<Orivon> {
  const { orivon, syncFs } = await createRealDiskFs(root)
  const connect = connectViaRealSocket()
  const listen = listenViaRealSocket()
  const whole = { version: 0, fs: orivon.fs, net: { connect, listen, udpBind } }
  // orivon:locked-global -- a mark on the test double for the orivon object, built here before anything holds it
  return Object.defineProperty(whole, Symbol.for('orivon.synchronous'), { value: { fs: syncFs } }) as unknown as Orivon
}
