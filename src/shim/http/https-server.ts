// https.Server: the http server (./server.ts) over a secure listener
// (../net/tls.ts), so the request loop, the timeouts and close() are the ones
// http.Server has, and each connection it serves is a TLSSocket that the broker
// has already handshaken. `req.socket.encrypted` is true, and `authorized`,
// `alpnProtocol`, `servername` and `getPeerCertificate()` read through.
//
// The http machinery attaches to a connection on 'connection', which the
// secure listener emits right before 'secureConnection' with the same socket:
// attaching on both would serve every connection twice, so it attaches on
// 'connection' alone. In Node https.Server is a tls.Server; here it is an
// http.Server with a secure listener, so `instanceof tls.Server` is false.

import { Server as HttpServer, kListen, type HttpServerOptions, type RequestListener } from './server.js'
import { kSecureAccept } from '../net/server.js'
import { blockListOption } from '../net/block-list-option.js'
import { secureListener } from '../net/tls.js'
import { refuseServerMethod } from '../net/tls-server-options.js'

export class Server extends HttpServer {
  constructor (optionsOrListener?: HttpServerOptions | RequestListener, maybeListener?: RequestListener) {
    const options: HttpServerOptions = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    const secure = secureListener(options, 'https.createServer')
    // In Node an https.Server is a tls.Server, so it takes the list and checks it as `net.createServer` does; an
    // http.Server hands the net server fixed options and takes none.
    const blockList = blockListOption({ blockList: options.blockList })
    super({ ...options, [kListen]: options[kListen] ?? secure.listen, [kSecureAccept]: secure.accept }, listener)
    if (blockList !== undefined) this.blockList = blockList
  }

  addContext (): never { throw refuseServerMethod('https.Server', 'addContext') }
  setSecureContext (): never { throw refuseServerMethod('https.Server', 'setSecureContext') }
  setTicketKeys (): never { throw refuseServerMethod('https.Server', 'setTicketKeys') }
  getTicketKeys (): never { throw refuseServerMethod('https.Server', 'getTicketKeys') }
}

/** `https.createServer([options][, requestListener])`. */
export function createServer (optionsOrListener?: HttpServerOptions | RequestListener, listener?: RequestListener): Server {
  return new Server(optionsOrListener, listener)
}
