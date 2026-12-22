// `dgram` module target (module-map.ts). Wires orivon.net.udpBind into
// net/dgram-socket.ts -- the transport bittorrent-dht actually binds to.

import { getOrivon } from '../orivon-global.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { Socket, type SocketOptions } from './dgram-socket.js'
import { codedError } from '../node-errors.js'
import { _createSocketHandle } from './dgram-handle.js'

export { Socket } from './dgram-socket.js'
export { _createSocketHandle } from './dgram-handle.js'

/** createSocket('udp4' | 'udp6' | options[, messageListener]). `udp6` is an IPv4 socket: udpBind has no IPv6. */
export function createSocket (typeOrOptions: unknown, messageListener?: (msg: Buffer, rinfo: unknown) => void): Socket {
  const settings = typeof typeOrOptions === 'object' && typeOrOptions !== null ? typeOrOptions as Partial<SocketOptions> : { type: typeOrOptions as SocketOptions['type'] }
  if (settings.type !== 'udp4' && settings.type !== 'udp6') {
    throw codedError(TypeError, 'ERR_SOCKET_BAD_TYPE', 'Bad socket type specified. Valid types are: udp4, udp6')
  }
  const socket = new Socket((opts) => getOrivon().net.udpBind(opts), undefined, settings)
  if (typeof messageListener === 'function') socket.on('message', messageListener)
  return socket
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/dgram.js'

export default nodeModule('dgram', { createSocket, Socket, _createSocketHandle })
