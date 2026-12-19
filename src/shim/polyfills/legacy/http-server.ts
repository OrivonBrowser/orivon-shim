// `_http_server` module target (module-map.ts): `STATUS_CODES`, `Server` and `ServerResponse` as `http` exports them, and
// the helpers Node's own server calls on itself, built over the fields and keys the shim's `Server` has: `storeHTTPOptions`
// stores the options it validates, `httpServerPreClose` closes idle connections. `setupConnectionsTracking` does nothing,
// since the shim's server holds each timeout on a timer of its own and keeps no list of connections to sweep.
// `_connectionListener` stays, as it does on `http`.

import { refuseShim, type OrivonShimError } from '../../errors.js'
import { invalidArgType, invalidOption, outOfRangeError } from '../../arg-errors.js'
import { IncomingMessage } from '../../http/message.js'
import { Server } from '../../http/server.js'
import { ServerResponse } from '../../http/server-response.js'
import { kIncomingMessage, kServerResponse } from '../../http/server-symbols.js'
import { STATUS_CODES } from '../../http/status-codes.js'
import { refusingProxy } from '../../unimplemented.js'

/** The key Node's server keeps the timer that sweeps its connections under; the shim's server never starts one. */
export const kConnectionsCheckingInterval: unique symbol = Symbol('http.server.connectionsCheckingInterval')

/** The options Node's `http.Server` reads, as they reach `storeHTTPOptions`. */
interface HttpServerOptions {
  IncomingMessage?: typeof IncomingMessage
  ServerResponse?: typeof ServerResponse
  maxHeaderSize?: number
  insecureHTTPParser?: boolean
  requestTimeout?: number
  headersTimeout?: number
  keepAliveTimeout?: number
  keepAliveTimeoutBuffer?: number
  connectionsCheckingInterval?: number
  requireHostHeader?: boolean
  joinDuplicateHeaders?: boolean
  rejectNonStandardBodyWrites?: boolean
  shouldUpgradeCallback?: (this: HttpServerLike) => boolean
}

/** What `storeHTTPOptions` and `httpServerPreClose` read and write on the server they are given. */
interface HttpServerLike {
  [kIncomingMessage]: unknown
  [kServerResponse]: unknown
  [kConnectionsCheckingInterval]?: unknown
  maxHeaderSize?: number
  insecureHTTPParser?: boolean | undefined
  requestTimeout: number
  headersTimeout: number
  keepAliveTimeout: number
  keepAliveTimeoutBuffer: number
  connectionsCheckingInterval: number
  requireHostHeader: boolean
  joinDuplicateHeaders?: boolean | undefined
  rejectNonStandardBodyWrites: boolean
  shouldUpgradeCallback: (this: HttpServerLike) => boolean
  listenerCount: (name: string) => number
  closeIdleConnections: () => void
}

function validateInteger (value: unknown, name: string, min: number): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > Number.MAX_SAFE_INTEGER) throw outOfRangeError(name, `>= ${min} && <= ${Number.MAX_SAFE_INTEGER}`, value)
}

/** `name` is a field of the options object, which Node words as a property. */
function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw invalidOption(name, 'of type boolean', value)
}

function validateFunction (value: unknown, name: string): asserts value is () => unknown {
  if (typeof value !== 'function') throw invalidOption(name, 'of type function', value)
}

/**
 * Node's `storeHTTPOptions`, called on a server: it checks each option as Node does and stores it where the server reads it.
 * The shim's server applies the classes, `maxHeaderSize` and the four timeouts; `insecureHTTPParser`, `joinDuplicateHeaders`,
 * `rejectNonStandardBodyWrites`, `keepAliveTimeoutBuffer` and `shouldUpgradeCallback` are kept on the server and read by nothing.
 */
export function storeHTTPOptions (this: HttpServerLike, options: HttpServerOptions): void {
  this[kIncomingMessage] = options.IncomingMessage || IncomingMessage
  this[kServerResponse] = options.ServerResponse || ServerResponse

  const maxHeaderSize = options.maxHeaderSize
  if (maxHeaderSize !== undefined) {
    validateInteger(maxHeaderSize, 'maxHeaderSize', 0)
    // Node stores `undefined` for an absent option; the shim's server keeps the default it was built with.
    this.maxHeaderSize = maxHeaderSize
  }

  const insecureHTTPParser = options.insecureHTTPParser
  if (insecureHTTPParser !== undefined) {
    validateBoolean(insecureHTTPParser, 'insecureHTTPParser')
  }
  this.insecureHTTPParser = insecureHTTPParser

  const requestTimeout = options.requestTimeout
  if (requestTimeout !== undefined) {
    validateInteger(requestTimeout, 'requestTimeout', 0)
    this.requestTimeout = requestTimeout
  } else {
    this.requestTimeout = 300_000 // 5 minutes
  }

  const headersTimeout = options.headersTimeout
  if (headersTimeout !== undefined) {
    validateInteger(headersTimeout, 'headersTimeout', 0)
    this.headersTimeout = headersTimeout
  } else {
    this.headersTimeout = Math.min(60_000, this.requestTimeout) // Minimum between 60 seconds or requestTimeout
  }

  if (this.requestTimeout > 0 && this.headersTimeout > 0 && this.headersTimeout > this.requestTimeout) {
    throw outOfRangeError('headersTimeout', '<= requestTimeout', headersTimeout as number)
  }

  const keepAliveTimeout = options.keepAliveTimeout
  if (keepAliveTimeout !== undefined) {
    validateInteger(keepAliveTimeout, 'keepAliveTimeout', 0)
    this.keepAliveTimeout = keepAliveTimeout
  } else {
    this.keepAliveTimeout = 5_000 // 5 seconds;
  }

  const keepAliveTimeoutBuffer = options.keepAliveTimeoutBuffer
  if (keepAliveTimeoutBuffer !== undefined) {
    validateInteger(keepAliveTimeoutBuffer, 'keepAliveTimeoutBuffer', 0)
    this.keepAliveTimeoutBuffer = keepAliveTimeoutBuffer
  } else {
    this.keepAliveTimeoutBuffer = 1000
  }

  const connectionsCheckingInterval = options.connectionsCheckingInterval
  if (connectionsCheckingInterval !== undefined) {
    validateInteger(connectionsCheckingInterval, 'connectionsCheckingInterval', 0)
    this.connectionsCheckingInterval = connectionsCheckingInterval
  } else {
    this.connectionsCheckingInterval = 30_000 // 30 seconds
  }

  const requireHostHeader = options.requireHostHeader
  if (requireHostHeader !== undefined) {
    validateBoolean(requireHostHeader, 'requireHostHeader')
    this.requireHostHeader = requireHostHeader
  } else {
    this.requireHostHeader = true
  }

  const joinDuplicateHeaders = options.joinDuplicateHeaders
  if (joinDuplicateHeaders !== undefined) {
    validateBoolean(joinDuplicateHeaders, 'joinDuplicateHeaders')
  }
  this.joinDuplicateHeaders = joinDuplicateHeaders

  const rejectNonStandardBodyWrites = options.rejectNonStandardBodyWrites
  if (rejectNonStandardBodyWrites !== undefined) {
    validateBoolean(rejectNonStandardBodyWrites, 'rejectNonStandardBodyWrites')
    this.rejectNonStandardBodyWrites = rejectNonStandardBodyWrites
  } else {
    this.rejectNonStandardBodyWrites = false
  }

  const shouldUpgradeCallback = options.shouldUpgradeCallback
  if (shouldUpgradeCallback !== undefined) {
    validateFunction(shouldUpgradeCallback, 'shouldUpgradeCallback')
    this.shouldUpgradeCallback = shouldUpgradeCallback
  } else {
    this.shouldUpgradeCallback = function (this: HttpServerLike) {
      return this.listenerCount('upgrade') > 0
    }
  }
}

/** Node's tracker of idle connections, which the shim's server does without: its timeouts run on timers of their own. */
export function setupConnectionsTracking (this: unknown): void {}

export function httpServerPreClose (server: HttpServerLike): void {
  server.closeIdleConnections()
  clearInterval(server[kConnectionsCheckingInterval] as number | undefined)
}

export { STATUS_CODES, Server, ServerResponse, kServerResponse }

export function otherHttpServerMember (prop: string): OrivonShimError {
  return refuseShim(`_http_server.${prop}`, 'unimplemented',
    `_http_server.${prop} is real Node _http_server surface this shim has not implemented: http.createServer and http.Server ` +
    'are built over orivon.net.listen with a connection loop of their own, which cannot be driven as Node\'s connection listener is.')
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/http-server.js'

export default refusingProxy({
  STATUS_CODES, Server, ServerResponse, setupConnectionsTracking, storeHTTPOptions, kServerResponse, httpServerPreClose, kConnectionsCheckingInterval
}, otherHttpServerMember)
