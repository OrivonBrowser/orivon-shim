// `dgram` module target (module-map.ts). Wires orivon.net.udpBind into
// net/dgram-socket.ts -- the transport bittorrent-dht actually binds to.

import { getOrivon } from '../orivon-global.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { callable } from '../callable-class.js'
import { Socket as BoundSocket } from './dgram-socket.js'
import { _createSocketHandle } from './dgram-handle.js'

/** Node's `new dgram.Socket(type[, messageListener])`: the class takes how to bind before them. */
export const Socket = callable(BoundSocket, 'Socket', 2, ([_type, listener]) => [udpBind, undefined, listener])
export type Socket = BoundSocket
export { _createSocketHandle } from './dgram-handle.js'

const udpBind = async (opts: Parameters<ReturnType<typeof getOrivon>['net']['udpBind']>[0]): ReturnType<ReturnType<typeof getOrivon>['net']['udpBind']> => await getOrivon().net.udpBind(opts)

/** createSocket('udp4' | 'udp6' | {type, ...}[, messageListener]) -- the type/options are accepted for API-shape compatibility; orivon.net.udpBind has no dual-stack or socket-option surface to route them to. */
export function createSocket (typeOrOptions: unknown, messageListener?: (msg: Buffer, rinfo: unknown) => void): Socket {
  return new Socket(typeOrOptions as never, messageListener as never) as unknown as BoundSocket
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/dgram.js'

export default nodeModule('dgram', { createSocket, Socket, _createSocketHandle })
