// `_tls_wrap` module target (module-map.ts): `TLSSocket`, `Server`, `createServer` and `connect` as `tls` exports them.

import { Server, TLSSocket, connect, createServer } from '../../net/tls.js'

export { Server, TLSSocket, connect, createServer }

export default { TLSSocket, Server, createServer, connect }
