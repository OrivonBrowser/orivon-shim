// A worker's end of a relayed connection, as the `TcpSocket` the broker would have given: two byte streams over a
// relay link, so the worker's `net.Server` accepts it like any other. The socket has no file descriptor of the
// primary and no `_handle`: what it reaches is the primary's socket, byte for byte, by way of the link.

import type { TcpSocket } from '../../contracts/handles.js'
import { RELAY_WINDOW, RelayLink } from './relay-link.js'

export interface RelayedAddresses {
  readonly remoteAddress: string
  readonly remotePort: number
  readonly localAddress: string
  readonly localPort: number
}

function reset (): Error {
  return Object.assign(new Error('connection reset'), { code: 'reset' })
}

/** With `confirmed`, a write ends once the other end has passed the bytes on, so what follows it on another channel finds them sent. */
export function relayedSocket (channel: string, addresses: RelayedAddresses, confirmed = false): TcpSocket {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let owed = 0
  let readEnded = false
  let writeEnded = false
  let settle!: () => void
  const closed = new Promise<void>((resolve) => { settle = resolve })
  const finish = (): void => { if (readEnded && writeEnded) settle() }
  const flush = (): void => {
    if (owed > 0) link.ack(owed)
    owed = 0
  }
  const closedByPeer = (resetByPeer: boolean): void => {
    if (!readEnded) {
      readEnded = true
      if (resetByPeer) controller.error(reset())
      else controller.close()
    }
    writeEnded = true
    finish()
  }
  const link: RelayLink = new RelayLink(channel, {
    open: () => {},
    data: (bytes) => {
      if (readEnded) return
      controller.enqueue(bytes)
      owed += bytes.length
      if ((controller.desiredSize ?? 0) > 0) flush()
    },
    end: () => {
      if (readEnded) return
      readEnded = true
      controller.close()
      finish()
    },
    close: closedByPeer,
    away: () => { closedByPeer(true) }
  })
  const readable = new ReadableStream<Uint8Array>({
    start (started) { controller = started },
    pull () { flush() },
    cancel () { link.close(true); readEnded = true; writeEnded = true; finish() }
  }, { highWaterMark: RELAY_WINDOW, size: (chunk) => chunk.byteLength })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => { await link.send(chunk); if (confirmed) await link.taken() },
    close: () => { link.end(); writeEnded = true; finish() },
    abort: () => { link.close(true); readEnded = true; writeEnded = true; finish() }
  })
  link.hello()
  return {
    id: `cluster-relay:${channel}`,
    closed,
    close: async () => {
      link.close(false, undefined, true)
      if (!readEnded) { readEnded = true; controller.close() }
      writeEnded = true
      finish()
      await closed
    },
    readable,
    writable,
    ...addresses,
    setNoDelay: async () => {},
    setKeepAlive: async () => {}
  }
}
