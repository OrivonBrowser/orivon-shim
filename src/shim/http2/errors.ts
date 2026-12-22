// The errors Node's http2 throws (lib/internal/errors.js, Node 24.11.1): the classes core.js and util.js construct,
// with Node's codes, messages and `toString`.

import { receivedText } from '../arg-errors.js'
import { inspect } from '../polyfills/util-inspect.js'

export const kIsNodeError: unique symbol = Symbol('kIsNodeError')

const MESSAGES: Record<string, string> = {
  ERR_HTTP2_ALTSVC_INVALID_ORIGIN: 'HTTP/2 ALTSVC frames require a valid origin',
  ERR_HTTP2_ALTSVC_LENGTH: 'HTTP/2 ALTSVC frames are limited to 16382 bytes',
  ERR_HTTP2_CONNECT_AUTHORITY: ':authority header is required for CONNECT requests',
  ERR_HTTP2_CONNECT_PATH: 'The :path header is forbidden for CONNECT requests',
  ERR_HTTP2_CONNECT_SCHEME: 'The :scheme header is forbidden for CONNECT requests',
  ERR_HTTP2_GOAWAY_SESSION: 'New streams cannot be created after receiving a GOAWAY',
  ERR_HTTP2_HEADERS_AFTER_RESPOND: 'Cannot specify additional headers after response initiated',
  ERR_HTTP2_HEADER_SINGLE_VALUE: 'Header field "%s" must only have a single value',
  ERR_HTTP2_HEADERS_SENT: 'Response has already been initiated.',
  ERR_HTTP2_INFO_STATUS_NOT_ALLOWED: 'Informational status codes cannot be used',
  ERR_HTTP2_INVALID_CONNECTION_HEADERS: 'HTTP/1 Connection specific headers are forbidden: "%s"',
  ERR_HTTP2_INVALID_HEADER_VALUE: 'Invalid value "%s" for header "%s"',
  ERR_HTTP2_INVALID_INFO_STATUS: 'Invalid informational status code: %s',
  ERR_HTTP2_INVALID_ORIGIN: 'HTTP/2 ORIGIN frames require a valid origin',
  ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH: 'Packed settings length must be a multiple of six',
  ERR_HTTP2_INVALID_PSEUDOHEADER: '"%s" is an invalid pseudoheader or is used incorrectly',
  ERR_HTTP2_INVALID_SESSION: 'The session has been destroyed',
  ERR_HTTP2_INVALID_STREAM: 'The stream has been destroyed',
  ERR_HTTP2_MAX_PENDING_SETTINGS_ACK: 'Maximum number of pending settings acknowledgements',
  ERR_HTTP2_NESTED_PUSH: 'A push stream cannot initiate another push stream.',
  ERR_HTTP2_NO_MEM: 'Out of memory',
  ERR_HTTP2_NO_SOCKET_MANIPULATION: 'HTTP/2 sockets should not be directly manipulated (e.g. read and written)',
  ERR_HTTP2_ORIGIN_LENGTH: 'HTTP/2 ORIGIN frames are limited to 16382 bytes',
  ERR_HTTP2_OUT_OF_STREAMS: 'No stream ID is available because maximum stream ID has been reached',
  ERR_HTTP2_PAYLOAD_FORBIDDEN: 'Responses with %s status must not have a payload',
  ERR_HTTP2_PING_CANCEL: 'HTTP2 ping cancelled',
  ERR_HTTP2_PING_LENGTH: 'HTTP2 ping payload must be 8 bytes',
  ERR_HTTP2_PSEUDOHEADER_NOT_ALLOWED: 'Cannot set HTTP/2 pseudo-headers',
  ERR_HTTP2_PUSH_DISABLED: 'HTTP/2 client has disabled push streams',
  ERR_HTTP2_SEND_FILE: 'Directories cannot be sent',
  ERR_HTTP2_SEND_FILE_NOSEEK: 'Offset or length can only be specified for regular files',
  ERR_HTTP2_SESSION_ERROR: 'Session closed with error code %s',
  ERR_HTTP2_SETTINGS_CANCEL: 'HTTP2 session settings canceled',
  ERR_HTTP2_SOCKET_BOUND: 'The socket is already bound to an Http2Session',
  ERR_HTTP2_SOCKET_UNBOUND: 'The socket has been disconnected from the Http2Session',
  ERR_HTTP2_STATUS_101: 'HTTP status code 101 (Switching Protocols) is forbidden in HTTP/2',
  ERR_HTTP2_STATUS_INVALID: 'Invalid status code: %s',
  ERR_HTTP2_STREAM_ERROR: 'Stream closed with error code %s',
  ERR_HTTP2_STREAM_SELF_DEPENDENCY: 'A stream cannot depend on itself',
  ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS: 'Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS',
  ERR_HTTP2_TOO_MANY_INVALID_FRAMES: 'Too many invalid HTTP/2 frames',
  ERR_HTTP2_TRAILERS_ALREADY_SENT: 'Trailing headers have already been sent',
  ERR_HTTP2_TRAILERS_NOT_READY: 'Trailing headers cannot be sent until after the wantTrailers event is emitted',
  ERR_HTTP2_UNSUPPORTED_PROTOCOL: 'protocol "%s" is unsupported.',
  ERR_INVALID_HTTP_TOKEN: '%s must be a valid HTTP token ["%s"]',
  ERR_SOCKET_CLOSED: 'Socket is closed',
  ERR_STREAM_WRITE_AFTER_END: 'write after end'
}

const TYPE_ERRORS = new Set([
  'ERR_HTTP2_ALTSVC_INVALID_ORIGIN', 'ERR_HTTP2_ALTSVC_LENGTH', 'ERR_HTTP2_HEADER_SINGLE_VALUE',
  'ERR_HTTP2_INVALID_CONNECTION_HEADERS', 'ERR_HTTP2_INVALID_HEADER_VALUE', 'ERR_HTTP2_INVALID_ORIGIN',
  'ERR_HTTP2_INVALID_PSEUDOHEADER', 'ERR_HTTP2_ORIGIN_LENGTH', 'ERR_HTTP2_PSEUDOHEADER_NOT_ALLOWED',
  'ERR_INVALID_HTTP_TOKEN', 'ERR_INVALID_ARG_TYPE'
])
const RANGE_ERRORS = new Set([
  'ERR_HTTP2_INFO_STATUS_NOT_ALLOWED', 'ERR_HTTP2_INVALID_INFO_STATUS', 'ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH',
  'ERR_HTTP2_PING_LENGTH', 'ERR_HTTP2_STATUS_INVALID', 'ERR_OUT_OF_RANGE'
])

export function getMessage (code: string, args: readonly unknown[]): string {
  let at = 0
  return (MESSAGES[code] ?? code).replace(/%s/g, () => String(args[at++]))
}

function define (code: string, message: (self: any, args: any[]) => string, Base: ErrorConstructor = TYPE_ERRORS.has(code) ? TypeError as ErrorConstructor : RANGE_ERRORS.has(code) ? RangeError as ErrorConstructor : Error): any {
  const Class = class extends Base {
    code = code
    constructor (...args: any[]) {
      super()
      Object.defineProperty(this, 'message', { value: message(this, args), writable: true, configurable: true })
      // Node's stack opens with `toString()`; the one captured by `super()` has neither the code nor the message.
      const frames = /\n {4}at [\s\S]*$/.exec(this.stack ?? '')?.[0] ?? ''
      Object.defineProperty(this, 'stack', { value: this.toString() + frames, writable: true, configurable: true })
    }

    get [kIsNodeError] (): boolean { return true }
    override toString (): string { return `${this.name} [${code}]: ${this.message}` }
  }
  Object.defineProperty(Class, 'name', { value: 'NodeError' })
  ;(Class as any).HideStackFramesError = Class
  return Class
}

const plain = (code: string): any => define(code, (_self, args) => getMessage(code, args))

function listOr (items: readonly string[]): string {
  return items.length < 3 ? items.join(' or ') : `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]!}`
}

const TYPES = ['string', 'function', 'number', 'object', 'boolean', 'bigint', 'symbol']

/** Node's ERR_INVALID_ARG_TYPE, with `expected` a type name, a class name or a list of them. */
function invalidArgTypeMessage (name: string, expected: string | string[], actual: unknown): string {
  const list = Array.isArray(expected) ? expected : [expected]
  let message = 'The '
  if (name.endsWith(' argument')) message += `${name} `
  else message += `"${name}" ${name.includes('.') ? 'property' : 'argument'} `
  message += 'must be '
  const types: string[] = []
  const instances: string[] = []
  const other: string[] = []
  for (const value of list) {
    if (TYPES.includes(value.toLowerCase())) types.push(value.toLowerCase())
    else if (/^([A-Z][a-z0-9]*)+$/.test(value)) instances.push(value)
    else other.push(value)
  }
  if (instances.length > 0) {
    const at = types.indexOf('object')
    if (at !== -1) { types.splice(at, 1); instances.push('Object') }
  }
  if (types.length > 0) {
    message += `${types.length > 1 ? 'one of type' : 'of type'} ${listOr(types)}`
    if (instances.length > 0 || other.length > 0) message += ' or '
  }
  if (instances.length > 0) {
    message += `an instance of ${listOr(instances)}`
    if (other.length > 0) message += ' or '
  }
  if (other.length > 1) message += `one of ${listOr(other)}`
  else if (other.length === 1) message += `${other[0]!.toLowerCase() !== other[0] ? 'an ' : ''}${other[0]!}`
  return `${message}. ${receivedText(actual)}`
}

function separated (value: unknown): string {
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) > 2 ** 32) return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_')
  return inspect(value)
}

export const codes: Record<string, any> = {}
for (const code of Object.keys(MESSAGES)) codes[code] = plain(code)

codes.ERR_INVALID_ARG_TYPE = define('ERR_INVALID_ARG_TYPE', (_self, [name, expected, actual]) => invalidArgTypeMessage(name, expected, actual))
codes.ERR_INVALID_ARG_VALUE = define('ERR_INVALID_ARG_VALUE', (_self, [name, value, reason = 'is invalid']) => {
  let shown = inspect(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return `The ${String(name).includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${shown}`
}, TypeError as ErrorConstructor)
codes.ERR_INVALID_CHAR = define('ERR_INVALID_CHAR', (_self, [name, field]) => `Invalid character in ${name}${field === undefined ? '' : ` ["${field}"]`}`, TypeError as ErrorConstructor)
codes.ERR_OUT_OF_RANGE = define('ERR_OUT_OF_RANGE', (_self, [name, range, input]) => `The value of "${name}" is out of range. It must be ${range}. Received ${separated(input)}`)
const settingValue = (self: any, [name, actual, min, max]: any[]): string => {
  self.actual = actual
  if (min !== undefined) { self.min = min; self.max = max }
  return `Invalid value for setting "${name}": ${actual}`
}
// Node's carries both classes: a TypeError where the type is wrong, a RangeError where the number is.
codes.ERR_HTTP2_INVALID_SETTING_VALUE = define('ERR_HTTP2_INVALID_SETTING_VALUE', settingValue, TypeError as ErrorConstructor)
codes.ERR_HTTP2_INVALID_SETTING_VALUE.RangeError = define('ERR_HTTP2_INVALID_SETTING_VALUE', settingValue, RangeError as ErrorConstructor)
codes.ERR_HTTP2_STREAM_CANCEL = define('ERR_HTTP2_STREAM_CANCEL', (self, [error]) => {
  let message = 'The pending stream has been canceled'
  if (error) {
    self.cause = error
    if (typeof error.message === 'string') message += ` (caused by: ${error.message})`
  }
  return message
}, Error)
