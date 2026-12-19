// `url` module target (module-map.ts), hand-written: the platform's URL and
// URLSearchParams, Node's file-URL conversions, and the legacy
// parse/format/resolve API older Node code still calls, which the WHATWG URL
// does not replace (it rejects a relative URL and has no Url object).

import { nodeModule } from './module-proxy.js'
// url-a
import { domainToASCII, domainToUnicode } from './url-idna.js'
import { Url, format, parse, resolve, resolveObject } from './url-legacy.js'
// url-b
import { invalidArgType } from '../arg-errors.js'
import { refusingExport } from '../generated-refusal.js'
import { nodeModuleRefusal } from './module-proxy.js'
import { fileURLToPath, fileURLToPathBuffer, pathToFileURL } from './url-file.js'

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
export { fileURLToPath, fileURLToPathBuffer, pathToFileURL }

/**
 * The platform's `URLPattern`, as `URL` is the platform's: Chromium's parser answers, where Node's is ada's, so the two
 * can differ on an internationalised pattern or an exotic input. An engine without one gets a stand-in that refuses by name.
 */
export const URLPattern: typeof globalThis.URLPattern = globalThis.URLPattern ??
  refusingExport('URLPattern', (prop) => nodeModuleRefusal('url', prop)) as unknown as typeof globalThis.URLPattern

/** What `urlToHttpOptions` reads of its argument: a URL, or anything with its members. */
interface HttpOptionsSource {
  protocol?: string
  hostname?: string
  hash?: string
  search?: string
  pathname?: string
  port?: string
  username?: string
  password?: string
  href?: string
}

/** Node's `url.urlToHttpOptions(url)`: the options object `http.request` takes, from a URL (or anything shaped like one). */
export function urlToHttpOptions (url: HttpOptionsSource): Record<string, unknown> {
  if (url === null || (typeof url !== 'object' && typeof url !== 'function')) throw invalidArgType('url', 'of type object', url)
  const { hostname, pathname, port, username, password, search } = url
  const options: Record<string, unknown> = {
    __proto__: null,
    ...url, // an own property the caller put on the URL object stays
    protocol: url.protocol,
    hostname: hostname && hostname[0] === '[' ? hostname.slice(1, -1) : hostname,
    hash: url.hash,
    search,
    pathname,
    path: `${pathname || ''}${search || ''}`,
    href: url.href
  }
  if (port !== '') options.port = Number(port)
  if (username || password) {
    options.auth = `${decodeURIComponent(username as string)}:${decodeURIComponent(password as string)}`
  }
  return options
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
  URLPattern,
  fileURLToPath,
  fileURLToPathBuffer,
  pathToFileURL,
  urlToHttpOptions,
  // in no block
  URL,
  URLSearchParams
})
