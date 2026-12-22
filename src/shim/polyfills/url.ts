// `url` module target (module-map.ts), hand-written: the platform's URL and
// URLSearchParams, Node's file-URL conversions, and the legacy
// parse/format/resolve API older Node code still calls, which the WHATWG URL
// does not replace (it rejects a relative URL and has no Url object).

import { nodeModule, nodeModuleRefusal } from './module-proxy.js'
import { domainToASCII, domainToUnicode } from './url-idna.js'
import { Url, format, parse, resolve, resolveObject } from './url-legacy.js'
import { invalidArgType } from '../arg-errors.js'
import { refusingExport } from '../generated-refusal.js'
import { fileURLToPath, fileURLToPathBuffer, pathToFileURL } from './url-file.js'
import { pinNames } from '../pin-names.js'

export const URL = globalThis.URL
export const URLSearchParams = globalThis.URLSearchParams

function nodeTypeError (code: string, message: string): TypeError & { code: string } {
  return Object.assign(new TypeError(message), { code })
}

export { Url, format, parse, resolve, resolveObject, domainToASCII, domainToUnicode }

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

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('url', {
  Url,
  domainToASCII,
  domainToUnicode,
  format,
  parse,
  resolve,
  resolveObject,
  URLPattern,
  fileURLToPath,
  fileURLToPathBuffer,
  pathToFileURL,
  urlToHttpOptions,
  URL,
  URLSearchParams
}), {
  'Url#format': 'format',
  'Url#parse': 'parse',
  'Url#parseHost': 'parseHost',
  'Url#resolve': 'resolve',
  'Url#resolveObject': 'resolveObject',
  domainToASCII: 'domainToASCII',
  domainToUnicode: 'domainToUnicode',
  fileURLToPath: 'fileURLToPath',
  fileURLToPathBuffer: 'fileURLToPathBuffer',
  format: 'urlFormat',
  parse: 'urlParse',
  pathToFileURL: 'pathToFileURL',
  resolve: 'urlResolve',
  resolveObject: 'urlResolveObject',
  urlToHttpOptions: 'urlToHttpOptions'
})
