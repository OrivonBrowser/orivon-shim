// `net` module target (module-map.ts). Wires orivon.net.connect into
// net/socket.ts's factory and orivon.net.listen into
// net/server.ts's, and exports isIP/isIPv4/isIPv6 -- README.md
// requirement 1's worked example: k-rpc-socket (underneath bittorrent-dht)
// calls net.isIP() before every send, not a socket method, and its absence
// is what silently breaks the DHT with no error at all.

import { retryLimited, retryLimitedListen } from '../limit-retry.js'
import { getOrivon } from '../orivon-global.js'
import { Socket, createConnectFactory } from './socket.js'
import { Server, createServerFactory, serverArguments, kListenKind } from './server.js'
import { isIP, isIPv4, isIPv6 } from './isip.js'
import { BlockList } from './block-list.js'
import { SocketAddress } from './socket-address.js'
import { normalizeArgs } from './args.js'
import { callable } from './callable.js'
import {
  getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout
} from './auto-select-family.js'
import { refusingProxy } from '../unimplemented.js'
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
const connect = createConnectFactory(async (opts) => await retryLimited(async () => await getOrivon().net.connect(opts)))
const listen = Object.assign(async (opts: { port: number, scope: 'local' | 'network' }) => await retryLimitedListen(async () => await getOrivon().net.listen(opts)), { [kListenKind]: 'tcp' })
const createServer = createServerFactory(listen)
// Node's two are functions: `new net.Server(options, listener)`, `net.Server(listener)` and `net.Socket()` all work.
const PublicSocket = callable(Socket)
const PublicServer = callable(Server, (args) => [listen, ...serverArguments(args)])
// The exported names are types too, as the classes' are.
type PublicSocket = Socket
type PublicServer = Server

export { connect, createServer }
// Node's net.Stream is a legacy alias for net.Socket, not a separate class.
export { PublicSocket as Socket, PublicSocket as Stream, PublicServer as Server }
export const createConnection = connect

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs
// (esbuild's CJS interop hands require() the namespace, not this default).
export * from './generated/net.js'

// A135: anything else read off this default export (a bundled CJS
// `require('net')`'s own shape) names the gap instead of reading `undefined`.
export default refusingProxy(
  {
    connect, createConnection: connect, Socket: PublicSocket, Stream: PublicSocket, createServer, Server: PublicServer, isIP, isIPv4, isIPv6,
    BlockList, SocketAddress, _normalizeArgs: normalizeArgs, _createServerHandle,
    getDefaultAutoSelectFamily, setDefaultAutoSelectFamily,
    getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout
  },
  otherNetMember
)
