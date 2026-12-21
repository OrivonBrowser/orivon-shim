// `http2` module target (module-map.ts): it loads, with Node's real
// `constants` (http2-constants.generated.json), because http2-wrapper and
// undici read the header and method names from it as they evaluate. The three
// functions that only read and write SETTINGS frames work (http2-settings.ts).
// Every other function refuses by name: no HTTP/2 transport exists over
// orivon.net yet, and a client library falls back to HTTP/1.1 on the error.

import table from './http2-constants.generated.json'
import { getDefaultSettings, getPackedSettings, getUnpackedSettings } from './http2-settings.js'
import { otherHttp2Member } from './module-refusals.js'
import { nodeModule } from './module-proxy.js'

export const constants: Readonly<Record<string, string | number>> = Object.freeze({ ...table.constants })

export const sensitiveHeaders: symbol = Symbol('nodejs.http2.sensitiveHeaders')

export { getDefaultSettings, getPackedSettings, getUnpackedSettings }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/http2.js'

export default nodeModule('http2', { constants, sensitiveHeaders, getDefaultSettings, getPackedSettings, getUnpackedSettings }, otherHttp2Member)
