// `protocol.registerSource`: a scheme served from directories of the app's files with no handler of its own. A route
// with a `host` wins over one without, then the longest `path` prefix; the rest of the address's path is resolved
// inside the route's `root`. What leaves the root, is missing, matches no route or is not a `GET` or a `HEAD` fails as
// Chromium's request for a file that is not there.

import { typeOfPath, type FileReader } from './file-response.js'

export interface ProtocolSource {
  readonly routes: ReadonlyArray<{
    readonly match?: { readonly host?: string, readonly path?: string } | undefined
    readonly source: { readonly type: string, readonly root: string, readonly index?: string | undefined, readonly headers?: Readonly<Record<string, string>> | undefined }
  }>
}

/** Throws a `TypeError` naming what is wrong with `source`. */
export function checkSource (source: unknown): asserts source is ProtocolSource {
  const routes = (source as { routes?: unknown } | null | undefined)?.routes
  if (!Array.isArray(routes)) throw new TypeError('protocol.registerSource: the source needs a list of routes')
  for (const route of routes as Array<ProtocolSource['routes'][number] | null>) {
    const given = route?.source
    if (given?.type !== 'directory') throw new TypeError("protocol.registerSource: a route's source.type must be 'directory'")
    if (typeof given.root !== 'string' || !given.root.startsWith('/')) throw new TypeError("protocol.registerSource: a route's source.root must be an absolute path")
    const path = route?.match?.path
    if (path !== undefined && (typeof path !== 'string' || !path.startsWith('/'))) throw new TypeError("protocol.registerSource: a route's match.path must start with '/'")
  }
}

const missing = (): TypeError => new TypeError('net::ERR_FILE_NOT_FOUND')

/** The path under the route's root that `rest` of an address names, or `undefined` for one that leaves it. */
function below (rest: string): string | undefined {
  const segments: string[] = []
  for (const part of rest.split('/')) {
    let name: string
    try { name = decodeURIComponent(part) } catch { return undefined }
    if (name.includes('/') || name.includes('\0')) return undefined
    if (name === '..') { if (segments.pop() === undefined) return undefined } else if (name !== '' && name !== '.') segments.push(name)
  }
  return segments.join('/')
}

/** The handler that serves `source`, read with the realm's `fs`. */
export function sourceHandler (source: ProtocolSource, fs: () => FileReader | undefined): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw missing()
    const url = new URL(request.url)
    const found = source.routes
      .filter(({ match }) => (match?.host === undefined || match.host.toLowerCase() === url.hostname.toLowerCase()) && url.pathname.startsWith(match?.path ?? '/'))
      .sort((one, two) => Number(two.match?.host !== undefined) - Number(one.match?.host !== undefined) || (two.match?.path ?? '/').length - (one.match?.path ?? '/').length)[0]
    if (found === undefined) throw missing()
    let path = below(url.pathname.slice((found.match?.path ?? '/').length))
    if (path === undefined) throw missing()
    if (url.pathname.endsWith('/')) {
      const index = found.source.index ?? 'index.html'
      if (index === '') throw missing()
      path = path === '' ? index : `${path}/${index}`
    }
    const file = `${found.source.root.replace(/\/+$/, '')}/${path}`
    const reader = fs()
    if (reader === undefined || path === '') throw missing()
    let bytes: Uint8Array
    try { bytes = await reader.readFile(file) } catch { throw missing() }
    const headers = new Headers(found.source.headers === undefined ? {} : { ...found.source.headers })
    const type = typeOfPath(file)
    if (type !== '') headers.set('content-type', type)
    headers.set('content-length', String(bytes.byteLength))
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), { headers })
  }
}
