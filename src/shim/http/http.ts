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
import { Server, createServer, _connectionListener } from './server.js'
import { ServerResponse } from './server-response.js'
import { OutgoingMessage } from './outgoing-message.js'
import { validateHeaderName, validateHeaderValue } from './header-validation.js'
import { MAX_HEADER_SIZE as maxHeaderSize } from './request-parser.js'
import { STATUS_CODES, METHODS } from './status-codes.js'
import { Agent, globalAgent, type Agent as Agent_ } from './agent.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import { pinNames } from '../pin-names.js'
import { request as httpsRequest } from './https.js'
import { createWebSocket } from './websocket.js'
import { CloseEvent, MessageEvent } from './websocket-events.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'

export { ClientRequest, IncomingMessage }

export { STATUS_CODES, METHODS, createServer, Server, ServerResponse, OutgoingMessage, validateHeaderName, validateHeaderValue, maxHeaderSize, Agent, globalAgent, _connectionListener }

const { request, get } = createHttpModule({
  defaultPort: 80,
  protocol: 'http:',
  // Read at each request: a program may assign `http.globalAgent`.
  defaultAgent: () => (moduleExports as unknown as { globalAgent: Agent_ }).globalAgent
})

export { request, get }

export const WebSocket = createWebSocket({ http: request, https: httpsRequest })
// The `electron` package carries a page's WebSocket through a session's proxy with a class of requests of its own.
;(WebSocket as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.websocketOver')] = createWebSocket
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
// A bundle renames a binding (`request` becomes `request3`, `Agent` becomes `a`), so each name is pinned as Node has it.
const moduleExports = pinNames(refusingProxy({
  request, get, createServer, _connectionListener, Server, ServerResponse, OutgoingMessage, IncomingMessage, ClientRequest,
  validateHeaderName, validateHeaderValue, maxHeaderSize, STATUS_CODES, METHODS, Agent, globalAgent,
  WebSocket, CloseEvent, MessageEvent, setMaxIdleHTTPParsers,
  websocketMask: undefined, websocketUnmask: undefined
}, otherHttpMember('http'), REFUSED_NAMES.http ?? []), {
  Agent: 'Agent',
  ClientRequest: 'ClientRequest',
  IncomingMessage: 'IncomingMessage',
  OutgoingMessage: 'OutgoingMessage',
  Server: 'Server',
  ServerResponse: 'ServerResponse',
  WebSocket: 'WebSocket',
  _connectionListener: 'connectionListener',
  createServer: 'createServer',
  get: 'get',
  request: 'request',
  setMaxIdleHTTPParsers: 'setMaxIdleHTTPParsers',
  validateHeaderName: 'validateHeaderName',
  validateHeaderValue: 'validateHeaderValue'
})
export default moduleExports
