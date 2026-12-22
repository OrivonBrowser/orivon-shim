// `http` module target (module-map.ts). Real Node code does
// `import http from 'http'` and `import { request } from 'http'` both --
// this file supports either via its default export and its named ones.
//
// Wires `orivon.net.connect` (plaintext, port 80 by default) into
// http/client.ts's factory, and exports the server half (http/server.ts) over
// `orivon.net.listen`. `https.ts` is the file that differs only in which connect
// method, default port and socket it uses -- see its header. It has no server.
// `WebSocket` opens its connection with this module's `request` for `ws:` and
// with `https.ts`'s for `wss:`.

import { ClientRequest, createHttpModule } from './client.js'
import { IncomingMessage } from './message.js'
import { otherHttpMember } from './unsupported.js'
import { Server as HttpServer, createServer, _connectionListener } from './server.js'
import { callable } from '../net/callable.js'
import { ServerResponse } from './server-response.js'
import { OutgoingMessage } from './outgoing-message.js'
import { validateHeaderName, validateHeaderValue } from './header-validation.js'
import { MAX_HEADER_SIZE as maxHeaderSize } from './request-parser.js'
import { STATUS_CODES, METHODS } from './status-codes.js'
import { Agent, globalAgent, type Agent as Agent_ } from './agent.js'
import { refusingProxy } from '../unimplemented.js'
import { request as httpsRequest } from './https.js'
import { createWebSocket } from './websocket.js'
import { CloseEvent, MessageEvent } from './websocket-events.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'

export { ClientRequest, IncomingMessage }
// Node's is a function: `http.Server(listener)` works as `new http.Server(listener)` does.
const Server = callable(HttpServer)

export { STATUS_CODES, METHODS, createServer, Server, ServerResponse, OutgoingMessage, validateHeaderName, validateHeaderValue, maxHeaderSize, Agent, globalAgent, _connectionListener }

const { request, get } = createHttpModule({
  defaultPort: 80,
  protocol: 'http:',
  // Read at each request: a program may assign `http.globalAgent`.
  defaultAgent: () => (moduleExports as unknown as { globalAgent: Agent_ }).globalAgent
})

export { request, get }

export const WebSocket = createWebSocket({ http: request, https: httpsRequest })
export { CloseEvent, MessageEvent }

/**
 * Node sizes a pool of idle parsers with this. The shim has no pool, a request being parsed by its own parser over its
 * own socket, so the argument is checked as Node checks it (an integer from 1 to 2^53 - 1) and nothing else happens.
 */
export function setMaxIdleHTTPParsers (max: unknown): void {
  if (typeof max !== 'number') throw invalidArgType('max', 'of type number', max)
  if (!Number.isInteger(max)) throw outOfRangeError('max', 'an integer', max)
  if (max < 1 || max > Number.MAX_SAFE_INTEGER) throw outOfRangeError('max', `>= 1 && <= ${Number.MAX_SAFE_INTEGER}`, max)
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/http.js'

// A135: anything else read off this default export (Server, validateHeaderName,
// ...) names the gap instead of reading `undefined` -- see http/unsupported.ts.
// `websocketMask` and `websocketUnmask` are the exception: `ws` takes a native masking path when
// either is there, and the Node this shim reports has neither, so each reads `undefined`.
const moduleExports = refusingProxy({
  request, get, createServer, _connectionListener, Server, ServerResponse, OutgoingMessage, IncomingMessage, ClientRequest,
  validateHeaderName, validateHeaderValue, maxHeaderSize, STATUS_CODES, METHODS, Agent, globalAgent,
  WebSocket, CloseEvent, MessageEvent, setMaxIdleHTTPParsers,
  websocketMask: undefined, websocketUnmask: undefined
}, otherHttpMember('http'))
export default moduleExports
