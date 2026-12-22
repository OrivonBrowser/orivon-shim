// `http._connectionListener` called on an emitter that is no `http.Server` of this package (`httpolyglot`'s `tls.Server`,
// `mitm`'s mock): the connection reads that object's own fields, and raises its events on it. A field it does not have
// means what it means to Node: no timeout, no required Host header, the classes of `http`.

import { HttpConnection, type HttpServerHost } from './server-connection.js'
import { IncomingMessage } from './message.js'
import { ServerResponse } from './server-response.js'
import { MAX_HEADER_SIZE } from './request-parser.js'
import { kUniqueHeaders } from './outgoing-options.js'
import { kIncomingMessage, kServerResponse } from './server-symbols.js'
import type { Socket } from '../net/socket.js'

export interface ForeignServer {
  emit: (event: string, ...args: unknown[]) => boolean
  listenerCount: (event: string) => number
  [field: string]: unknown
  [kIncomingMessage]?: typeof IncomingMessage
  [kServerResponse]?: typeof ServerResponse
  [kUniqueHeaders]?: ReadonlySet<string> | null
}

function milliseconds (value: unknown): number {
  return typeof value === 'number' && value > 0 && Number.isFinite(value) ? value : 0
}

export function serveConnection (server: ForeignServer, socket: Socket): void {
  const host = {
    server,
    get timeout () { return milliseconds(server.timeout) },
    get keepAliveTimeout () { return milliseconds(server.keepAliveTimeout) },
    // Node enforces these two from the sweep its own Server sets up, which another object has not.
    headersTimeout: 0,
    requestTimeout: 0,
    stopping: false,
    get joinDuplicateHeaders () { return server.joinDuplicateHeaders === true },
    get keepAliveTimeoutBuffer () { return server.keepAliveTimeoutBuffer },
    get rejectNonStandardBodyWrites () { return server.rejectNonStandardBodyWrites === true },
    get httpAllowHalfOpen () { return server.httpAllowHalfOpen === true },
    get requireHostHeader () { return server.requireHostHeader === true },
    get maxHeaderSize () { return milliseconds(server.maxHeaderSize) || MAX_HEADER_SIZE },
    get requestClasses () {
      return { IncomingMessage: server[kIncomingMessage] ?? IncomingMessage, ServerResponse: server[kServerResponse] ?? ServerResponse }
    },
    get [kUniqueHeaders] () { return server[kUniqueHeaders] ?? null },
    emit: (event: string, ...args: unknown[]) => server.emit(event, ...args),
    listenerCount: (event: string) => server.listenerCount(event),
    connectionClosed: () => {}
  }
  new HttpConnection(host as unknown as HttpServerHost, socket)
}
