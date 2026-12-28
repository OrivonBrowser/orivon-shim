// What a redirect does to a request of a page with an origin of its own (`other-origins.ts`): each address it went
// through must allow the page, the page's origin is not named once another origin sent it on to a further one, and the
// page's `connect-src` holds there too. Loopback servers stand for the origins.

import { afterEach, describe, expect, it } from 'vitest'
import { openToOtherOrigins, type OtherOriginsDeps } from '../other-origins.js'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const APP = 'http://app.test'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

/** A server that allows `allow` (none where left out), redirects to what `to` answers, and allows every method and header asked about. */
async function server (allow: string | undefined, to?: () => string): Promise<Served> {
  const made = await serve((request, response) => {
    const headers: Record<string, string> = allow === undefined ? {} : { 'access-control-allow-origin': allow, 'access-control-allow-methods': 'PUT', 'access-control-allow-headers': 'x-own' }
    if (to !== undefined && request.method !== 'OPTIONS') response.writeHead(307, { ...headers, location: to() })
    else response.writeHead(200, headers)
    response.end('done')
  })
  servers.push(made)
  return made
}

type Fetch = (input: unknown, init?: unknown) => Promise<Response>

/** The `fetch` of a page of `origin` that keeps web security, granted every one of the servers. */
function fetchOf (origin: string, more: Partial<OtherOriginsDeps> = {}): Fetch {
  const { layer } = grantedHttp(servers.map((each) => `127.0.0.1:${String(each.port)}`))
  const realm = { fetch: async () => { throw new TypeError('Failed to fetch') }, location: new URL(`${APP}/index.html`) } as unknown as RealmGlobal & { fetch: Fetch }
  openToOtherOrigins(realm, { node: () => layer, cookies: () => undefined, userAgent: () => '', origin, cors: true, warn: () => {}, ...more })
  return realm.fetch
}

const asked = (from: Served): unknown[] => from.seen.map(({ method, headers }) => [method, headers.origin])

describe('a redirected request of a page', () => {
  it('fails where an address of another origin redirects it without allowing the page', async () => {
    const last = await server('*')
    const closed = await server(undefined, () => `${last.origin}/kept`)
    const open = await server('*', () => `${last.origin}/given`)
    const fetch = fetchOf(APP)
    await expect(fetch(`${closed.origin}/on`)).rejects.toThrow('Failed to fetch')
    expect(last.seen).toEqual([])
    await expect(fetch(`${open.origin}/on`).then(async (answer) => await answer.text())).resolves.toBe('done')
  })

  it('is sent as from `null` once another origin sent it on to a further one, and is read only where that is allowed', async () => {
    const named = await server(APP)
    const any = await server('*')
    const first = await server('*', () => `${named.origin}/there`)
    const second = await server('*', () => `${any.origin}/there`)
    const fetch = fetchOf(APP)
    await expect(fetch(`${first.origin}/on`)).rejects.toThrow('Failed to fetch')
    await expect(fetch(`${second.origin}/on`).then(async (answer) => answer.status)).resolves.toBe(200)
    expect([asked(named), asked(any)]).toEqual([[['GET', 'null']], [['GET', 'null']]])
  })

  it('back to the page\'s own origin is asked about first, as from `null`', async () => {
    let via = ''
    const own = await serve((request, response) => {
      // Allows the page's origin by name, and no other.
      response.writeHead(200, { 'access-control-allow-origin': 'http://elsewhere.test' })
      response.end('mine')
    })
    servers.push(own)
    const other = await server('*', () => `${own.origin}/change`)
    via = other.origin
    const fetch = fetchOf(own.origin)
    await expect(fetch(`${via}/on`, { method: 'PUT', headers: { 'x-own': '1' } })).rejects.toThrow('Failed to fetch')
    expect(asked(own)).toEqual([['OPTIONS', 'null']])
  })

  it('goes to no address the page\'s connect-src refuses', async () => {
    const last = await server('*')
    const first = await server('*', () => `${last.origin}/there`)
    const fetch = fetchOf(APP, { allows: (url) => url.origin === first.origin })
    await expect(fetch(`${first.origin}/on`)).rejects.toThrow('Failed to fetch')
    expect(last.seen).toEqual([])
  })
})
