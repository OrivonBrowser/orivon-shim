// `net.fetch` and `session.fetch`, main's network: a request to another origin than the site's is made by the shim's
// own client over loopback here (Node's `http` stands in for it), carries the session's cookies that apply, and keeps
// what the answer sets. A request to the site's own origin, or at an address that is not http or https, is the page's
// own `fetch`. Nothing leaves this computer.

import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createMainFetch } from '../main-fetch.js'
import { cookieAccess, createSessionCookies } from '../session-cookies.js'

interface Seen { method: string, url: string, headers: http.IncomingHttpHeaders, body: string }

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => { done() }) })))
})

async function serve (answer: (request: http.IncomingMessage, response: http.ServerResponse, seen: Seen) => void): Promise<{ origin: string, seen: Seen[] }> {
  const seen: Seen[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const entry: Seen = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString() }
      seen.push(entry)
      answer(request, response, entry)
    })
  })
  servers.push(server)
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

const SITE = 'https://site.test'

function setup (extra: { node?: false } = {}): { fetch: ReturnType<typeof createMainFetch>, cookies: ReturnType<typeof createSessionCookies>, page: unknown[][], warned: string[] } {
  const cookies = createSessionCookies()
  const page: unknown[][] = []
  const warned: string[] = []
  const fetch = createMainFetch({
    access: () => cookieAccess(cookies),
    node: () => extra.node === false ? undefined : { http, https, zlib },
    page: async (...args) => { page.push(args); return new Response('from the page') },
    origin: () => SITE,
    userAgent: () => 'Mozilla/5.0 Test',
    warn: (message) => { warned.push(message) }
  })
  return { fetch, cookies, page, warned }
}

describe('a request a cookie applies to', () => {
  it('is made by the shim\'s client with the cookie, and the page\'s fetch is not asked', async () => {
    const { origin, seen } = await serve((_request, response) => { response.writeHead(200, { 'content-type': 'text/plain', 'x-answer': 'yes' }); response.end('hello') })
    const { fetch, cookies, page } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    const response = await fetch(`${origin}/path?q=1`, { headers: { 'X-Mine': 'v' } })
    expect([response.status, response.statusText, response.headers.get('x-answer'), await response.text()]).toEqual([200, 'OK', 'yes', 'hello'])
    expect(response.url).toBe(`${origin}/path?q=1`)
    expect(page).toEqual([])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/path?q=1', headers: { cookie: 'a=1', 'x-mine': 'v', 'user-agent': 'Mozilla/5.0 Test', accept: '*/*' } })
  })

  it('answers the cookies of the session in the order the store gives them', async () => {
    const { origin, seen } = await serve((_request, response) => { response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'old', value: '1' })
    await cookies.set({ url: `${origin}/x`, name: 'deep', value: '2', path: '/x' })
    await fetch(`${origin}/x/y`)
    expect(seen[0]?.headers.cookie).toBe('deep=2; old=1')
  })

  it('keeps the Set-Cookie of the answer, and carries it on the next request', async () => {
    const { origin, seen } = await serve((_request, response) => { response.writeHead(200, { 'set-cookie': ['sid=9; Path=/; HttpOnly', 'theme=dark; Max-Age=60'] }); response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/login`)
    await expect(cookies.get({ url: origin })).resolves.toMatchObject([{ name: 'a' }, { name: 'sid', httpOnly: true, session: true }, { name: 'theme', session: false }])
    await fetch(`${origin}/next`)
    expect(seen[1]?.headers.cookie).toBe('a=1; sid=9; theme=dark')
  })

  it('does not show the app the Set-Cookie header, as a page\'s own fetch does not', async () => {
    const { origin } = await serve((_request, response) => { response.writeHead(200, { 'set-cookie': 'k=v' }); response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    expect((await fetch(`${origin}/`)).headers.get('set-cookie')).toBeNull()
  })

  it('sends a body with its length and the type the body brings, and a header the app set that a page cannot', async () => {
    const { origin, seen } = await serve((_request, response) => { response.end('ok') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/post`, { method: 'POST', body: 'payload é', headers: { Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/' } })
    await fetch(`${origin}/form`, { method: 'POST', body: new URLSearchParams({ a: 'b c' }) })
    expect(seen[0]).toMatchObject({ method: 'POST', body: 'payload é', headers: { 'content-type': 'text/plain;charset=UTF-8', 'content-length': '10', origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/' } })
    // As Electron: with an `Origin` of another site, the cookies go only with `credentials: 'include'`.
    expect([seen[0]?.headers.cookie, seen[1]?.headers.cookie]).toEqual([undefined, 'a=1'])
    expect(seen[1]).toMatchObject({ body: 'a=b+c', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' } })
  })

  it('a Cookie header the app wrote is sent as written, and the store\'s are not added to it', async () => {
    const { origin, seen } = await serve((_request, response) => { response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/`, { headers: { Cookie: 'mine=2' } })
    expect(seen[0]?.headers.cookie).toBe('mine=2')
  })

  it('HEAD and a 204 have no body, and a body streams in the order it came', async () => {
    const { origin } = await serve((request, response) => {
      if (request.url === '/empty') { response.writeHead(204); response.end(); return }
      response.write('one,'); setTimeout(() => { response.end('two') }, 20)
    })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    expect((await fetch(`${origin}/empty`)).body).toBeNull()
    expect((await fetch(`${origin}/`, { method: 'HEAD' })).body).toBeNull()
    const chunks: string[] = []
    const reader = (await fetch(`${origin}/`)).body!.getReader()
    for (let part = await reader.read(); !part.done; part = await reader.read()) chunks.push(new TextDecoder().decode(part.value))
    expect(chunks.join('')).toBe('one,two')
  })

  it('decodes an answer the server compressed whatever was asked', async () => {
    const { origin } = await serve((_request, response) => { response.writeHead(200, { 'content-encoding': 'gzip' }); response.end(zlib.gzipSync('squeezed')) })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    const response = await fetch(`${origin}/`)
    await expect(response.text()).resolves.toBe('squeezed')
  })

  it('asks the server for no compression, which the shim\'s client would have to undo', async () => {
    const { origin, seen } = await serve((_request, response) => { response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/`, { headers: { 'Accept-Encoding': 'gzip, br' } })
    expect(seen[0]?.headers['accept-encoding']).toBe('identity')
  })
})

describe('a redirect', () => {
  it('is followed with the cookies of each address, as a GET after a 302 of a POST, and says it was redirected', async () => {
    const { origin, seen } = await serve((request, response) => {
      if (request.url === '/start') { response.writeHead(302, { location: '/landed', 'set-cookie': 'hop=1' }); response.end(); return }
      response.end('landed')
    })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    const response = await fetch(`${origin}/start`, { method: 'POST', body: 'x' })
    expect([response.redirected, response.url, await response.text()]).toEqual([true, `${origin}/landed`, 'landed'])
    expect(seen.map((entry) => [entry.method, entry.url, entry.headers.cookie, entry.body])).toEqual([['POST', '/start', 'a=1', 'x'], ['GET', '/landed', 'a=1; hop=1', '']])
  })

  it('keeps the method and the body after a 307', async () => {
    const { origin, seen } = await serve((request, response) => {
      if (request.url === '/start') { response.writeHead(307, { location: '/again' }); response.end(); return }
      response.end('')
    })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/start`, { method: 'PUT', body: 'again' })
    expect(seen.map((entry) => [entry.method, entry.url, entry.body])).toEqual([['PUT', '/start', 'again'], ['PUT', '/again', 'again']])
  })

  it('with redirect manual answers the 3xx itself, and with error rejects', async () => {
    const { origin, seen } = await serve((_request, response) => { response.writeHead(302, { location: '/elsewhere' }); response.end() })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    const manual = await fetch(`${origin}/`, { redirect: 'manual' })
    expect([manual.status, manual.headers.get('location')]).toEqual([302, '/elsewhere'])
    await expect(fetch(`${origin}/`, { redirect: 'error' })).rejects.toBeInstanceOf(TypeError)
    expect(seen).toHaveLength(2)
  })

  it('stops after twenty', async () => {
    const { origin } = await serve((_request, response) => { response.writeHead(302, { location: '/loop' }); response.end() })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await expect(fetch(`${origin}/loop`)).rejects.toMatchObject({ name: 'TypeError', cause: { message: expect.stringMatching(/redirects/) } })
  })
})

describe('a request to another origin with no cookie of the session', () => {
  it('is made by the shim\'s client all the same, and the page\'s fetch is not asked', async () => {
    const { origin, seen } = await serve((_request, response) => { response.end('from the server') })
    const { fetch, page } = setup()
    await expect((await fetch(`${origin}/none`, { method: 'POST', body: 'x' })).text()).resolves.toBe('from the server')
    expect([page, seen.map((entry) => [entry.method, entry.url, entry.headers.cookie, entry.body])]).toEqual([[], [['POST', '/none', undefined, 'x']]])
  })

  it('with credentials omit carries no cookie and keeps none', async () => {
    const { origin, seen } = await serve((_request, response) => { response.writeHead(200, { 'set-cookie': 'k=v' }); response.end('') })
    const { fetch, cookies, page } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await fetch(`${origin}/`, { credentials: 'omit' })
    expect([page, seen.map((entry) => entry.headers.cookie)]).toEqual([[], [undefined]])
    await expect(cookies.get({ url: origin })).resolves.toMatchObject([{ name: 'a' }])
  })
})

describe('every other request', () => {
  it('is the page\'s own fetch, called with what the app gave, at the site\'s own origin, a cookie that applies notwithstanding', async () => {
    const { fetch, cookies, page } = setup()
    await cookies.set({ url: SITE, name: 'a', value: '1' })
    const init = { method: 'POST', body: 'x' }
    await expect((await fetch(`${SITE}/a`, init)).text()).resolves.toBe('from the page')
    await fetch(new URL(`${SITE}/b`), { headers: { Cookie: 'mine=1' } })
    expect(page).toEqual([[`${SITE}/a`, init], [new URL(`${SITE}/b`), { headers: { Cookie: 'mine=1' } }]])
  })

  it('is the page\'s own when the address is not http or https, or not an address', async () => {
    const { fetch, page } = setup()
    await fetch('data:text/plain,hi')
    await fetch('/relative')
    expect(page).toEqual([['data:text/plain,hi', undefined], ['/relative', undefined]])
  })

  it('is the page\'s own, and says so once, where the realm has no Node layer to make the request with', async () => {
    const { fetch, page, warned } = setup({ node: false })
    await fetch('https://example.com/a')
    await fetch('https://example.com/b')
    expect(page).toHaveLength(2)
    expect(warned).toHaveLength(1)
    expect(warned[0]).toMatch(/no Node layer/)
  })
})

describe('what goes wrong', () => {
  it('a server that is not there is a TypeError "fetch failed" with the cause, as fetch rejects', async () => {
    const { origin } = await serve((_request, response) => { response.end('') })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => { server.close(() => { done() }) })))
    const error = await fetch(`${origin}/`).catch((thrown: unknown) => thrown) as TypeError & { cause?: { code?: string } }
    expect(error).toBeInstanceOf(TypeError)
    expect([error.message, error.cause?.code]).toEqual(['fetch failed', 'ECONNREFUSED'])
  })

  it('an abort rejects with the signal\'s reason, before and during the request', async () => {
    const { origin } = await serve(() => { /* never answers */ })
    const { fetch, cookies } = setup()
    await cookies.set({ url: origin, name: 'a', value: '1' })
    const before = new AbortController()
    before.abort()
    await expect(fetch(`${origin}/`, { signal: before.signal })).rejects.toMatchObject({ name: 'AbortError' })
    const during = new AbortController()
    const pending = fetch(`${origin}/`, { signal: during.signal })
    setTimeout(() => { during.abort(new DOMException('stop', 'AbortError')) }, 20)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: 'stop' })
  })
})
