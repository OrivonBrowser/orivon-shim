// Two ends of a connection that never leaves the kernel: a program of a family talking to another of the same family.
// Each end has the shape of an orivon.net TCP socket, so the stream socket above it is the same either way; each
// direction holds nothing of its own, so a write settles when the other end takes it and what a writer has under way is
// counted by it.

import type { TcpSocket } from '../../../../contracts/handles.js'
import { formatAddress } from '../../../wasi-p2/addresses.js'
import type { Endpoint } from './address.js'

const HELD_BYTES = 0

/**
 * One way of the pair. A peer that stopped reading is found out as on a real socket: the write that reaches it then has
 * been taken from the program and fails only afterwards, so the next one reports it.
 */
function direction (): { readonly readable: ReadableStream<Uint8Array>, readonly writable: WritableStream<Uint8Array> } {
  const strategy = (): ByteLengthQueuingStrategy => new ByteLengthQueuingStrategy({ highWaterMark: HELD_BYTES })
  const through = new TransformStream<Uint8Array, Uint8Array>({}, strategy(), strategy())
  const into = through.writable.getWriter()
  const out = through.readable.getReader()
  let gone = false
  const readable = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const { done, value } = await out.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => {
      gone = true
      out.cancel(reason).catch(() => {})
    }
  }, { highWaterMark: 0 })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => {
      if (!gone) {
        try {
          await into.write(chunk)
          return
        } catch (error) {
          if (!gone) throw error
        }
      }
      throw Object.assign(new Error('reset'), { code: 'reset' })
    },
    close: async () => { await into.close().catch(() => {}) },
    abort: async (reason) => { await into.abort(reason).catch(() => {}) }
  })
  return { readable, writable }
}

export function loopbackPair (client: Endpoint, server: Endpoint): [TcpSocket, TcpSocket] {
  const up = direction()
  const down = direction()
  const end = (readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>, local: Endpoint, remote: Endpoint): TcpSocket => ({
    id: 'loopback',
    closed: new Promise<void>(() => {}),
    close: async () => {},
    readable,
    writable,
    remoteAddress: formatAddress(remote.address),
    remotePort: remote.port,
    localAddress: formatAddress(local.address),
    localPort: local.port,
    setNoDelay: async () => {},
    setKeepAlive: async () => {}
  })
  return [end(down.readable, up.writable, client, server), end(up.readable, down.writable, server, client)]
}
