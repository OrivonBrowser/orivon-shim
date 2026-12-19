// The dialing counterpart of real-tcp-listen.ts: a `NetDialFn` (net/socket.ts) that opens a real `node:net`
// connection and hands it over as the TcpSocket (handles.ts) the shim's clients consume, so a test can run the shim's
// http client against a server of Node's own, without a broker, a preload or an Electron launch.
//
// The byte streams are built by hand, as real-tcp-listen.ts's are: Duplex.toWeb waits for 'close' before it ends the
// readable side, and a peer's FIN must end it at once.

import { connect as connectReal, type Socket as RealSocket } from 'node:net'
import type { TcpSocket } from '../../../contracts/handles.js'
import type { NetDialFn } from '../../net/socket.js'

function streamsOf (raw: RealSocket): { readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array> } {
  let ended = false
  const readable = new ReadableStream<Uint8Array>({
    start (controller) {
      raw.on('data', (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk))
        if ((controller.desiredSize ?? 0) <= 0) raw.pause()
      })
      raw.on('end', () => { ended = true; controller.close() })
      raw.on('close', () => { if (!ended) { ended = true; controller.error(new Error('connection reset')) } })
    },
    pull () { raw.resume() },
    cancel () { raw.destroy() }
  }, { highWaterMark: 64 * 1024, size: (chunk) => chunk.byteLength })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => await new Promise<void>((resolve, reject) => { raw.write(chunk, (error) => (error == null ? resolve() : reject(error))) }),
    close: async () => await new Promise<void>((resolve) => { raw.end(() => resolve()) }),
    abort: () => { raw.destroy() }
  })
  return { readable, writable }
}

/** Dials a real loopback socket for each connect, and records every address asked for. */
export function connectViaRealSocket (dialed: Array<{ host: string, port: number }> = []): NetDialFn {
  return async ({ host, port }) => {
    dialed.push({ host, port })
    const raw = connectReal({ host, port, allowHalfOpen: true })
    await new Promise<void>((resolve, reject) => {
      raw.once('connect', resolve)
      raw.once('error', reject)
    })
    raw.on('error', () => {})
    const { readable, writable } = streamsOf(raw)
    const tcp: TcpSocket = {
      id: 'real-dialed-socket',
      closed: new Promise<void>((resolve) => raw.once('close', () => resolve())),
      close: async () => { raw.destroy() },
      readable,
      writable,
      remoteAddress: host,
      remotePort: port,
      localAddress: '127.0.0.1',
      localPort: raw.localPort ?? 0,
      setNoDelay: async (noDelay) => { raw.setNoDelay(noDelay) },
      setKeepAlive: async (enable, delay) => { raw.setKeepAlive(enable, delay) }
    }
    return tcp
  }
}
