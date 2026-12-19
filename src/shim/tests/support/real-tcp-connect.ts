// The connecting counterpart of real-tcp-listen.ts: bridges a real `node:net` client socket into the TcpSocket shape
// (handles.ts) that `orivon.net.connect` returns, so a test can run the shim's own `net` against a real loopback server
// without a broker.

import { connect as connectReal } from 'node:net'
import { Duplex } from 'node:stream'
import type { TcpSocket } from '../../../contracts/handles.js'

export interface RealConnectOptions { readonly host: string, readonly port: number }

export function connectViaRealTcp (): (options: RealConnectOptions) => Promise<TcpSocket> {
  return async ({ host, port }) => {
    const socket = connectReal({ host, port })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    const web = Duplex.toWeb(socket)
    return {
      id: 'real-tcp-connect',
      closed: new Promise(() => {}),
      close: async () => { socket.destroy() },
      readable: web.readable as ReadableStream<Uint8Array>,
      writable: web.writable as WritableStream<Uint8Array>,
      remoteAddress: host,
      remotePort: port,
      localAddress: '127.0.0.1',
      localPort: socket.localPort ?? 0,
      setNoDelay: async () => {},
      setKeepAlive: async () => {}
    }
  }
}
