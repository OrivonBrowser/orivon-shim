// `_tls_wrap` module target (module-map.ts): `TLSSocket`, `Server`, `createServer` and `connect` as `tls` exports them.

import { Server, TLSSocket, connect, createServer } from '../../net/tls.js'
import { pinNames } from '../../pin-names.js'

export { Server, TLSSocket, connect, createServer }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ TLSSocket, Server, createServer, connect }, {
  Server: 'Server',
  TLSSocket: 'TLSSocket',
  connect: 'connect',
  createServer: 'createServer'
})
