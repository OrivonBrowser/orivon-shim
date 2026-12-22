// `document.cookie` of the app's pages, over the cookie store of the page's session: a script reads what
// `session.cookies.set` and the shim's requests kept, `HttpOnly` hidden, and what it writes those requests send.
//
// In the tab's session the browser's own cookies of the site stay as they were: a write goes to both, a read answers
// both, and a cookie the app takes out of the store is taken out of the browser too. A page of another partition reads
// and writes its session's store alone.

import { cookieAccess, type CookieAccess } from './session-cookies.js'
import type { StorageRealm } from './session-storage.js'

/** The page's own `document.cookie`, past anything defined over it. */
interface NativeCookie {
  get: () => string
  set: (line: string) => void
}

export function nativeCookie (document: object): NativeCookie | undefined {
  for (let at: object | null = document; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const found = Object.getOwnPropertyDescriptor(at, 'cookie')
    if (found === undefined) continue
    const { get, set } = found
    if (get === undefined || set === undefined) return undefined
    return { get: () => get.call(document) as string, set: (line) => { set.call(document, line) } }
  }
  return undefined
}

const nameOf = (pair: string): string => {
  const at = pair.indexOf('=')
  return at === -1 ? '' : pair.slice(0, at)
}

/** `first` and `second` as one `document.cookie`, a name of `second` standing for the same name of `first`. */
function joined (first: string, second: string): string {
  if (second === '') return first
  if (first === '') return second
  const taken = new Set(second.split('; ').map(nameOf))
  return [...first.split('; ').filter((pair) => !taken.has(nameOf(pair))), second].join('; ')
}

/** Takes the cookie out of the browser's own store, as far as a script can: no `HttpOnly` one, and only at the paths named. */
export function expireNative (native: NativeCookie, name: string, paths: readonly string[], domain?: string): void {
  const prefix = name === '' ? '' : `${name}=`
  for (const path of paths) {
    native.set(`${prefix}; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${path}${domain === undefined ? '' : `; domain=${domain}`}`)
  }
}

export interface DocumentCookieDeps {
  /** The `cookies` object of the page's session, read at each access. */
  readonly cookies: () => unknown
  /** `true` for a page of a partition other than the tab's session. */
  readonly isolated: boolean
}

export function installDocumentCookie (realm: StorageRealm, deps: DocumentCookieDeps): void {
  const document = realm.document as { cookie?: unknown } | undefined
  const native = document === undefined ? undefined : nativeCookie(document)
  if (document === undefined || native === undefined) return
  const href = (): string => String(realm.location?.href ?? '')
  const access = (): CookieAccess | undefined => {
    try { return cookieAccess(deps.cookies()) } catch { return undefined }
  }
  if (!deps.isolated) {
    access()?.watch((cookie) => {
      const host = String(realm.location?.hostname ?? '')
      const bare = cookie.domain.replace(/^\./, '')
      if (host !== bare && !host.endsWith(`.${bare}`)) return
      expireNative(native, cookie.name, [cookie.path], cookie.hostOnly ? undefined : cookie.domain)
    })
  }
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    enumerable: true,
    get: () => joined(deps.isolated ? '' : native.get(), access()?.read(href()) ?? ''),
    set: (value: unknown) => {
      const line = String(value)
      const store = access()
      // With no store to keep it in, the browser's own takes the line, as before.
      if (!deps.isolated || store === undefined) native.set(line)
      store?.write(href(), line, deps.isolated)
    }
  })
}
