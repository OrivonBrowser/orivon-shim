// `_http_common` module target (module-map.ts): the constants and the two header checks of Node's `_http_common`, copied
// (the checks over http/header-tokens.ts), with `prepareError` and `isLenient`, and its parser: `HTTPParser` over llhttp
// (../../llhttp/), with `parsers` and `freeParser` (http-parsers.ts).

import { HTTP_TOKEN, INVALID_HEADER_CONTENT } from '../../http/header-tokens.js'
import { kIncomingMessage } from '../../http/server-symbols.js'
import { HTTPParser } from '../../llhttp/http-parser.js'
import { kSkipPendingData } from './http-common-symbols.js'
import { freeParser, parsers } from './http-parsers.js'
import { REFUSED_NAMES } from '../../refused-names.generated.js'
import { refusingProxy } from '../../unimplemented.js'
import { otherHttpCommonMember } from './refusals.js'
import { pinNames } from '../../pin-names.js'

/** The table Node reads a short token with: one entry per byte, 1 for a character a token may hold. */
const validTokenChars = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 0-15
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 16-31
  0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 1, 0, // 32-47 (!"#$%&'()*+,-./)
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, // 48-63 (0-9:;<=>?)
  0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, // 64-79 (@A-O)
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, // 80-95 (P-Z[\]^_)
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, // 96-111 (`a-o)
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 0, // 112-127 (p-z{|}~)
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 128-143
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 144-159
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 160-175
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 176-191
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 192-207
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 208-223
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 224-239
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 // 240-255
])

/**
 * Verifies that the given val is a valid HTTP token per RFC 7230 section 3.2.6. Short strings are read with a lookup
 * table and longer ones with the pattern, as Node does, so a value that is no string answers as it does there.
 */
function checkIsHttpToken (val: string): boolean {
  if (val.length >= 10) {
    return HTTP_TOKEN.test(val)
  }

  if (val.length === 0) return false

  for (let i = 0; i < val.length; i++) {
    if (!validTokenChars[val.charCodeAt(i)]) {
      return false
    }
  }
  return true
}

/** True if val contains an invalid field-vchar. */
function checkInvalidHeaderChar (val: string): boolean {
  return INVALID_HEADER_CONTENT.test(val)
}

/** The methods llhttp knows, in its own order: http.METHODS is this list sorted. */
export const methods: string[] = [
  'DELETE', 'GET', 'HEAD', 'POST', 'PUT', 'CONNECT', 'OPTIONS', 'TRACE', 'COPY', 'LOCK', 'MKCOL', 'MOVE', 'PROPFIND',
  'PROPPATCH', 'SEARCH', 'UNLOCK', 'BIND', 'REBIND', 'UNBIND', 'ACL', 'REPORT', 'MKACTIVITY', 'CHECKOUT', 'MERGE',
  'M-SEARCH', 'NOTIFY', 'SUBSCRIBE', 'UNSUBSCRIBE', 'PATCH', 'PURGE', 'MKCALENDAR', 'LINK', 'UNLINK', 'SOURCE', 'QUERY'
]

export const chunkExpression = /(?:^|\W)chunked(?:$|\W)/i
export const continueExpression = /(?:^|\W)100-continue(?:$|\W)/i
export const CRLF = '\r\n'

export function prepareError (err: Error & { rawPacket?: unknown, reason?: unknown }, parser: { getCurrentBuffer: () => unknown }, rawPacket?: unknown): void {
  err.rawPacket = rawPacket || parser.getCurrentBuffer()
  if (typeof err.reason === 'string') {
    err.message = `Parse Error: ${err.reason}`
  }
}

/** Node answers whether `--insecure-http-parser` was passed. A page has no command line, so the answer is its default. */
export function isLenient (): boolean {
  return false
}

export { checkInvalidHeaderChar as _checkInvalidHeaderChar, checkIsHttpToken as _checkIsHttpToken, kIncomingMessage, kSkipPendingData, HTTPParser, freeParser, parsers }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/http-common.js'

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(refusingProxy({
  _checkInvalidHeaderChar: checkInvalidHeaderChar,
  _checkIsHttpToken: checkIsHttpToken,
  chunkExpression,
  continueExpression,
  CRLF,
  methods,
  HTTPParser,
  freeParser,
  parsers,
  kIncomingMessage,
  isLenient,
  prepareError,
  kSkipPendingData
}, otherHttpCommonMember, REFUSED_NAMES._http_common ?? []), {
  _checkInvalidHeaderChar: 'checkInvalidHeaderChar',
  _checkIsHttpToken: 'checkIsHttpToken',
  isLenient: 'isLenient',
  'parsers.ctor': 'parsersCb',
  prepareError: 'prepareError'
})
