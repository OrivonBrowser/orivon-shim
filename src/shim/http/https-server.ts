// https.Server: the http server (./server.ts) over a secure listener
// (../net/tls.ts), so the request loop, the timeouts and close() are the ones
// http.Server has, and each connection it serves is a TLSSocket whose
// handshake is done. `req.socket.encrypted` is true, and `authorized`,
// `alpnProtocol`, `servername` and `getPeerCertificate()` read through.
//
// The http machinery attaches to a connection on 'secureConnection'. In Node
// https.Server is a tls.Server; here it is an http.Server with a secure
// listener, and `instanceof tls.Server` answers true through a brand.

import { Server as HttpServer, kListen, type HttpServerOptions, type RequestListener } from './server.js'
import { kSecureAccept } from '../net/server.js'
import { blockListOption } from '../net/block-list-option.js'
import { secureListener } from '../net/tls.js'
import { convertALPNProtocols } from '../net/tls-context.js'
import { checkServerArgument, kTlsServer } from '../net/tls-marks.js'
import type { SecureListenerState } from '../tls-engine/listener.js'
import { callable } from '../callable-class.js'

class HttpsServer extends HttpServer {
  readonly [kTlsServer] = true
  private readonly secure: SecureListenerState
  /** The `ALPNProtocols` option in its wire form, as Node's server holds it. */
  declare ALPNProtocols?: Buffer

  constructor (optionsOrListener?: HttpServerOptions | RequestListener, maybeListener?: RequestListener) {
    checkServerArgument(optionsOrListener)
    const given: HttpServerOptions = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    // Node's https server speaks http/1.1 by ALPN unless it was told what to answer.
    const bare = given as { ALPNProtocols?: unknown, ALPNCallback?: unknown }
    const options: HttpServerOptions = bare.ALPNProtocols || bare.ALPNCallback ? given : { ...given, ALPNProtocols: ['http/1.1'] } as HttpServerOptions
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    const secure = secureListener(options)
    // In Node an https.Server is a tls.Server, so it takes the list and checks it as `net.createServer` does; an
    // http.Server hands the net server fixed options and takes none.
    const blockList = blockListOption({ blockList: options.blockList })
    super({ ...options, [kListen]: options[kListen] ?? secure.listen, [kSecureAccept]: secure.accept }, listener)
    this.secure = secure.state
    const { ALPNProtocols } = options as { ALPNProtocols?: unknown }
    if (ALPNProtocols) convertALPNProtocols(ALPNProtocols, this)
    if (blockList !== undefined) this.blockList = blockList
    // Node's: a handshake that fails is a client's error, like a request that does not parse.
    this.on('tlsClientError', (error: Error, socket: { destroy: (error: Error) => void }) => {
      if (!this.emit('clientError', error, socket)) socket.destroy(error)
    })
  }

  addContext (servername: string, context: unknown): void { this.secure.addContext(servername, context) }
  setSecureContext (options: unknown): void { this.secure.setSecureContext(options) }
  setTicketKeys (keys: unknown): void { this.secure.setTicketKeys(keys) }
  getTicketKeys (): Buffer { return this.secure.getTicketKeys() }
}
export const Server = callable(HttpsServer, 'Server', 2)
export type Server = HttpsServer

/** `https.createServer([options][, requestListener])`. */
export function createServer (optionsOrListener?: HttpServerOptions | RequestListener, listener?: RequestListener): Server {
  return new Server(optionsOrListener, listener)
}
