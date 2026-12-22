// `net` module target (module-map.ts). Wires orivon.net.connect into
// net/socket.ts's factory and orivon.net.listen into
// net/server.ts's, and exports isIP/isIPv4/isIPv6 -- README.md
// requirement 1's worked example: k-rpc-socket (underneath bittorrent-dht)
// calls net.isIP() before every send, not a socket method, and its absence
// is what silently breaks the DHT with no error at all.

import { retryLimited, retryLimitedListen } from '../limit-retry.js'
import { getOrivon } from '../orivon-global.js'
import { Socket, createConnectFactory } from './socket.js'
import { Server as ListenerServer, createServerFactory, kListenKind } from './server.js'
import { callable } from '../callable-class.js'
import { invalidArgType } from '../arg-errors.js'
import { isIP, isIPv4, isIPv6 } from './isip.js'
import { BlockList } from './block-list.js'
import { SocketAddress } from './socket-address.js'
import { normalizeArgs } from './args.js'
import {
  getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout
} from './auto-select-family.js'
import { refusingProxy } from '../unimplemented.js'
import { otherNetMember } from './module-refusals.js'
import { _createServerHandle } from './server-handle.js'

export { Socket } from './socket.js'
export { _createServerHandle } from './server-handle.js'
export { isIP, isIPv4, isIPv6 } from './isip.js'
export { BlockList } from './block-list.js'
export { SocketAddress } from './socket-address.js'
// Node's own name for its argument normaliser (lib/net.js): the one `connect`, `Socket#connect` and `listen` read their overloads with.
export { normalizeArgs as _normalizeArgs } from './args.js'
export {
  getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout
} from './auto-select-family.js'
// Node's net.Stream is a legacy alias for net.Socket, not a separate class.
export { Socket as Stream } from './socket.js'

const connect = createConnectFactory(async (opts) => await retryLimited(async () => await getOrivon().net.connect(opts)))
const listen = Object.assign(async (opts: { port: number, scope: 'local' | 'network' }) => await retryLimitedListen(async () => await getOrivon().net.listen(opts)), { [kListenKind]: 'tcp' })
const createServer = createServerFactory(listen)

/** Node's `new net.Server([options][, connectionListener])`: the class takes how to listen before them. */
export const Server = callable(ListenerServer, 'Server', 2, ([options, listener]) => {
  if (typeof options === 'function') return [listen, {}, options]
  if (options !== undefined && options !== null && typeof options !== 'object') throw invalidArgType('options', 'of type object', options)
  return [listen, options ?? {}, listener]
})
export type Server = ListenerServer

export { connect, createServer }
export const createConnection = connect

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs
// (esbuild's CJS interop hands require() the namespace, not this default).
export * from './generated/net.js'

// A135: anything else read off this default export (a bundled CJS
// `require('net')`'s own shape) names the gap instead of reading `undefined`.
export default refusingProxy(
  {
    connect, createConnection: connect, Socket, Stream: Socket, createServer, Server, isIP, isIPv4, isIPv6,
    BlockList, SocketAddress, _normalizeArgs: normalizeArgs, _createServerHandle,
    getDefaultAutoSelectFamily, setDefaultAutoSelectFamily,
    getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout
  },
  otherNetMember
)
