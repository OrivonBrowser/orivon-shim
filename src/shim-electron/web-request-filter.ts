// The filter of a `session.webRequest` listener: which requests it hears.
//
// `urls` and `excludeUrls` are match patterns, read as Chromium's `URLPattern` reads them for Electron: `<all_urls>`,
// or `<scheme>://<host><path>`. The scheme `*` is `http` or `https`. The host `*` is any host, and `*.` before a name
// is that name and every name under it, never an IP address; a port after the host must be the address's (its scheme's
// own where it names none), `*` or none takes any. In the path, which is matched against the address's path and query,
// `*` stands for any run of characters and every other character, `?` included, is itself; a path that ends in `/*`
// also matches the path without it. `types` lists the kinds of request heard, all where it is left out.
//
// A filter whose `urls` is empty matches every address and warns that `<all_urls>` is the way to ask for that, as
// Electron 35 did when it deprecated the empty list. Provisional: whether Electron 44 still matches every address there
// is not measured; running a listener with `urls: []` in Electron 44 would settle it.

/** The kinds of request Electron names. A request the shim sends is `xhr` (a page's `fetch` or `XMLHttpRequest`) or `other`. */
export type ResourceType = 'mainFrame' | 'subFrame' | 'stylesheet' | 'script' | 'image' | 'font' | 'object' | 'xhr' | 'ping' | 'cspReport' | 'media' |
  'webSocket' | 'other'

const FILTER_TYPES: ReadonlySet<string> = new Set(['mainFrame', 'subFrame', 'stylesheet', 'script', 'image', 'font', 'object', 'xhr', 'ping', 'cspReport',
  'media', 'webSocket'])

/** The schemes whose patterns take `://` and a host, as Chromium's standard schemes do. */
const STANDARD = new Set(['*', 'http', 'https', 'ws', 'wss', 'ftp', 'file'])
const DEFAULT_PORT: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21' }
const IP_ADDRESS = /^(?:\d+\.\d+\.\d+\.\d+|\[.*\])$/

export interface UrlPattern {
  matches: (url: URL) => boolean
}

export interface RequestFilter {
  matches: (url: URL, type: ResourceType) => boolean
  /** Whether some WebSocket's address could pass: a pattern of `ws:` or `wss:`, and no `types` that leaves `webSocket` out. */
  readonly sockets: boolean
}

/** Every request: the filter of a listener given none. */
export const EVERY_REQUEST: RequestFilter = { matches: () => true, sockets: true }

const refused = (pattern: string, why: string): TypeError => new TypeError(`Invalid url pattern ${pattern}: ${why}`)

/** `host` lower-cased and without its trailing dot, as Chromium compares hosts. */
const hostForMatching = (host: string): string => host.toLowerCase().replace(/\.$/, '')

/** `rest`, what follows a scheme's colon, with the host it names, if it names one, in lower case. */
const lowerHost = (rest: string): string => rest.replace(/^\/\/[^/?#]*/, (authority) => authority.toLowerCase())

/** Whether `text` is `glob`, where `*` in `glob` stands for any run of characters. */
function globMatches (glob: string, text: string): boolean {
  const parts = glob.split('*')
  if (parts.length === 1) return glob === text
  const first = parts[0] ?? ''
  const last = parts[parts.length - 1] ?? ''
  if (!text.startsWith(first) || text.length < first.length + last.length || !text.endsWith(last)) return false
  let at = first.length
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at)
    if (found === -1 || found + part.length > text.length - last.length) return false
    at = found + part.length
  }
  return true
}

/** The pattern `pattern` names, or a TypeError naming it and what is wrong with it, for one Chromium's parser refuses. */
export function parsePattern (pattern: string): UrlPattern {
  if (pattern === '<all_urls>') return { matches: () => true }
  const colon = pattern.indexOf(':')
  if (colon <= 0) throw refused(pattern, 'Missing scheme separator.')
  const scheme = pattern.slice(0, colon).toLowerCase()
  if (!/^(?:\*|[a-z][a-z0-9+.-]*)$/.test(scheme)) throw refused(pattern, 'Invalid scheme.')
  const schemeMatches = scheme === '*' ? (test: string) => test === 'http:' || test === 'https:' : (test: string) => test === `${scheme}:`
  if (!STANDARD.has(scheme)) {
    // A scheme of the app's, or one with no host (`data:`, `about:`): the rest is matched against the address after
    // the colon, but for its fragment, which Chromium leaves out of a match, and with a host in any case.
    const rest = lowerHost(pattern.slice(colon + 1))
    return { matches: (url) => schemeMatches(url.protocol) && globMatches(rest, lowerHost(url.href.slice(url.protocol.length).replace(/#.*$/s, ''))) }
  }
  if (!pattern.startsWith('://', colon)) throw refused(pattern, 'Wrong scheme type.')
  const hostStart = colon + 3
  const slash = pattern.indexOf('/', hostStart)
  if (slash === -1) throw refused(pattern, 'Empty path.')
  let host = pattern.slice(hostStart, slash)
  let port = '*'
  const portAt = host.lastIndexOf(':')
  if (portAt !== -1 && portAt > host.lastIndexOf(']')) {
    port = host.slice(portAt + 1)
    host = host.slice(0, portAt)
    if (port !== '*' && (!/^\d{1,5}$/.test(port) || Number(port) > 65535)) throw refused(pattern, 'Invalid port.')
    if (port !== '*') port = String(Number(port))
  }
  if (host === '' && scheme !== 'file') throw refused(pattern, 'Empty host.')
  let subdomains = false
  if (host === '*') {
    subdomains = true
    host = ''
  } else if (host.startsWith('*.')) {
    subdomains = true
    host = host.slice(2)
  }
  if (host.includes('*')) throw refused(pattern, 'Invalid host wildcard.')
  if (host !== '') {
    try { host = new URL(`http://${host}/`).hostname } catch { throw refused(pattern, 'Invalid host.') }
  }
  const wanted = hostForMatching(host)
  const path = pattern.slice(slash)

  const hostMatches = (url: URL): boolean => {
    const test = hostForMatching(url.hostname)
    if (test === wanted || (subdomains && wanted === '')) return true
    if (!subdomains || IP_ADDRESS.test(test)) return false
    return test.length > wanted.length + 1 && test.endsWith(`.${wanted}`)
  }
  const pathMatches = (url: URL): boolean => {
    const test = `${url.pathname}${url.search}`
    return path === `${test}/*` || globMatches(path, test)
  }
  return {
    matches: (url) => schemeMatches(url.protocol) && hostMatches(url) &&
      (port === '*' || port === (url.port === '' ? DEFAULT_PORT[url.protocol] : url.port)) && pathMatches(url)
  }
}

/** The patterns of `value`, a list of strings; `undefined` where it is not one. */
function patternList (value: unknown): UrlPattern[] | undefined {
  if (!Array.isArray(value) || !value.every((each) => typeof each === 'string')) return undefined
  return [...new Set(value as string[])].map(parsePattern)
}

/** The filter an app gave a listener, or a TypeError where it is not one. */
export function parseFilter (given: object, warn: (message: string) => void): RequestFilter {
  const { urls, excludeUrls, types } = given as { urls?: unknown, excludeUrls?: unknown, types?: unknown }
  let include = patternList(urls)
  if (include === undefined) throw new TypeError('Parameter \'filter\' must have property \'urls\'.')
  if (include.length === 0) {
    warn('The urls array in WebRequestFilter is empty, which is deprecated. Please use \'<all_urls>\' to match all URLs.')
    include = [parsePattern('<all_urls>')]
  }
  const exclude = patternList(excludeUrls) ?? []
  const kinds: string[] = Array.isArray(types) && types.every((each) => typeof each === 'string') ? types : []
  for (const kind of kinds) if (!FILTER_TYPES.has(kind)) throw new TypeError(`Invalid type ${kind}`)
  const patterns = Array.isArray(urls) && urls.length > 0 ? urls as string[] : ['<all_urls>']
  return {
    sockets: patterns.some((each) => each === '<all_urls>' || /^wss?:/i.test(each)) && (kinds.length === 0 || kinds.includes('webSocket')),
    matches: (url, type) => include.some((each) => each.matches(url)) && !exclude.some((each) => each.matches(url)) &&
      (kinds.length === 0 || kinds.includes(type))
  }
}
