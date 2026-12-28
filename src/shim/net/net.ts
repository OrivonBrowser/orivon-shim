// `net` module target (module-map.ts). Wires orivon.net.connect into
// net/socket.ts's factory and orivon.net.listen into
// net/server.ts's, and exports isIP/isIPv4/isIPv6 -- README.md
// requirement 1's worked example: k-rpc-socket (underneath bittorrent-dht)
// calls net.isIP() before every send, not a socket method, and its absence
// is what silently breaks the DHT with no error at all.

import { retryLimitedDial, retryLimitedListen } from '../limit-retry.js'
import { getOrivon } from '../orivon-global.js'
import { Socket, createConnectFactory } from './socket.js'
import { Server as ListenerServer, createServerFactory, serverArguments, kListenKind } from './server.js'
import type { NetListenFn } from './server.js'
import { callable } from '../callable-class.js'
import { isIP, isIPv4, isIPv6 } from './isip.js'
import { BlockList } from './block-list.js'
import { SocketAddress } from './socket-address.js'
import { normalizeArgs } from './args.js'
import {
  getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout
} from './auto-select-family.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import { pinNames } from '../pin-names.js'
import { otherNetMember } from './module-refusals.js'
import { _createServerHandle } from './server-handle.js'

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
const connect = createConnectFactory(async (opts) => await retryLimitedDial(opts.signal, async () => await getOrivon().net.connect(opts)))
const listen = Object.assign(async (opts: Parameters<NetListenFn>[0]) => await retryLimitedListen(async () => await getOrivon().net.listen(opts)), { [kListenKind]: 'tcp' })
const createServer = createServerFactory(listen)
/** Node's `new net.Server([options][, connectionListener])`: the class takes how to listen before them. */
export const Server = callable(ListenerServer, 'Server', 2, (args) => [listen, ...serverArguments(args)])
export type Server = ListenerServer

export { connect, createServer }
export { Socket } from './socket.js'
// Node's net.Stream is a legacy alias for net.Socket, not a separate class.
export { Socket as Stream } from './socket.js'
export const createConnection = connect

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs
// (esbuild's CJS interop hands require() the namespace, not this default).
export * from './generated/net.js'

// A135: anything else read off this default export (a bundled CJS
// `require('net')`'s own shape) names the gap instead of reading `undefined`.
// A bundle renames a binding (`connect` becomes `connect2`, or `a`), so each name is pinned as Node has it.
export default pinNames(
  refusingProxy(
    {
      connect, createConnection: connect, Socket, Stream: Socket, createServer, Server, isIP, isIPv4, isIPv6,
      BlockList, SocketAddress, _normalizeArgs: normalizeArgs, _createServerHandle,
      getDefaultAutoSelectFamily, setDefaultAutoSelectFamily,
      getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout
    },
    otherNetMember,
    REFUSED_NAMES.net ?? []
  ),
  {
    BlockList: 'BlockList',
    Server: 'Server',
    Socket: 'Socket',
    SocketAddress: 'SocketAddress',
    _createServerHandle: 'createServerHandle',
    Stream: 'Socket',
    _normalizeArgs: '_normalizeArgs',
    connect: 'connect',
    createConnection: 'connect',
    createServer: 'createServer',
    getDefaultAutoSelectFamily: 'getDefaultAutoSelectFamily',
    getDefaultAutoSelectFamilyAttemptTimeout: 'getDefaultAutoSelectFamilyAttemptTimeout',
    isIP: 'isIP',
    isIPv4: 'isIPv4',
    isIPv6: 'isIPv6',
    setDefaultAutoSelectFamily: 'setDefaultAutoSelectFamily',
    setDefaultAutoSelectFamilyAttemptTimeout: 'setDefaultAutoSelectFamilyAttemptTimeout'
  }
)
