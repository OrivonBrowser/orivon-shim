// What Chromium reads in a proxy configuration (net/docs/proxy.md) and Electron's `ProxyConfig`: `proxyRules`, the
// proxy for each scheme of an address; `proxyBypassRules`, the addresses that go straight; and the mode. Pure: nothing
// here sends or looks up anything.

export type ProxyScheme = 'direct' | 'http' | 'https' | 'socks4' | 'socks5'

export interface ProxyServer {
  readonly scheme: ProxyScheme
  /** An IPv6 address without its brackets. */
  readonly host: string
  readonly port: number
}

export const DIRECT: ProxyServer = { scheme: 'direct', host: '', port: 0 }

/** The proxies of each scheme of an address, in the order they are tried. `fallback` is the `socks=` list, which a scheme with none of its own takes. */
export interface ProxyRules {
  readonly all?: readonly ProxyServer[] | undefined
  readonly http?: readonly ProxyServer[] | undefined
  readonly https?: readonly ProxyServer[] | undefined
  readonly ftp?: readonly ProxyServer[] | undefined
  readonly fallback?: readonly ProxyServer[] | undefined
}

const PORTS: Readonly<Record<ProxyScheme, number>> = { direct: 0, http: 80, https: 443, socks4: 1080, socks5: 1080 }
/** The schemes a proxy's address may be written with; `socks` alone is SOCKS 5, as Chromium reads a URI. */
const SCHEMES: Readonly<Record<string, ProxyScheme>> = { direct: 'direct', http: 'http', https: 'https', socks: 'socks5', socks4: 'socks4', socks5: 'socks5' }

/** One entry of a list, or `undefined` for one Chromium drops: an unknown scheme, a path, a name with credentials. */
export function parseProxyServer (text: string, scheme: ProxyScheme = 'http'): ProxyServer | undefined {
  const match = /^\s*(?:([a-z0-9+.-]+):\/\/)?(.*?)\/?\s*$/i.exec(text)
  if (match === null) return undefined
  const named = match[1] === undefined ? scheme : SCHEMES[match[1].toLowerCase()]
  if (named === undefined) return undefined
  if (named === 'direct') return match[2] === '' ? DIRECT : undefined
  const at = /^(\[[0-9a-fA-F:.]+\]|[^:[\]/@\s]+)(?::(\d{1,5}))?$/.exec(match[2] ?? '')
  const port = at?.[2] === undefined ? PORTS[named] : Number(at[2])
  if (at === null || port > 65535) return undefined
  return { scheme: named, host: at[1]!.replace(/^\[|\]$/g, '').toLowerCase(), port }
}

export function parseProxyRules (rules: string): ProxyRules {
  const out: { -readonly [Key in keyof ProxyRules]: ProxyServer[] } = {}
  const list = (text: string, scheme: ProxyScheme): ProxyServer[] =>
    text.split(',').map((entry) => parseProxyServer(entry, scheme)).filter((entry): entry is ProxyServer => entry !== undefined)
  for (const part of rules.split(';')) {
    if (part.trim() === '') continue
    const equals = part.indexOf('=')
    if (equals === -1) {
      // A list with no scheme stands for every address, and only where it comes before any `scheme=` entry.
      if (Object.keys(out).length === 0) return { all: list(part, 'http') }
      continue
    }
    const key = part.slice(0, equals).trim().toLowerCase()
    const value = part.slice(equals + 1)
    const field = key === 'socks' ? 'fallback' : key === 'http' || key === 'https' || key === 'ftp' ? key : undefined
    if (field === undefined) continue
    const found = list(value, field === 'fallback' ? 'socks4' : 'http')
    if (found.length > 0) (out[field] ??= []).push(...found)
  }
  return out
}

/**
 * Why `rules` cannot be followed, or `undefined`. A list with no proxy in it, a scheme that is not one, and an entry that
 * would be skipped would each send requests straight that the app meant for a proxy. `direct://` is a list the app wrote.
 */
function unreadableRules (rules: string): string | undefined {
  const usable = (list: string, scheme: ProxyScheme): boolean => list.split(',').some((entry) => parseProxyServer(entry, scheme) !== undefined)
  let start = 0
  let lists = 0
  for (const part of rules.split(';')) {
    const at = start
    start += part.length + 1
    if (part.trim() === '') continue
    const equals = part.indexOf('=')
    const key = part.slice(0, equals === -1 ? 0 : equals).trim().toLowerCase()
    const readable = equals === -1
      ? lists === 0 && usable(part, 'http')
      : ['http', 'https', 'ftp', 'socks'].includes(key) && usable(part.slice(equals + 1), key === 'socks' ? 'socks4' : 'http')
    if (!readable) {
      // Only what follows the last `@` of the whole text is quoted: whatever stands before one may be a password, a
      // piece of it that a `;` cut off among them.
      const hidden = rules.lastIndexOf('@') + 1
      const shown = rules.slice(Math.max(at, hidden), at + part.length).trim()
      const name = hidden <= at ? `'${shown}'` : shown === '' ? 'an entry that may hold a password' : `'${shown}' (its user name and password left out)`
      return `no proxy can be read from ${name} in proxyRules. An entry is [scheme://]host[:port], with no user name or password.`
    }
    // A list with no scheme stands for every address, and nothing after it is read.
    if (equals === -1) return undefined
    lists++
  }
  return lists === 0 ? 'proxyRules names no proxy.' : undefined
}

/** The proxies `url` is sent through, in order; `[DIRECT]` where no rule names one. */
export function proxiesByRules (rules: ProxyRules, url: URL): readonly ProxyServer[] {
  const listed = (list: readonly ProxyServer[] | undefined): readonly ProxyServer[] | undefined => list === undefined || list.length === 0 ? undefined : list
  if (rules.all !== undefined) return listed(rules.all) ?? [DIRECT]
  const scheme = url.protocol.slice(0, -1)
  // A WebSocket takes the `socks=` proxy, else the https one, else the http one.
  const found = scheme === 'ws' || scheme === 'wss'
    ? listed(rules.fallback) ?? listed(rules.https) ?? listed(rules.http)
    : listed(scheme === 'http' ? rules.http : scheme === 'https' ? rules.https : scheme === 'ftp' ? rules.ftp : undefined) ?? listed(rules.fallback)
  return found ?? [DIRECT]
}

/** An IPv4 or IPv6 address as its bytes, or `undefined`. */
export function addressBytes (host: string): number[] | undefined {
  const text = host.replace(/^\[|\]$/g, '')
  const four = (part: string): number[] | undefined => {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part)
    const bytes = match?.slice(1).map(Number)
    return bytes?.every((byte) => byte < 256) === true ? bytes : undefined
  }
  if (!text.includes(':')) return four(text)
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const words = (half: string): number[] | undefined => {
    const out: number[] = []
    for (const [at, group] of half === '' ? [] : half.split(':').entries()) {
      const embedded = four(group)
      if (embedded !== undefined && at === half.split(':').length - 1) out.push(...embedded)
      else if (/^[0-9a-f]{1,4}$/i.test(group)) out.push(parseInt(group, 16) >> 8, parseInt(group, 16) & 255)
      else return undefined
    }
    return out
  }
  const head = words(halves[0]!)
  const tail = halves.length === 2 ? words(halves[1]!) : []
  if (head === undefined || tail === undefined) return undefined
  const gap = 16 - head.length - tail.length
  if (halves.length === 2 ? gap < 2 : head.length !== 16) return undefined
  return [...head, ...new Array<number>(halves.length === 2 ? gap : 0).fill(0), ...tail]
}

/** Whether `address` lies in `network`/`bits`, both as bytes of one family. */
export function inNetwork (address: readonly number[], network: readonly number[], bits: number): boolean {
  if (address.length !== network.length || bits > address.length * 8) return false
  return address.every((byte, at) => {
    const left = Math.max(0, Math.min(8, bits - at * 8))
    const mask = (0xff << (8 - left)) & 0xff
    return (byte & mask) === (network[at]! & mask)
  })
}

const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443, 'ws:': 80, 'wss:': 443, 'ftp:': 21 }
const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()

/** What Chromium sends straight under any proxy: this computer and the addresses of its own link. */
export function isImplicitlyBypassed (url: URL): boolean {
  const host = hostOf(url)
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const address = addressBytes(host)
  if (address === undefined) return false
  return inNetwork(address, [127, 0, 0, 0], 8) || inNetwork(address, [169, 254, 0, 0], 16) ||
    inNetwork(address, addressBytes('::1')!, 128) || inNetwork(address, addressBytes('fe80::')!, 10)
}

/** One rule of the list: whether it matches `url`. `undefined` for a rule that names nothing. */
function bypassRule (text: string): ((url: URL) => boolean) | undefined {
  if (text === '<local>') {
    return (url) => !hostOf(url).includes('.') && addressBytes(hostOf(url)) === undefined
  }
  const scheme = /^([a-z0-9+.-]+):\/\//i.exec(text)
  let rest = scheme === null ? text : text.slice(scheme[0].length)
  const ofScheme = (url: URL): boolean => scheme === null || url.protocol === `${scheme[1]!.toLowerCase()}:`
  const block = /^(.+)\/(\d{1,3})$/.exec(rest)
  if (block !== null) {
    const network = addressBytes(block[1]!)
    if (network === undefined) return undefined
    return (url) => {
      const address = addressBytes(hostOf(url))
      return ofScheme(url) && address !== undefined && inNetwork(address, network, Number(block[2]))
    }
  }
  let port: number | undefined
  const ported = /^(\[[^\]]*\]|[^:]*):(\d{1,5})$/.exec(rest)
  if (ported !== null) {
    rest = ported[1]!
    port = Number(ported[2])
  }
  const ofPort = (url: URL): boolean => port === undefined || port === (url.port === '' ? DEFAULT_PORTS[url.protocol] : Number(url.port))
  const address = addressBytes(rest)
  if (address !== undefined) {
    return (url) => {
      const given = addressBytes(hostOf(url))
      return ofScheme(url) && ofPort(url) && given !== undefined && inNetwork(given, address, address.length * 8)
    }
  }
  if (rest === '') return undefined
  const pattern = (rest.startsWith('.') ? `*${rest}` : rest).toLowerCase()
  const expression = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`)
  return (url) => ofScheme(url) && ofPort(url) && expression.test(hostOf(url))
}

/** Whether `proxyBypassRules` sends `url` straight, the implicit rules among them unless `<-loopback>` takes them out. */
export function parseBypassRules (rules: string): (url: URL) => boolean {
  const entries = rules.split(/[;,]/).map((entry) => entry.trim()).filter((entry) => entry !== '')
  const implicit = !entries.includes('<-loopback>')
  const list = entries.map(bypassRule).filter((rule): rule is (url: URL) => boolean => rule !== undefined)
  return (url) => (implicit && isImplicitlyBypassed(url)) || list.some((rule) => rule(url))
}

export type ProxyMode = 'direct' | 'auto_detect' | 'pac_script' | 'fixed_servers' | 'system'

export interface ProxySettings {
  readonly mode: ProxyMode
  readonly rules: ProxyRules
  readonly bypasses: (url: URL) => boolean
  readonly pacScript: string
}

const MODES: readonly ProxyMode[] = ['direct', 'auto_detect', 'pac_script', 'fixed_servers', 'system']

/**
 * Electron's `ProxyConfig`: with no `mode`, `pac_script` where a script is named and `fixed_servers` else, which with no
 * rules is `direct`. Throws for a mode Electron has not, and where a proxy is asked for and the rules give none to use:
 * Chromium goes straight then, which this does not.
 */
export function readProxyConfig (config: { readonly mode?: unknown, readonly proxyRules?: unknown, readonly pacScript?: unknown, readonly proxyBypassRules?: unknown } | undefined): ProxySettings {
  const text = (value: unknown): string => typeof value === 'string' ? value : ''
  const pacScript = text(config?.pacScript)
  const given = config?.mode ?? (pacScript === '' ? 'fixed_servers' : 'pac_script')
  if (!MODES.includes(given as ProxyMode)) throw new TypeError(`setProxy: '${String(given)}' is not a proxy mode. It is one of ${MODES.join(', ')}.`)
  const written = text(config?.proxyRules)
  if (given === 'fixed_servers' && (config?.mode !== undefined || written !== '')) {
    const why = unreadableRules(written)
    if (why !== undefined) throw new Error(`setProxy: ${why} The proxy is as it was.`)
  }
  const rules = parseProxyRules(written)
  const named = Object.values(rules).some((list) => (list as readonly ProxyServer[]).some((each) => each.scheme !== 'direct'))
  const mode = given === 'fixed_servers' && !named ? 'direct' : given as ProxyMode
  return { mode, rules, bypasses: parseBypassRules(text(config?.proxyBypassRules)), pacScript }
}

const PAC: Readonly<Record<ProxyScheme, string>> = { direct: 'DIRECT', http: 'PROXY', https: 'HTTPS', socks4: 'SOCKS', socks5: 'SOCKS5' }

/** The text Chromium writes a proxy list in, which `resolveProxy` answers. */
export function pacString (servers: readonly ProxyServer[]): string {
  return servers.map((each) => each.scheme === 'direct' ? 'DIRECT' : `${PAC[each.scheme]} ${each.host.includes(':') ? `[${each.host}]` : each.host}:${String(each.port)}`).join('; ')
}

/** What a PAC script's `FindProxyForURL` answered, read as Chromium reads it; an entry it does not know is dropped. */
export function parsePacResult (text: unknown): readonly ProxyServer[] {
  const out: ProxyServer[] = []
  for (const part of String(text ?? '').split(';')) {
    const [word = '', address = ''] = part.trim().split(/\s+/)
    const kind = word.toUpperCase()
    if (kind === 'DIRECT') out.push(DIRECT)
    else {
      const scheme = kind === 'PROXY' || kind === 'HTTP' ? 'http' : kind === 'HTTPS' ? 'https' : kind === 'SOCKS' || kind === 'SOCKS4' ? 'socks4' : kind === 'SOCKS5' ? 'socks5' : undefined
      const server = scheme === undefined || address === '' ? undefined : parseProxyServer(address, scheme)
      if (server !== undefined) out.push(server)
    }
  }
  return out.length === 0 ? [DIRECT] : out
}
