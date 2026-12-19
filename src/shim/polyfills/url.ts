// `url` module target (module-map.ts), hand-written: the platform's URL and
// URLSearchParams, Node's file-URL conversions, and the legacy
// parse/format/resolve API older Node code still calls, which the WHATWG URL
// does not replace (it rejects a relative URL and has no Url object).

import { nodeModule } from './module-proxy.js'
// url-a
import { domainToASCII, domainToUnicode } from './url-idna.js'
import { Url, format, parse, resolve, resolveObject } from './url-legacy.js'
// url-b
import { resolve as resolvePath } from 'path/posix'

export const URL = globalThis.URL
export const URLSearchParams = globalThis.URLSearchParams

function nodeTypeError (code: string, message: string): TypeError & { code: string } {
  return Object.assign(new TypeError(message), { code })
}

// The named exports and the members of the default export are grouped by the names built together, so a block
// changes without touching its neighbours: url-a the legacy Url with parse, format and resolve and the domain
// conversions, url-b the file URL conversions, URLPattern and the rest.
// url-a
export { Url, format, parse, resolve, resolveObject, domainToASCII, domainToUnicode }

// url-b
export function fileURLToPath (input: string | URL): string {
  const url = typeof input === 'string' ? new URL(input) : input
  if (url.protocol !== 'file:') throw nodeTypeError('ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file')
  if (url.hostname !== '' && url.hostname !== 'localhost') throw nodeTypeError('ERR_INVALID_FILE_URL_HOST', 'File URL host must be "localhost" or empty')
  if (/%2f/i.test(url.pathname)) throw nodeTypeError('ERR_INVALID_FILE_URL_PATH', 'File URL path must not include encoded / characters')
  return decodeURIComponent(url.pathname)
}

/** A relative path resolves against process.cwd(), the virtual root. The URL pathname setter encodes the rest; these five it would leave literal. */
export function pathToFileURL (path: string): URL {
  const url = new URL('file://')
  url.pathname = resolvePath(path).replace(/%/g, '%25').replace(/\\/g, '%5C').replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/\t/g, '%09')
  return url
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/url.js'

export default nodeModule('url', {
  // url-a
  Url,
  domainToASCII,
  domainToUnicode,
  format,
  parse,
  resolve,
  resolveObject,
  // url-b
  fileURLToPath,
  pathToFileURL,
  // in no block
  URL,
  URLSearchParams
})
