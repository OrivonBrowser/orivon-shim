// `dgram` module target (module-map.ts). Wires orivon.net.udpBind into
// net/dgram-socket.ts -- the transport bittorrent-dht actually binds to.

import { getOrivon } from '../orivon-global.js'
import { retryLimitedListen } from '../limit-retry.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { callable } from '../callable-class.js'
import { Socket as BoundSocket, type SocketOptions } from './dgram-socket.js'
import { codedError } from '../node-errors.js'
import { _createSocketHandle } from './dgram-handle.js'
import { pinNames } from '../pin-names.js'

/** Node's `new dgram.Socket(type[, messageListener])`: the class takes how to bind before them. */
export const Socket = callable(BoundSocket, 'Socket', 2, ([type, listener]) => [udpBind, undefined, settingsOf(type), listener])
export type Socket = BoundSocket
export { _createSocketHandle } from './dgram-handle.js'

const udpBind = async (opts: Parameters<ReturnType<typeof getOrivon>['net']['udpBind']>[0]): ReturnType<ReturnType<typeof getOrivon>['net']['udpBind']> => await retryLimitedListen(async () => await getOrivon().net.udpBind(opts))

/** The options of `createSocket`'s first argument, a type or an object, with the type Node requires. */
function settingsOf (typeOrOptions: unknown): Partial<SocketOptions> {
  const settings = typeof typeOrOptions === 'object' && typeOrOptions !== null ? typeOrOptions as Partial<SocketOptions> : { type: typeOrOptions as SocketOptions['type'] }
  if (settings.type !== 'udp4' && settings.type !== 'udp6') {
    throw codedError(TypeError, 'ERR_SOCKET_BAD_TYPE', 'Bad socket type specified. Valid types are: udp4, udp6')
  }
  return settings
}

/** createSocket('udp4' | 'udp6' | options[, messageListener]). `udp6` is an IPv4 socket in a browser without IPv6 ones. */
export function createSocket (typeOrOptions: unknown, messageListener?: (msg: Buffer, rinfo: unknown) => void): Socket {
  return new BoundSocket(udpBind, undefined, settingsOf(typeOrOptions), messageListener)
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/dgram.js'

// A bundle renames a binding (`createSocket` becomes `a`), so each name is pinned as Node has it.
export default pinNames(nodeModule('dgram', { createSocket, Socket, _createSocketHandle }), { Socket: 'Socket', _createSocketHandle: 'deprecated', createSocket: 'createSocket' })
