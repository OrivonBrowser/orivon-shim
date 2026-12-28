// What a browser asks another origin before it sends a page's request there: a request a form could not have made (another
// method, a header of the page's own) goes only once an `OPTIONS` request, with no cookie, was answered that this method and
// these headers may come from the page's origin. The check of what the page then reads is `allowsOrigin` (`other-origins.ts`).

/** Whether an answer whose headers are `headers` lets a page of `origin` read it, as the browser's CORS check says. */
export function allowsOrigin (headers: Headers, origin: string, credentials: boolean): boolean {
  const allowed = headers.get('access-control-allow-origin')?.trim()
  if (allowed === '*') return !credentials
  if (allowed !== origin) return false
  return !credentials || headers.get('access-control-allow-credentials')?.trim() === 'true'
}

/**
 * Whether a redirect from `from` to `to` leaves a page of `origin` unnamed, as the Fetch standard says: another origin
 * than the page's sent the request on to a further one, so from here the request is sent and judged as from `null`.
 */
export function taints (origin: string, from: URL, to: URL): boolean {
  const of = (url: URL): string => url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin
  return of(from) !== origin && of(from) !== of(to)
}

/** The headers a page reads of another origin's answer whatever that origin says, as the Fetch standard lists them. */
const SAFELISTED = new Set(['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma'])

/** `answer`, its headers and its clones' cut to what a page of another origin reads: the safelisted ones and those `Access-Control-Expose-Headers` names. */
export function exposed (answer: Response, credentials: boolean, Kept: typeof Headers = Headers): Response {
  const named = listed(answer.headers, 'access-control-expose-headers').map((name) => name.toLowerCase())
  const every = !credentials && named.includes('*')
  const headers = new Kept()
  for (const [name, value] of answer.headers) if (every || SAFELISTED.has(name) || named.includes(name)) headers.append(name, value)
  const cut = (response: Response): Response => {
    const clone = response.clone.bind(response)
    // orivon:locked-global -- `response` is the `Response` a page is handed, never a page global; both descriptors are configurable
    return Object.defineProperties(response, {
      headers: { configurable: true, value: headers },
      clone: { configurable: true, writable: true, value: () => cut(clone()) }
    })
  }
  return cut(answer)
}

const SIMPLE_METHODS = new Set(['GET', 'HEAD', 'POST'])
const FORM_TYPES = new Set(['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'])
/** The bytes that take a header off the standard's list of safe ones. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\x00-\x08\x0a-\x1f"():<>?@[\\\]{}\x7f]/

function simple (name: string, value: string): boolean {
  if (value.length > 128) return false
  switch (name) {
    case 'accept': return !UNSAFE.test(value)
    case 'accept-language': case 'content-language': return /^[\w *,\-.;=]*$/.test(value)
    case 'content-type': return !UNSAFE.test(value) && FORM_TYPES.has(value.split(';')[0]?.trim().toLowerCase() ?? '')
    case 'range': return /^bytes=\d+-\d*$/.test(value)
    default: return false
  }
}

/** The names of the headers of `headers` another origin is asked about, in order. */
function unsafeNames (headers: Headers): string[] {
  const all = [...headers].map(([name, value]): [string, string] => [name.toLowerCase(), value])
  const safe = all.filter(([name, value]) => simple(name, value))
  const tooLong = safe.reduce((length, [, value]) => length + value.length, 0) > 1024
  return all.filter((each) => tooLong || !safe.includes(each)).map(([name]) => name).sort()
}

function listed (headers: Headers, name: string): string[] {
  return (headers.get(name) ?? '').split(',').map((each) => each.trim()).filter((each) => each !== '')
}

export interface Crossing {
  readonly method: string
  readonly headers: Headers
  /** Whether the request takes the person's cookies there. */
  readonly credentials: boolean
}

/** Whether a page of `origin` may send `crossing` to another origin. `ask` sends the `OPTIONS` request with the headers it is given, following no redirect; it is not called for a request a form could have made. */
export async function mayCross ({ method, headers, credentials }: Crossing, origin: string, ask: (headers: Headers) => Promise<Response>): Promise<boolean> {
  const names = unsafeNames(headers)
  if (SIMPLE_METHODS.has(method) && names.length === 0) return true
  const own = new Headers([['origin', origin], ['access-control-request-method', method]])
  if (names.length > 0) own.set('access-control-request-headers', names.join(','))
  const answer = await ask(own)
  await answer.body?.cancel().catch(() => {})
  if (answer.status < 200 || answer.status > 299 || !allowsOrigin(answer.headers, origin, credentials)) return false
  const methods = listed(answer.headers, 'access-control-allow-methods')
  const allowed = listed(answer.headers, 'access-control-allow-headers').map((name) => name.toLowerCase())
  // `*` stands for every one where no cookie goes along, but never for the page's own `Authorization`.
  return (SIMPLE_METHODS.has(method) || methods.includes(method) || (!credentials && methods.includes('*'))) &&
    names.every((name) => allowed.includes(name) || (!credentials && name !== 'authorization' && allowed.includes('*')))
}
