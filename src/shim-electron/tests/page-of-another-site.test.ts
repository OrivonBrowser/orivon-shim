// A page with an origin of its own (`other-origins.ts`, `origin`): which cookies of the session its requests carry at
// each address, and which answers it reads. Every request leaves the shim's `http` for a server on this computer.

import { afterEach, describe, expect, it } from 'vitest'
import { createMainFetch } from '../main-fetch.js'
import { openToOtherOrigins } from '../other-origins.js'
import { asPageRequest } from '../protocol.js'
import { cookieAccess, createSessionCookies, type SessionCookies } from '../session-cookies.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

async function server (answer: Parameters<typeof serve>[0]): Promise<Served> {
  const made = await serve(answer)
  servers.push(made)
  return made
}

type PageFetch = (input: string, init?: RequestInit) => Promise<Response>

/** A page of `origin` in a session whose cookies are `cookies`, with `hosts` granted. */
function pageOf (origin: string, hosts: readonly Served[], cookies: SessionCookies): PageFetch {
  const { layer } = grantedHttp(hosts.map((host) => `127.0.0.1:${String(host.port)}`))
  const realm: { fetch: PageFetch } = { fetch: async () => { throw new TypeError('Failed to fetch') } }
  openToOtherOrigins(realm as never, { node: () => layer, cookies: () => cookieAccess(cookies), userAgent: () => '', origin, cors: true, warn: () => {} })
  return realm.fetch
}

const open = { 'access-control-allow-origin': '*', 'set-cookie': 'seen=1; Path=/' }

async function jar (url: string): Promise<SessionCookies> {
  const cookies = createSessionCookies()
  await cookies.set({ url, name: 'plain', value: '1' })
  await cookies.set({ url, name: 'strict', value: '1', sameSite: 'strict' })
  await cookies.set({ url, name: 'anywhere', value: '1', sameSite: 'no_restriction' })
  return cookies
}

describe('a request of a page of another site', () => {
  it('carries the SameSite=None cookies alone, where the page asked for cookies', async () => {
    const other = await server((_request, response) => { response.writeHead(200, { 'access-control-allow-origin': 'null', 'access-control-allow-credentials': 'true' }); response.end('ok') })
    // A loopback host may be given a `Secure` cookie over http.
    const fetch = pageOf('null', [other], await jar(other.origin))
    await expect((await fetch(other.origin, { credentials: 'include' })).text()).resolves.toBe('ok')
    expect(other.seen.map((entry) => [entry.headers.cookie, entry.headers.origin])).toEqual([['anywhere=1', 'null']])
  })

  it('carries every cookie of the page\'s own site', async () => {
    const own = await server((_request, response) => { response.end('mine') })
    const fetch = pageOf(own.origin, [own], await jar(own.origin))
    await (await fetch(`${own.origin}/a`)).text()
    expect(own.seen.map((entry) => entry.headers.cookie)).toEqual(['plain=1; strict=1; anywhere=1'])
  })
})

describe('a request with credentials same-origin that is redirected to another origin', () => {
  it('sends no cookie there, keeps none, names the page, and is read as a request without cookies', async () => {
    const other = await server((_request, response) => { response.writeHead(200, open); response.end('for anybody') })
    const own = await server((_request, response) => { response.writeHead(302, { location: `${other.origin}/landed` }); response.end() })
    const cookies = await jar(other.origin)
    const fetch = pageOf(own.origin, [own, other], cookies)
    await expect((await fetch(`${own.origin}/go`)).text()).resolves.toBe('for anybody')
    expect(other.seen.map((entry) => [entry.headers.cookie, entry.headers.origin])).toEqual([[undefined, own.origin]])
    await expect(cookies.get({ name: 'seen' })).resolves.toEqual([])
  })

  it('is refused where the other origin allows nothing, and so is a way back to the page\'s own', async () => {
    const own: Served = await server((request, response) => {
      if (request.url === '/go') response.writeHead(302, { location: `${other.origin}/back` })
      response.end('mine')
    })
    const other = await server((_request, response) => { response.writeHead(302, { location: `${own.origin}/end`, 'access-control-allow-origin': '*' }); response.end() })
    const fetch = pageOf(own.origin, [own, other], createSessionCookies())
    await expect(fetch(`${own.origin}/go`)).rejects.toThrow('Failed to fetch')
  })
})

describe('a page with an origin of its own', () => {
  it('reads no answer of a custom scheme a hook sends it to, without an Access-Control-Allow-Origin', async () => {
    const other = await server((_request, response) => { response.writeHead(302, { location: 'app://made/x', 'access-control-allow-origin': '*' }); response.end() })
    const { layer } = grantedHttp([`127.0.0.1:${String(other.port)}`])
    const realm: { fetch: PageFetch } = { fetch: async () => { throw new TypeError('Failed to fetch') } }
    const hooks = {
      trip: () => ({
        beforeRequest: async ({ url }: { url: URL }) => url.protocol === 'http:' ? new URL('app://made/x') : undefined,
        beforeRedirect: () => {}, beforeSendHeaders: async (_: unknown, headers: unknown) => headers, sendHeaders: () => {}, errorOccurred: () => {}
      })
    }
    const made = (): Response => {
      const response = new Response('the app\'s')
      // orivon:locked-global -- a `Response` of this test, never a page global
      return Object.defineProperty(response, 'url', { value: 'app://made/x' })
    }
    const schemes = { handles: (url: URL) => url.protocol === 'app:', serve: async () => made(), onFirst: () => {} }
    openToOtherOrigins(realm as never, { node: () => layer, cookies: () => undefined, userAgent: () => '', origin: 'null', cors: true, hooks: () => hooks as never, schemes: () => schemes as never, warn: () => {} })
    await expect(realm.fetch(other.origin)).rejects.toThrow('Failed to fetch')
  })

  it('is named to a handler a hook sends its request to, which asks with no cookie the page did not', async () => {
    const other = await server((_request, response) => { response.end() })
    const { layer } = grantedHttp([`127.0.0.1:${String(other.port)}`])
    const realm: { fetch: PageFetch } = { fetch: async () => { throw new TypeError('Failed to fetch') } }
    const hooks = { trip: () => ({ beforeRequest: async () => new URL('app://made/x'), beforeRedirect: () => {}, errorOccurred: () => {} }) }
    const asked: unknown[] = []
    const schemes = { handles: (url: URL) => url.protocol === 'app:', serve: async (request: Request) => { asked.push([request.headers.get('origin'), request.credentials]); return new Response() }, onFirst: () => {} }
    openToOtherOrigins(realm as never, { node: () => layer, cookies: () => undefined, userAgent: () => '', origin: 'null', cors: true, hooks: () => hooks as never, schemes: () => schemes as never, warn: () => {} })
    await realm.fetch(other.origin, { mode: 'no-cors' }).catch(() => {})
    expect(asked).toEqual([['null', 'omit']])
  })
})

describe('a page\'s request the app\'s handler passes on with net.fetch', () => {
  it('takes the session\'s cookies to the page\'s own origin alone, however the handler writes it anew, and an Origin the app wrote is one of a page there, as in Electron', async () => {
    const own = await server((_request, response) => { response.end('mine') })
    const other = await server((_request, response) => { response.end('theirs') })
    const cookies = await jar(other.origin)
    await cookies.set({ url: own.origin, name: 'mine', value: '1' })
    const { layer } = grantedHttp([own, other].map((each) => `127.0.0.1:${String(each.port)}`))
    const net = createMainFetch({ node: () => layer, access: () => cookieAccess(cookies), userAgent: () => '', origin: () => 'http://site.test', page: async () => new Response(), warn: () => {} })
    const asked = new Request(other.origin)
    asPageRequest(asked, own.origin)
    await net(other.origin, { headers: asked.headers })
    await net(other.origin, { headers: Object.fromEntries(asked.headers) })
    await net(other.origin, { headers: { origin: own.origin }, credentials: 'include' })
    await net(other.origin)
    expect(other.seen.map((entry) => [entry.headers.cookie !== undefined, entry.headers.origin])).toEqual([[false, own.origin], [false, own.origin], [true, own.origin], [true, undefined]])
    await net(own.origin, { headers: { origin: own.origin } })
    expect(own.seen.map((entry) => [entry.headers.cookie?.includes('mine=1'), entry.headers.origin])).toEqual([[true, own.origin]])
  })
})

describe('what an answer to a page of another site sets', () => {
  const setting = { 'set-cookie': ['lax=1; Path=/; SameSite=Lax', 'strict=1; Path=/; SameSite=Strict', 'bare=1; Path=/', 'anywhere=1; Path=/; SameSite=None; Secure'] }
  const stored = async (from: (at: string) => string): Promise<string[]> => {
    let origin = ''
    const other = await server((_request, response) => { response.writeHead(200, { ...setting, 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }); response.end('ok') })
    origin = from(other.origin)
    const cookies = createSessionCookies()
    await (await pageOf(origin, [other], cookies)(other.origin, { credentials: 'include' })).text()
    return (await cookies.get({})).map((cookie) => cookie.name).sort()
  }

  it('is kept where it says SameSite=None alone, as a browser keeps it', async () => {
    expect(await stored(() => 'null')).toEqual(['anywhere'])
    expect(await stored(() => 'http://elsewhere.test')).toEqual(['anywhere'])
  })

  it('is kept whole for a page of the same site', async () => {
    expect(await stored((at) => at.replace(/:\d+$/, ':1'))).toEqual(['anywhere', 'bare', 'lax', 'strict'])
  })
})
