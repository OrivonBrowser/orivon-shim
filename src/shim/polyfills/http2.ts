// `http2` module target (module-map.ts). Sessions, streams and servers are Node's own lib/internal/http2 over nghttp2
// compiled to WebAssembly (../http2/), carried over the shim's `net` and `tls` sockets. The `constants` are Node's real
// ones (http2-constants.generated.json), which http2-wrapper and undici read as they evaluate, and the three functions
// that only read and write SETTINGS frames are http2-settings.ts.

import table from './http2-constants.generated.json'
import { getDefaultSettings, getPackedSettings, getUnpackedSettings } from './http2-settings.js'
import { otherHttp2Member } from './module-refusals.js'
import { nodeModule } from './module-proxy.js'
import {
  connect, createServer, createSecureServer, performServerHandshake, Http2ServerRequest, Http2ServerResponse
} from '../http2/core.js'
import { kSensitiveHeaders } from '../http2/util.js'
import { pinNames } from '../pin-names.js'

export const constants: Readonly<Record<string, string | number>> = Object.freeze({ ...table.constants })

export const sensitiveHeaders: symbol = kSensitiveHeaders

export { getDefaultSettings, getPackedSettings, getUnpackedSettings }
export { connect, createServer, createSecureServer, performServerHandshake, Http2ServerRequest, Http2ServerResponse }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/http2.js'

// A bundle renames a binding (`getPackedSettings` becomes `a`), so each name is pinned as Node has it.
export default pinNames(nodeModule('http2', {
  constants, sensitiveHeaders, getDefaultSettings, getPackedSettings, getUnpackedSettings,
  connect, createServer, createSecureServer, performServerHandshake, Http2ServerRequest, Http2ServerResponse
}, otherHttp2Member), {
  Http2ServerRequest: 'Http2ServerRequest',
  Http2ServerResponse: 'Http2ServerResponse',
  connect: 'connect',
  createSecureServer: 'createSecureServer',
  createServer: 'createServer',
  getDefaultSettings: 'getDefaultSettings',
  getPackedSettings: 'getPackedSettings',
  getUnpackedSettings: 'getUnpackedSettings',
  performServerHandshake: 'performServerHandshake'
})
