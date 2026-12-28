// `net.fetch` and `session.fetch` are main's network, as in Electron: a request to an http or https address of another
// origin is sent by the shim's own client, whatever cookies the session has, with the session's cookies and through its
// `webRequest` hooks, and no cross-site rule stands between main and the answer. It needs the site's network permission
// for the host, and never carries the person's own browser cookies. A request to the site's own origin stays the
// browser's. Every request leaves the shim's `http` for a server on this computer; the page's own `fetch` is a stand-in
// that refuses another origin as the browser's CORS check would.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const SITE = 'http://site.test'

const servers: Served[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

/** A loopback server whose answers send no CORS header, and set a cookie named for the path. */
async function server (): Promise<Served> {
  const made = await serve((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': `seen${String(request.url).replace(/\W/g, '-')}=1; Path=/` })
    response.end(`answer of ${String(request.url)}`)
  })
  servers.push(made)
  return made
}

interface Page {
  readonly electron: ElectronModule
  readonly realm: RealmGlobal & { fetch: (input: unknown, init?: unknown) => Promise<Response> }
  /** What reached the page's own `fetch`, as given. */
  readonly asked: unknown[][]
  /** Every dial the shim's `http` made, granted or not. */
  readonly dials: string[]
}

/** A built app's page at `SITE`, whose runtime carries the shim's `http` with `granted` allowed and nothing else. */
function page (granted: readonly Served[]): Page {
  const asked: unknown[][] = []
  const own = async (...args: unknown[]): Promise<Response> => {
    asked.push(args)
    const [input] = args
    const address = new URL(input instanceof Request ? input.url : String(input), `${SITE}/`)
    if (address.origin !== SITE) throw new TypeError('Failed to fetch')
    return new Response('from the site')
  }
  const { electron, global } = realPage({ fetch: own, location: new URL(`${SITE}/index.html`) as unknown as Location })
  const { layer, dials } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https, buffer: { Buffer } }
  // The runtime script writes its slot after the parts are composed, as it does here.
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { electron, realm: global as Page['realm'], asked, dials }
}

describe('net.fetch to another origin', () => {
  it('reads the answer of a server that sends no CORS header, with no cookie of the session set, and keeps what it sets', async () => {
    const other = await server()
    const { electron, asked } = page([other])
    const response = await electron.net.fetch(`${other.origin}/first`)
    await expect(response.text()).resolves.toBe('answer of /first')
    await electron.net.fetch(`${other.origin}/second`)
    expect([asked, other.seen.map(({ url, headers }) => [url, headers.cookie])]).toEqual([[], [['/first', undefined], ['/second', 'seen-first=1']]])
    await expect(electron.session.defaultSession.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'seen-first' }, { name: 'seen-second' }])
  })

  it('sends the default session\'s cookie and passes its hooks, as a request of main: type other, no webContents', async () => {
    const other = await server()
    const { electron } = page([other])
    const { defaultSession } = electron.session
    await defaultSession.cookies.set({ url: other.origin, name: 'CONSENT', value: 'YES+' })
    const heard: Array<Record<string, unknown>> = []
    defaultSession.webRequest.onBeforeSendHeaders(({ requestHeaders }: { requestHeaders: Record<string, string> }, callback: (response: unknown) => void) => {
      callback({ requestHeaders: { ...requestHeaders, Referer: 'https://www.youtube.com/' } })
    })
    defaultSession.webRequest.onCompleted((details: Record<string, unknown>) => { heard.push(details) })
    await (await electron.net.fetch(`${other.origin}/main`)).text()
    expect(other.seen[0]?.headers).toMatchObject({ cookie: 'CONSENT=YES+', referer: 'https://www.youtube.com/' })
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ resourceType: 'other', url: `${other.origin}/main`, statusCode: 200 })
    expect(['webContents', 'webContentsId', 'initiatorOrigin'].filter((name) => name in heard[0]!)).toEqual([])
  })

  it('sends Origin null once a redirect has left the origin main wrote it for', async () => {
    const last = await server()
    const first = await serve((_request, response) => { response.writeHead(307, { location: `${last.origin}/to` }).end() })
    servers.push(first)
    const { electron } = page([first, last])
    await (await electron.net.fetch(`${first.origin}/from`, { headers: { Origin: first.origin } })).text()
    expect([first.seen[0]?.headers.origin, last.seen[0]?.headers.origin]).toEqual([first.origin, 'null'])
  })

  it('with credentials omit sends no cookie of the session and keeps none, and still reads the answer', async () => {
    const other = await server()
    const { electron } = page([other])
    await electron.session.defaultSession.cookies.set({ url: other.origin, name: 'a', value: '1' })
    await expect((await electron.net.fetch(`${other.origin}/omit`, { credentials: 'omit' })).text()).resolves.toBe('answer of /omit')
    expect(other.seen.map(({ headers }) => headers.cookie)).toEqual([undefined])
    await expect(electron.session.defaultSession.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'a' }])
  })

  it('to a host the site was not granted is refused in the shim\'s shape before anything is sent, and onErrorOccurred hears why', async () => {
    const other = await server()
    const { electron, asked, dials } = page([])
    const errors: string[] = []
    electron.session.defaultSession.webRequest.onErrorOccurred(({ error }: { error: string }) => { errors.push(error) })
    const error = await electron.net.fetch(`${other.origin}/x`).catch((thrown: unknown) => thrown) as TypeError & { cause?: Record<string, unknown> }
    expect([error instanceof TypeError, error.message]).toEqual([true, 'fetch failed'])
    expect(error.cause).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'connect', port: other.port })
    expect([asked, other.seen, dials, errors]).toEqual([[], [], [`127.0.0.1:${String(other.port)}`], ['net::ERR_ACCESS_DENIED']])
  })

  it('takes this way before any window, and after a first window that keeps web security', async () => {
    const other = await server()
    const { electron } = page([other])
    await expect((await electron.net.fetch(`${other.origin}/before`)).text()).resolves.toBe('answer of /before')
    void new electron.BrowserWindow({ webPreferences: { webSecurity: true } })
    await expect((await electron.net.fetch(`${other.origin}/after`)).text()).resolves.toBe('answer of /after')
  })

  it('in a page with no Node layer is the page\'s own, and says so once', async () => {
    const other = await server()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron, realm, asked } = page([other])
    Object.assign(realm, { __orivonElectron: undefined })
    await expect(electron.net.fetch(`${other.origin}/a`)).rejects.toThrow('Failed to fetch')
    await expect(electron.net.fetch(`${other.origin}/b`)).rejects.toThrow('Failed to fetch')
    expect([asked, other.seen]).toEqual([[[`${other.origin}/a`], [`${other.origin}/b`]], []])
    expect(warn.mock.calls.filter(([message]) => String(message).startsWith('net.fetch'))).toHaveLength(1)
  })
})

describe('net.fetch to the site\'s own origin', () => {
  it('is the browser\'s own fetch, a cookie of the session for it and a Cookie header the app wrote notwithstanding, and passes no hook', async () => {
    const { electron, asked, dials } = page([])
    const { defaultSession } = electron.session
    await defaultSession.cookies.set({ url: SITE, name: 'a', value: '1' })
    const called: string[] = []
    defaultSession.webRequest.onBeforeRequest(() => { called.push('onBeforeRequest') })
    await expect((await electron.net.fetch(`${SITE}/data.json`)).text()).resolves.toBe('from the site')
    await electron.net.fetch(`${SITE}/mine`, { headers: { Cookie: 'mine=2' } })
    expect([asked, dials, called]).toEqual([[[`${SITE}/data.json`], [`${SITE}/mine`, { headers: { Cookie: 'mine=2' } }]], [], []])
  })
})

describe('session.fetch', () => {
  it('is main\'s network in that session: a partition\'s sends its own cookies and passes its own hooks, never the default session\'s', async () => {
    const other = await server()
    const { electron } = page([other])
    const potoken = electron.session.fromPartition('potoken')
    await electron.session.defaultSession.cookies.set({ url: other.origin, name: 'main', value: '1' })
    const heard: string[] = []
    electron.session.defaultSession.webRequest.onSendHeaders(() => { heard.push('default') })
    potoken.webRequest.onSendHeaders(({ url }: { url: string }) => { heard.push(`potoken ${url.slice(other.origin.length)}`) })
    await (await potoken.fetch(`${other.origin}/po`)).text()
    await (await potoken.fetch(`${other.origin}/again`)).text()
    expect([other.seen.map(({ headers }) => headers.cookie), heard]).toEqual([[undefined, 'seen-po=1'], ['potoken /po', 'potoken /again']])
    await expect(electron.session.defaultSession.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'main' }])
  })

  it('of the default session is net.fetch\'s', async () => {
    const other = await server()
    const { electron } = page([other])
    await expect((await electron.session.defaultSession.fetch(`${other.origin}/default`)).text()).resolves.toBe('answer of /default')
  })
})

describe('a redirect to another origin', () => {
  /** A server that sends `/to` on to `target`, and `/on` within itself. */
  async function redirecting (target: () => string): Promise<Served> {
    const made = await serve((request, response) => {
      if (request.url === '/to') { response.writeHead(302, { location: target() }); response.end(); return }
      if (request.url === '/on') { response.writeHead(302, { location: '/landed' }); response.end(); return }
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('landed')
    })
    servers.push(made)
    return made
  }

  it('does not carry the Cookie and Authorization the app wrote, only the session\'s own cookies; one within the origin does', async () => {
    const second = await server()
    const first = await redirecting(() => `${second.origin}/there`)
    const { electron } = page([first, second])
    const headers = { cookie: 'mine=1', authorization: 'Bearer secret', 'x-kept': 'yes' }
    await electron.net.fetch(`${first.origin}/on`, { headers })
    expect(first.seen.map((entry) => [entry.url, entry.headers.cookie, entry.headers.authorization])).toEqual([['/on', 'mine=1', 'Bearer secret'], ['/landed', 'mine=1', 'Bearer secret']])
    await electron.session.defaultSession.cookies.set({ url: second.origin, name: 'session', value: 'own' })
    await electron.net.fetch(`${first.origin}/to`, { headers })
    expect(second.seen.map((entry) => [entry.url, entry.headers.cookie, entry.headers.authorization, entry.headers['x-kept']])).toEqual([['/there', 'session=own', undefined, 'yes']])
  })

  it('nor does one a webRequest listener makes with redirectURL', async () => {
    const second = await server()
    const first = await server()
    const { electron } = page([first, second])
    electron.session.defaultSession.webRequest.onBeforeRequest({ urls: [`${first.origin}/*`] }, (_details: unknown, callback: (answer: unknown) => void) => { callback({ redirectURL: `${second.origin}/instead` }) })
    await electron.net.fetch(`${first.origin}/x`, { headers: { cookie: 'mine=1', authorization: 'Bearer secret' } })
    expect([first.seen, second.seen.map((entry) => [entry.url, entry.headers.cookie, entry.headers.authorization])]).toEqual([[], [['/instead', undefined, undefined]]])
  })
})
