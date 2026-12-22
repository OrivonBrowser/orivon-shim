// The cookie jar of a session: the cookies the app set (`session.cookies.set`) or an answer set (`Set-Cookie`), which
// of them an address carries, and the list a restart keeps. Plain data and a clock; the events, the promises and the
// files around it are `session-cookies.ts`.
//
// It follows RFC 6265 as Chromium's store does, for the parts a request of the app's own meets: host-only and domain
// cookies, the default path, `Secure`, the `__Secure-` and `__Host-` prefixes, `Max-Age` before `Expires`, and a
// `SameSite=None` cookie that must be `Secure`. A request the app makes from its main process has no page behind it,
// so every `SameSite` value is sent. The one thing it does not know is the public suffix list: a domain such as
// `co.uk` is taken for any other with a dot.

export type SameSite = 'unspecified' | 'no_restriction' | 'lax' | 'strict'

/** Electron's `Cookie`: what `cookies.get` answers. `expirationDate` is in seconds and only a cookie with an expiry has one. */
export interface Cookie {
  name: string
  value: string
  /** A host-only cookie holds the host; a domain cookie holds it with a leading dot. */
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  httpOnly: boolean
  session: boolean
  expirationDate?: number
  sameSite: SameSite
}

/** Electron's `CookiesSetDetails`. */
export interface CookieDetails {
  url: string
  name?: string
  value?: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  expirationDate?: number
  sameSite?: SameSite
}

/** Electron's `CookiesGetFilter`. */
export interface CookieFilter {
  url?: string
  name?: string
  domain?: string
  path?: string
  secure?: boolean
  session?: boolean
  httpOnly?: boolean
}

export type CookieChangeCause = 'explicit' | 'overwrite' | 'expired' | 'evicted' | 'expired-overwrite'

/** One cookie added or taken away, as the `changed` event reports it. */
export interface CookieChange {
  readonly cookie: Cookie
  readonly cause: CookieChangeCause
  readonly removed: boolean
}

export interface CookieJar {
  /** Stores the cookie, and answers what changed. Throws an `Error` that says which attribute is wrong. */
  set (details: CookieDetails): CookieChange[]
  get (filter: CookieFilter): Cookie[]
  /** Removes the cookies named `name` that `url` would carry. */
  remove (url: string, name: string): CookieChange[]
  /** Removes every cookie, or, given a host, those whose domain is that host or a domain over it. */
  clear (host?: string): CookieChange[]
  /** Removes the cookies `matches` answers `true` for, given a test of whether a cookie's domain is a host or a domain over it. */
  clearWhere (matches: (covers: (host: string) => boolean) => boolean): CookieChange[]
  /** The value of the `Cookie` header `url` carries, or an empty string; with `scripts`, only the cookies a page's script may read. */
  header (url: string | URL, only?: { readonly scripts: boolean }): string
  /** Stores what a page's script wrote to `document.cookie` at `url`: never an `HttpOnly` cookie, nor over one. */
  setFromDocument (url: string | URL, line: string): CookieChange[]
  /** Stores what each `Set-Cookie` line of an answer from `url` says. A line that cannot be read or is refused is skipped. */
  setFromResponse (url: string | URL, lines: readonly string[]): CookieChange[]
  /** Takes out the cookies that have run out, and answers them. */
  purge (): CookieChange[]
  /** The cookies a restart keeps: those with an expiry that has not passed. */
  snapshot (): Cookie[]
  /** Puts a snapshot back. An entry that is not a cookie, or has run out, is skipped. */
  load (entries: readonly unknown[]): void
}

interface Entry {
  cookie: Cookie
  created: number
}

const SAME_SITE: readonly SameSite[] = ['unspecified', 'no_restriction', 'lax', 'strict']
const BAD_TEXT = /[\u0000-\u0008\u000a-\u001f\u007f;]/
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

const parse = (text: string | URL): URL | undefined => {
  if (text instanceof URL) return text
  if (typeof text !== 'string') return undefined
  try { return new URL(text) } catch { return undefined }
}

const isIp = (host: string): boolean => IPV4.test(host) || host.startsWith('[')
const isLoopback = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host)
/** A cookie marked `Secure` is set from and sent to https, and to a loopback host over http. */
const isSecureContext = (url: URL): boolean => url.protocol === 'https:' || url.protocol === 'wss:' || isLoopback(url.hostname)
const sendsTo = (url: URL): boolean => ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)

const defaultPath = (url: URL): string => {
  const { pathname } = url
  const last = pathname.lastIndexOf('/')
  return pathname.startsWith('/') && last > 0 ? pathname.slice(0, last) : '/'
}

const domainMatches = (cookie: Cookie, host: string): boolean => {
  if (cookie.hostOnly) return host === cookie.domain
  const bare = cookie.domain.slice(1)
  return host === bare || host.endsWith(`.${bare}`)
}

const pathMatches = (cookiePath: string, requestPath: string): boolean =>
  cookiePath === requestPath || (requestPath.startsWith(cookiePath) && (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/'))

const keyOf = (cookie: Cookie): string => `${cookie.domain}\n${cookie.path}\n${cookie.name}`
const copy = (cookie: Cookie): Cookie => ({ ...cookie })

/** The entries `url` carries, longer paths first and then the older. */
function carried (entries: Iterable<Entry>, url: URL, now: number): Entry[] {
  if (!sendsTo(url)) return []
  const secure = isSecureContext(url)
  const found: Entry[] = []
  for (const entry of entries) {
    const { cookie } = entry
    if (cookie.expirationDate !== undefined && cookie.expirationDate * 1000 <= now) continue
    if (cookie.secure && !secure) continue
    if (domainMatches(cookie, url.hostname) && pathMatches(cookie.path, url.pathname)) found.push(entry)
  }
  return found.sort((a, b) => b.cookie.path.length - a.cookie.path.length || a.created - b.created)
}

/** What `Set-Cookie` and `cookies.set` share once their text is read. */
interface Wanted {
  name: string
  value: string
  domain: string | undefined
  path: string | undefined
  secure: boolean
  httpOnly: boolean
  expirationDate: number | undefined
  sameSite: SameSite
}

export function createCookieJar (clock: () => number = Date.now): CookieJar {
  const entries = new Map<string, Entry>()
  let sequence = 0

  const make = (url: URL, wanted: Wanted, inResponse: boolean): Cookie => {
    const { name, value } = wanted
    if (!sendsTo(url) || url.hostname === '') throw new Error(`Failed to set cookie: the url ${url.href} has no host to set it for`)
    if (BAD_TEXT.test(name) || name.includes('=')) throw new Error('Failed to set cookie with an invalid name')
    if (BAD_TEXT.test(value)) throw new Error('Failed to set cookie with an invalid value')
    const host = url.hostname
    let domain = host
    let hostOnly = true
    if (wanted.domain !== undefined && wanted.domain !== '') {
      const named = wanted.domain.toLowerCase().replace(/^\./, '')
      const own = isIp(host) || isIp(named) || !named.includes('.')
      if (own ? named !== host : !(host === named || host.endsWith(`.${named}`))) throw new Error('Failed to set cookie with an invalid domain attribute')
      if (!own) { domain = `.${named}`; hostOnly = false }
    }
    if (wanted.path !== undefined && wanted.path !== '' && !wanted.path.startsWith('/')) throw new Error('Failed to set cookie with an invalid path attribute')
    const path = wanted.path === undefined || wanted.path === '' ? defaultPath(url) : wanted.path
    const secure = wanted.secure || (!inResponse && wanted.sameSite === 'no_restriction')
    if (secure && !isSecureContext(url)) throw new Error('Failed to set cookie: a Secure cookie cannot be set from an address that is not secure')
    if (/^__secure-/i.test(name) && !secure) throw new Error('Failed to set cookie: a __Secure- cookie must be Secure')
    if (/^__host-/i.test(name) && !(secure && hostOnly && path === '/')) throw new Error('Failed to set cookie: a __Host- cookie must be Secure, have no domain and have the path /')
    const cookie: Cookie = { name, value, domain, hostOnly, path, secure, httpOnly: wanted.httpOnly, session: wanted.expirationDate === undefined, sameSite: wanted.sameSite }
    if (wanted.expirationDate !== undefined) cookie.expirationDate = wanted.expirationDate
    return cookie
  }

  /** Stores `cookie`, or, when its expiry is past, only takes out the one it names. */
  const store = (cookie: Cookie): CookieChange[] => {
    const key = keyOf(cookie)
    const old = entries.get(key)
    const changes: CookieChange[] = []
    const expired = cookie.expirationDate !== undefined && cookie.expirationDate * 1000 <= clock()
    if (old !== undefined) {
      entries.delete(key)
      changes.push({ cookie: copy(old.cookie), cause: expired ? 'expired-overwrite' : 'overwrite', removed: true })
    }
    if (!expired) {
      entries.set(key, { cookie, created: old?.created ?? sequence++ })
      changes.push({ cookie: copy(cookie), cause: 'explicit', removed: false })
    }
    return changes
  }

  const alive = (): Entry[] => [...entries.values()].filter(({ cookie }) => cookie.expirationDate === undefined || cookie.expirationDate * 1000 > clock())

  /** One `Set-Cookie` line as what it asks for. `undefined`: nothing to store. */
  function read (line: string): Wanted | undefined {
    const [first = '', ...attributes] = line.split(';')
    const equals = first.indexOf('=')
    const name = equals === -1 ? '' : first.slice(0, equals).trim()
    const value = (equals === -1 ? first : first.slice(equals + 1)).trim()
    if (name === '' && value === '') return undefined
    const wanted: Wanted = { name, value, domain: undefined, path: undefined, secure: false, httpOnly: false, expirationDate: undefined, sameSite: 'unspecified' }
    let maxAge: number | undefined
    for (const attribute of attributes) {
      const at = attribute.indexOf('=')
      const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase()
      const given = at === -1 ? '' : attribute.slice(at + 1).trim()
      if (key === 'domain') wanted.domain = given
      else if (key === 'path') wanted.path = given.startsWith('/') ? given : undefined
      else if (key === 'secure') wanted.secure = true
      else if (key === 'httponly') wanted.httpOnly = true
      else if (key === 'samesite') wanted.sameSite = ({ none: 'no_restriction', lax: 'lax', strict: 'strict' } as Record<string, SameSite>)[given.toLowerCase()] ?? 'unspecified'
      else if (key === 'max-age' && /^-?\d+$/.test(given)) maxAge = Number(given)
      else if (key === 'expires') { const date = Date.parse(given); if (!Number.isNaN(date)) wanted.expirationDate = date / 1000 }
    }
    if (maxAge !== undefined) wanted.expirationDate = maxAge <= 0 ? 0 : (clock() + maxAge * 1000) / 1000
    if (wanted.sameSite === 'no_restriction' && !wanted.secure) return undefined
    return wanted
  }

  const clearWhere: CookieJar['clearWhere'] = (matches) => {
    const changes: CookieChange[] = []
    for (const [key, { cookie }] of entries) {
      if (!matches((host) => domainMatches(cookie, host))) continue
      entries.delete(key)
      changes.push({ cookie: copy(cookie), cause: 'explicit', removed: true })
    }
    return changes
  }

  return {
    set (details) {
      const url = parse(details.url)
      if (url === undefined) throw new Error('Failed to set cookie: the url is not a valid address')
      const sameSite = details.sameSite ?? 'unspecified'
      if (!SAME_SITE.includes(sameSite)) throw new TypeError(`Failed to set cookie: the sameSite ${String(sameSite)} is none of ${SAME_SITE.join(', ')}`)
      const expiry = details.expirationDate
      return store(make(url, {
        name: details.name ?? '',
        value: details.value ?? '',
        domain: details.domain,
        path: details.path,
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        expirationDate: typeof expiry === 'number' && Number.isFinite(expiry) ? expiry : undefined,
        sameSite
      }, false))
    },

    get (filter) {
      let list: Entry[]
      if (filter.url !== undefined) {
        const url = parse(filter.url)
        list = url === undefined ? [] : carried(entries.values(), url, clock())
      } else list = alive().sort((a, b) => a.created - b.created)
      const domain = filter.domain?.toLowerCase().replace(/^\./, '')
      return list.map(({ cookie }) => cookie).filter((cookie) =>
        (filter.name === undefined || cookie.name === filter.name) &&
        (domain === undefined || cookie.domain.replace(/^\./, '') === domain || cookie.domain.endsWith(`.${domain}`)) &&
        (filter.path === undefined || cookie.path === filter.path) &&
        (filter.secure === undefined || cookie.secure === filter.secure) &&
        (filter.session === undefined || cookie.session === filter.session) &&
        (filter.httpOnly === undefined || cookie.httpOnly === filter.httpOnly)
      ).map(copy)
    },

    remove (address, name) {
      const url = parse(address)
      if (url === undefined) return []
      const changes: CookieChange[] = []
      for (const entry of carried(entries.values(), url, clock())) {
        if (entry.cookie.name !== name) continue
        entries.delete(keyOf(entry.cookie))
        changes.push({ cookie: copy(entry.cookie), cause: 'explicit', removed: true })
      }
      return changes
    },

    clear (host) {
      return clearWhere((covers) => host === undefined || covers(host))
    },

    clearWhere,

    header (address, only) {
      const url = parse(address)
      if (url === undefined) return ''
      return carried(entries.values(), url, clock()).filter(({ cookie }) => only?.scripts !== true || !cookie.httpOnly).map(({ cookie }) => cookie.name === '' ? cookie.value : `${cookie.name}=${cookie.value}`).join('; ')
    },

    setFromDocument (address, line) {
      const url = parse(address)
      const wanted = url === undefined ? undefined : read(line)
      if (url === undefined || wanted === undefined || wanted.httpOnly) return []
      try {
        const cookie = make(url, wanted, true)
        return entries.get(keyOf(cookie))?.cookie.httpOnly === true ? [] : store(cookie)
      } catch { return [] }
    },

    setFromResponse (address, lines) {
      const url = parse(address)
      const changes: CookieChange[] = []
      if (url === undefined) return changes
      for (const line of lines) {
        const wanted = read(line)
        if (wanted === undefined) continue
        try { changes.push(...store(make(url, wanted, true))) } catch { /* a cookie the store refuses is dropped, as a browser drops it */ }
      }
      return changes
    },

    purge () {
      const changes: CookieChange[] = []
      for (const [key, { cookie }] of entries) {
        if (cookie.expirationDate === undefined || cookie.expirationDate * 1000 > clock()) continue
        entries.delete(key)
        changes.push({ cookie: copy(cookie), cause: 'expired', removed: true })
      }
      return changes
    },

    snapshot () {
      return alive().filter(({ cookie }) => !cookie.session).sort((a, b) => a.created - b.created).map(({ cookie }) => copy(cookie))
    },

    load (given) {
      for (const entry of given) {
        const cookie = entry as Partial<Cookie> | null
        if (typeof cookie !== 'object' || cookie === null) continue
        const { name, value, domain, path, hostOnly, secure, httpOnly, sameSite, expirationDate } = cookie
        if (typeof name !== 'string' || typeof value !== 'string' || typeof domain !== 'string' || typeof path !== 'string') continue
        if (typeof hostOnly !== 'boolean' || typeof secure !== 'boolean' || typeof httpOnly !== 'boolean' || !SAME_SITE.includes(sameSite as SameSite)) continue
        if (typeof expirationDate !== 'number' || !Number.isFinite(expirationDate) || expirationDate * 1000 <= clock()) continue
        const loaded: Cookie = { name, value, domain, hostOnly, path, secure, httpOnly, session: false, expirationDate, sameSite: sameSite as SameSite }
        // What was set since the jar was made is newer than what was kept.
        if (!entries.has(keyOf(loaded))) entries.set(keyOf(loaded), { cookie: loaded, created: sequence++ })
      }
    }
  }
}
