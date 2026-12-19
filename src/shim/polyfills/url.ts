// `url` module target (module-map.ts), hand-written: the platform's URL and
// URLSearchParams, Node's file-URL conversions, and the legacy
// parse/format/resolve API older Node code still calls, which the WHATWG URL
// does not replace (it rejects a relative URL and has no Url object).

import { nodeModule } from './module-proxy.js'
// url-a
import { parse as parseQuery, stringify as stringifyQuery, type ParsedUrlQuery } from './querystring.js'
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
/** Node's legacy Url object: `url.parse` returns one, and `parseurl` builds its own with `new url.Url()`. */
export class Url {
  protocol: string | null = null
  slashes: boolean | null = null
  auth: string | null = null
  host: string | null = null
  port: string | null = null
  hostname: string | null = null
  hash: string | null = null
  search: string | null = null
  query: string | ParsedUrlQuery | null = null
  pathname: string | null = null
  path: string | null = null
  href = ''

  parse (input: string, parseQueryString = false, slashesDenoteHost = false): this {
    return Object.assign(this, parse(input, parseQueryString, slashesDenoteHost))
  }

  format (): string { return format(this) }
  resolve (relative: string): string { return resolve(this.href, relative) }
  resolveObject (relative: string): Url { return parse(this.resolve(relative)) }

  /** Sets `port` and `hostname` from `host`, leaving `host` itself, as Node's does. */
  parseHost (): void {
    let host = this.host ?? ''
    const match = /:\d*$/.exec(host)
    if (match !== null) {
      if (match[0] !== ':') this.port = match[0].slice(1)
      host = host.slice(0, match.index)
    }
    if (host !== '') this.hostname = host
  }
}

const SLASHED_PROTOCOLS = new Set(['http:', 'https:', 'ftp:', 'gopher:', 'file:', 'ws:', 'wss:'])
const HOSTLESS_PROTOCOLS = new Set(['javascript:'])

function splitAt (text: string, marker: string): [string, string | null] {
  const at = text.indexOf(marker)
  return at === -1 ? [text, null] : [text.slice(0, at), text.slice(at)]
}

/** The characters Node's url.parse percent-encodes wherever they stand after the host (its autoEscapeChars). */
const AUTO_ESCAPE = /[\t\n\r "'<>\\^`{|}]/g

function autoEscape (text: string | null): string | null {
  return text === null ? null : text.replace(AUTO_ESCAPE, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
}

/** As Node's does: a backslash before the query or the hash is a slash. */
function slashesBeforeQuery (input: string): string {
  const end = input.search(/[?#]/)
  return end === -1 ? input.replace(/\\/g, '/') : input.slice(0, end).replace(/\\/g, '/') + input.slice(end)
}

/** Node's legacy url.parse, over the same field rules. */
export function parse (input: string, parseQueryString = false, slashesDenoteHost = false): Url {
  if (typeof input !== 'string') throw nodeTypeError('ERR_INVALID_ARG_TYPE', `The "url" argument must be of type string. Received ${typeof input}`)
  let [rest, hash] = splitAt(slashesBeforeQuery(input.trim()), '#')
  let search: string | null
  ;[rest, search] = splitAt(rest, '?')
  const protocolMatch = /^[a-z0-9.+-]+:/i.exec(rest)
  const protocol = protocolMatch === null ? null : protocolMatch[0].toLowerCase()
  if (protocol !== null) rest = rest.slice(protocol.length)
  const slashes = rest.startsWith('//') && (protocol !== null || slashesDenoteHost) && !HOSTLESS_PROTOCOLS.has(protocol ?? '')
  if (slashes) rest = rest.slice(2)

  let auth: string | null = null
  let host: string | null = null
  let hostname: string | null = null
  let port: string | null = null
  if (protocol !== null && !HOSTLESS_PROTOCOLS.has(protocol) && (slashes || !SLASHED_PROTOCOLS.has(protocol))) {
    const [hostPart, remainder] = splitAt(rest, '/')
    rest = remainder ?? ''
    const at = hostPart.lastIndexOf('@')
    if (at !== -1) auth = decodeURIComponent(hostPart.slice(0, at))
    host = hostPart.slice(at + 1).toLowerCase()
    const portMatch = /:(\d*)$/.exec(host)
    port = portMatch === null || portMatch[1] === '' ? null : portMatch[1] ?? null
    hostname = portMatch === null ? host : host.slice(0, portMatch.index)
  }

  // Everything after the host is escaped as Node escapes it, but for a javascript: URL.
  if (!HOSTLESS_PROTOCOLS.has(protocol ?? '')) {
    rest = autoEscape(rest) ?? ''
    search = autoEscape(search)
    hash = autoEscape(hash)
  }
  let pathname: string | null = rest === '' ? null : rest
  if (pathname === null && hostname !== null && SLASHED_PROTOCOLS.has(protocol ?? '')) pathname = '/'
  const queryText = search === null ? null : search.slice(1)
  const query = parseQueryString ? parseQuery(queryText ?? '') : queryText
  if (parseQueryString && search === null) search = ''
  const path = pathname === null && search === null ? null : (pathname ?? '') + (search ?? '')
  const url = Object.assign(new Url(), { protocol, slashes: slashes ? true : null, auth, host, port, hostname, hash, search, query, pathname, path })
  url.href = format(url)
  return url
}

/** Node's legacy url.format: a Url-shaped object, a WHATWG URL, or a string (parsed first). */
export function format (input: Partial<Url> | URL | string): string {
  if (input instanceof URL) return input.href
  const url = typeof input === 'string' ? parse(input) : input
  const auth = url.auth === undefined || url.auth === null ? '' : encodeURIComponent(url.auth).replace(/%3A/i, ':') + '@'
  let protocol = url.protocol ?? ''
  if (protocol !== '' && !protocol.endsWith(':')) protocol += ':'
  let host = ''
  if (url.host !== undefined && url.host !== null) host = auth + url.host
  else if (url.hostname !== undefined && url.hostname !== null) {
    host = auth + (url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname) + (url.port === undefined || url.port === null ? '' : `:${url.port}`)
  }
  const query = typeof url.query === 'object' && url.query !== null ? stringifyQuery(url.query) : ''
  let search = url.search ?? (query === '' ? '' : `?${query}`)
  let pathname = url.pathname ?? ''
  let hash = url.hash ?? ''
  if (url.slashes === true || SLASHED_PROTOCOLS.has(protocol)) {
    if (url.slashes === true || host !== '') {
      if (pathname !== '' && !pathname.startsWith('/')) pathname = `/${pathname}`
      host = `//${host}`
    }
  }
  if (hash !== '' && !hash.startsWith('#')) hash = `#${hash}`
  if (search !== '' && !search.startsWith('?')) search = `?${search}`
  pathname = pathname.replace(/[?#]/g, (char) => encodeURIComponent(char))
  search = search.replace(/#/g, '%23')
  return protocol + host + pathname + search + hash
}

/** Node's own documented replacement for its legacy resolve, over the WHATWG URL, keeping a relative `from` relative. */
export function resolve (from: string, to: string): string {
  const resolved = new URL(to, new URL(from, 'resolve://'))
  if (resolved.protocol !== 'resolve:') return resolved.toString()
  const { pathname, search, hash } = resolved
  return (from.startsWith('/') ? pathname : pathname.slice(1)) + search + hash
}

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
  format,
  parse,
  resolve,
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
