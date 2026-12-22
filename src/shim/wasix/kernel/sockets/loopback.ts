// Two ends of a connection that never leaves the kernel: a program of a family talking to another of the same family.
// Each end has the shape of an orivon.net TCP socket, so the stream socket above it is the same either way; each
// direction holds at most 64 KiB, so a writer waits for its reader as it would on a real socket.

import type { TcpSocket } from '../../../../contracts/handles.js'
import { formatAddress } from '../../../wasi-p2/addresses.js'
import type { Endpoint } from './address.js'

const HELD_BYTES = 65_536

function direction (): TransformStream<Uint8Array, Uint8Array> {
  const strategy = (): ByteLengthQueuingStrategy => new ByteLengthQueuingStrategy({ highWaterMark: HELD_BYTES })
  return new TransformStream<Uint8Array, Uint8Array>({}, strategy(), strategy())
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
