// The hooks an app sets on `session.webRequest`, called for each request the shim's own client sends: the page of a
// window opened with `webSecurity: false` (its `fetch` and `XMLHttpRequest` to another origin) and `net.fetch` to
// another origin. Every request leaves the shim's `http` for a server on this computer; the page's own
// `fetch` is a stand-in that refuses another origin as the browser's CORS check would.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import { addExtraHook, createWebRequest, webRequestHooks, type ElectronWebRequest, type HookEvent } from '../web-request.js'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const SITE = 'http://site.test'

const servers: Served[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

async function server (answer: Parameters<typeof serve>[0]): Promise<Served> {
  const made = await serve(answer)
  servers.push(made)
  return made
}

interface Page {
  readonly electron: ElectronModule
  readonly realm: RealmGlobal & { fetch: (input: unknown, init?: unknown) => Promise<Response> }
  readonly asked: unknown[][]
  readonly reported: unknown[]
}

/** A built app's page at `SITE`, whose runtime carries the shim's `http` with `granted` allowed; its first window turns web security off. */
function page (granted: readonly Served[], webSecurity = false): Page {
  const asked: unknown[][] = []
  const own = async (...args: unknown[]): Promise<Response> => {
    asked.push(args)
    const [input] = args
    const address = new URL(input instanceof Request ? input.url : String(input), `${SITE}/`)
    if (address.origin !== SITE) throw new TypeError('Failed to fetch')
    return new Response('from the site')
  }
  const { electron, global, reported } = realPage({ fetch: own, location: new URL(`${SITE}/index.html`) as unknown as Location })
  const { layer } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https, buffer: { Buffer } }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  void new electron.BrowserWindow({ webPreferences: { webSecurity } })
  return { electron, realm: global as Page['realm'], asked, reported }
}

/** Answers each path as `routes` says, else 200 with a body that names the path. */
const routes = (table: Record<string, Record<string, string | string[]>> = {}) => (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): void => {
  const path = request.url ?? ''
  const headers = table[path] ?? { 'content-type': 'text/plain' }
  response.writeHead(Number(headers[':status'] ?? 200), Object.fromEntries(Object.entries(headers).filter(([name]) => name !== ':status')))
  response.end(`answer of ${path}`)
}

describe('session.webRequest, for the requests the shim sends', () => {
  it('a hook that takes Set-Cookie out of the answers it matches leaves the store without those cookies, and keeps the others', async () => {
    const youtube = await server(routes({
      '/watch?v=1': { 'set-cookie': ['VISITOR=track; Path=/', 'YSC=track; Path=/'], 'content-security-policy': 'none' },
      '/results': { 'set-cookie': 'PREF=kept; Path=/' }
    }))
    const { electron, realm } = page([youtube])
    const { defaultSession } = electron.session
    const seen: Array<Record<string, string[]> | undefined> = []
    defaultSession.webRequest.onHeadersReceived({ urls: [`${youtube.origin}/watch?*`] }, ({ responseHeaders }: { responseHeaders?: Record<string, string[]> }, callback: (response: unknown) => void) => {
      seen.push(responseHeaders === undefined ? undefined : { ...responseHeaders })
      if (responseHeaders !== undefined) {
        delete responseHeaders['set-cookie']
        delete responseHeaders['content-security-policy']
      }
      callback({ responseHeaders })
    })

    const watched = await realm.fetch(`${youtube.origin}/watch?v=1`)
    await expect(watched.text()).resolves.toBe('answer of /watch?v=1')
    expect(watched.headers.get('content-security-policy')).toBeNull()
    await realm.fetch(`${youtube.origin}/results`)
    await expect(defaultSession.cookies.get({ url: youtube.origin })).resolves.toMatchObject([{ name: 'PREF', value: 'kept' }])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ 'set-cookie': ['VISITOR=track; Path=/', 'YSC=track; Path=/'], 'content-security-policy': ['none'] })
  })

  it('a hook that cancels stops the request before it leaves: the page sees the browser\'s failure, and onErrorOccurred hears why', async () => {
    const other = await server(routes())
    const { electron, realm } = page([other])
    const { webRequest } = electron.session.defaultSession
    const errors: unknown[] = []
    webRequest.onBeforeRequest({ urls: [`${other.origin}/blocked*`] }, (_details: unknown, callback: (response: unknown) => void) => { callback({ cancel: true }) })
    webRequest.onErrorOccurred((details: { url: string, error: string }) => { errors.push([details.url, details.error]) })

    const error = await realm.fetch(`${other.origin}/blocked`).catch((thrown: unknown) => thrown) as TypeError & { cause?: Error }
    expect([error instanceof TypeError, error.message, error.cause?.message]).toEqual([true, 'Failed to fetch', 'net::ERR_BLOCKED_BY_CLIENT'])
    await expect((await realm.fetch(`${other.origin}/open`)).text()).resolves.toBe('answer of /open')
    expect([other.seen.map((entry) => entry.url), errors]).toEqual([['/open'], [[`${other.origin}/blocked`, 'net::ERR_BLOCKED_BY_CLIENT']]])
  })

  it('a hook that rewrites the request\'s headers is what the server receives: it reads the session\'s Cookie, adds what a page may not, takes one out', async () => {
    const youtube = await server(routes())
    const { electron, realm } = page([youtube])
    const { defaultSession } = electron.session
    await defaultSession.cookies.set({ url: youtube.origin, name: 'CONSENT', value: 'YES+' })
    let given: Record<string, string> = {}
    defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*'], types: ['xhr'] }, ({ requestHeaders }: { requestHeaders: Record<string, string> }, callback: (response: unknown) => void) => {
      given = { ...requestHeaders }
      requestHeaders.Referer = 'https://www.youtube.com/'
      requestHeaders.Origin = 'https://www.youtube.com'
      requestHeaders.Cookie = `${requestHeaders.Cookie};PREF=tz=Europe.Rome`
      delete requestHeaders['X-Drop']
      callback({ requestHeaders })
    })

    await realm.fetch(`${youtube.origin}/youtubei/v1/player`, { method: 'POST', body: '{}', headers: { 'X-Drop': '1', 'X-Goog-Visitor-Id': 'v' } })
    expect(given).toMatchObject({ Cookie: 'CONSENT=YES+', 'X-Drop': '1', 'X-Goog-Visitor-Id': 'v', Accept: '*/*' })
    expect(Object.keys(given)).not.toContain('Content-Length')
    expect(youtube.seen[0]?.headers).toMatchObject({ referer: 'https://www.youtube.com/', origin: 'https://www.youtube.com', cookie: 'CONSENT=YES+;PREF=tz=Europe.Rome', 'x-goog-visitor-id': 'v', 'content-length': '2' })
    expect(youtube.seen[0]?.headers).not.toHaveProperty('x-drop')
  })

  it('a filter that does not match leaves the request alone, and its listener is never called', async () => {
    const other = await server(routes({ '/kept': { 'set-cookie': 'k=1' } }))
    const { electron, realm } = page([other])
    const { defaultSession } = electron.session
    const called: string[] = []
    const never = (name: string) => (_details: unknown, callback?: (response: unknown) => void) => { called.push(name); callback?.({ cancel: true }) }
    defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, never('onBeforeRequest'))
    defaultSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'], types: ['image'] }, never('onBeforeSendHeaders'))
    defaultSession.webRequest.onHeadersReceived({ urls: ['<all_urls>'], excludeUrls: [`${other.origin}/*`] }, never('onHeadersReceived'))

    await expect((await realm.fetch(`${other.origin}/kept`)).text()).resolves.toBe('answer of /kept')
    await expect(defaultSession.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'k' }])
    expect(called).toEqual([])
  })

  it('calls the hooks in Electron\'s order, a redirect included, with one id and Electron\'s details', async () => {
    const other = await server(routes({ '/start': { ':status': '302', location: '/landed' } }))
    const { electron, realm } = page([other])
    const { webRequest } = electron.session.defaultSession
    const heard: Array<[string, Record<string, unknown>]> = []
    for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
      webRequest[name]((details: Record<string, unknown>, callback: (response: unknown) => void) => { heard.push([name, details]); callback({}) })
    }
    for (const name of ['onSendHeaders', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) {
      webRequest[name]((details: Record<string, unknown>) => { heard.push([name, details]) })
    }

    const response = await realm.fetch(`${other.origin}/start`)
    await expect(response.text()).resolves.toBe('answer of /landed')
    expect([response.url, response.redirected]).toEqual([`${other.origin}/landed`, true])
    expect(heard.map(([name, details]) => `${name} ${String(details.url).slice(other.origin.length)}`)).toEqual([
      'onBeforeRequest /start', 'onBeforeSendHeaders /start', 'onSendHeaders /start', 'onHeadersReceived /start', 'onBeforeRedirect /start',
      'onBeforeRequest /landed', 'onBeforeSendHeaders /landed', 'onSendHeaders /landed', 'onHeadersReceived /landed', 'onResponseStarted /landed',
      'onCompleted /landed'
    ])
    const tab = electron.BrowserWindow.getAllWindows()[0].webContents
    expect(new Set(heard.map(([, details]) => details.id)).size).toBe(1)
    expect(heard[0]?.[1]).toMatchObject({ method: 'GET', resourceType: 'xhr', referrer: '', webContentsId: tab.id, initiatorOrigin: SITE, timestamp: expect.any(Number) })
    expect(heard[0]?.[1].webContents).toBe(tab)
    expect(heard[4]?.[1]).toMatchObject({ redirectURL: `${other.origin}/landed`, statusCode: 302, statusLine: 'HTTP/1.1 302 Found', fromCache: false, responseHeaders: { location: ['/landed'] } })
    expect(heard[10]?.[1]).toMatchObject({ statusCode: 200, statusLine: 'HTTP/1.1 200 OK', fromCache: false, error: 'net::OK', responseHeaders: { 'content-type': ['text/plain'] } })
  })

  it('redirectURL of onBeforeRequest sends the request there instead, with its method and body', async () => {
    const other = await server(routes())
    const { electron, realm } = page([other])
    const redirects: unknown[] = []
    const { webRequest } = electron.session.defaultSession
    webRequest.onBeforeRequest({ urls: [`${other.origin}/old`] }, ({ uploadData }: { uploadData?: Array<{ bytes: Buffer }> }, callback: (response: unknown) => void) => {
      redirects.push(uploadData?.map(({ bytes }) => [Buffer.isBuffer(bytes), bytes.toString()]))
      callback({ redirectURL: `${other.origin}/new` })
    })
    webRequest.onBeforeRedirect((details: Record<string, unknown>) => { redirects.push([details.statusCode, details.statusLine, details.redirectURL]) })

    const response = await realm.fetch(`${other.origin}/old`, { method: 'PUT', body: 'payload' })
    await expect(response.text()).resolves.toBe('answer of /new')
    expect([response.url, response.redirected]).toEqual([`${other.origin}/new`, true])
    expect(other.seen.map((entry) => [entry.method, entry.url, entry.body])).toEqual([['PUT', '/new', 'payload']])
    expect(redirects).toEqual([[[true, 'payload']], [307, 'HTTP/1.1 307 Internal Redirect', `${other.origin}/new`]])
  })

  it('onHeadersReceived changes the status with statusLine beside responseHeaders, and never with statusLine alone', async () => {
    const other = await server(routes())
    const { electron, realm } = page([other])
    electron.session.defaultSession.webRequest.onHeadersReceived(({ url, responseHeaders }: { url: string, responseHeaders: Record<string, string[]> }, callback: (response: unknown) => void) => {
      if (url.endsWith('/alone')) callback({ statusLine: 'HTTP/1.1 404 Not Found' })
      else callback({ statusLine: 'HTTP/1.1 404 Not Found', responseHeaders: { ...responseHeaders, 'x-added': 'yes' } })
    })
    const alone = await realm.fetch(`${other.origin}/alone`)
    const both = await realm.fetch(`${other.origin}/both`)
    expect([alone.status, both.status, both.statusText, both.ok, both.headers.get('x-added')]).toEqual([200, 404, 'Not Found', false, 'yes'])
  })

  it('net.fetch is a request of the browser process: type other, no webContents, held to the filter\'s types', async () => {
    const other = await server(routes())
    const { electron } = page([other], true)
    const { defaultSession } = electron.session
    await defaultSession.cookies.set({ url: other.origin, name: 'a', value: '1' })
    const heard: Array<Record<string, unknown>> = []
    defaultSession.webRequest.onSendHeaders({ urls: ['<all_urls>'], types: ['xhr'] }, () => { heard.push({ types: 'xhr' }) })
    defaultSession.webRequest.onCompleted((details: Record<string, unknown>) => { heard.push(details) })
    defaultSession.webRequest.onBeforeSendHeaders((_details: unknown, callback: (response: unknown) => void) => { callback({ cancel: true }) })

    await expect(electron.net.fetch(`${other.origin}/main`)).rejects.toMatchObject({ name: 'TypeError', message: 'fetch failed', cause: { message: 'net::ERR_BLOCKED_BY_CLIENT' } })
    defaultSession.webRequest.onBeforeSendHeaders(null)
    await expect((await electron.net.fetch(`${other.origin}/main`)).text()).resolves.toBe('answer of /main')
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ resourceType: 'other', url: `${other.origin}/main` })
    expect(['webContents', 'webContentsId', 'initiatorOrigin'].filter((name) => name in heard[0]!)).toEqual([])
  })

  it('a listener that throws is reported where an uncaught error goes, and the request goes on', async () => {
    const other = await server(routes())
    const { electron, realm, reported } = page([other])
    const thrown = new Error('a listener of the app threw')
    electron.session.defaultSession.webRequest.onResponseStarted(() => { throw thrown })
    await expect((await realm.fetch(`${other.origin}/x`)).text()).resolves.toBe('answer of /x')
    expect(reported).toEqual([thrown])
  })

  it('takes a listener alone, a filter and a listener, or null to stop; anything else is a TypeError', () => {
    const { electron } = realPage()
    const { webRequest } = electron.session.defaultSession
    expect([webRequest.onCompleted(() => {}), webRequest.onCompleted({ urls: ['<all_urls>'] }, () => {}), webRequest.onCompleted(null)]).toEqual([undefined, undefined, undefined])
    expect(() => webRequest.onCompleted()).toThrow(new TypeError('Must pass null or a Function'))
    expect(() => webRequest.onCompleted({ urls: ['<all_urls>'] }, 'listener')).toThrow(new TypeError('Must pass null or a Function'))
    expect(() => webRequest.onCompleted({ urls: ['example.com'] }, () => {})).toThrow(new TypeError('Invalid url pattern example.com: Missing scheme separator.'))
  })
})

describe('session.webRequest, for the requests the browser sends', () => {
  /** A listener on each of the eight events that cancels where it can, and notes that it was called. */
  function listenEverywhere (electron: ElectronModule): string[] {
    const called: string[] = []
    const { webRequest } = electron.session.defaultSession
    for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) {
      webRequest[name]((_details: unknown, callback?: (response: unknown) => void) => { called.push(name); callback?.({ cancel: true }) })
    }
    return called
  }

  it('the page of a window that keeps web security has its fetch to another origin shown to the hooks, and its own left alone', async () => {
    const other = await server(routes())
    const { electron, realm, asked } = page([other], true)
    const called = listenEverywhere(electron)
    await expect(realm.fetch(`${other.origin}/x`)).rejects.toThrow('Failed to fetch')
    await expect((await realm.fetch('/own')).text()).resolves.toBe('from the site')
    expect([asked, called, other.seen]).toEqual([[['/own']], ['onBeforeRequest', 'onErrorOccurred'], []])
  })

  it('judges CORS after onHeadersReceived, so a listener that adds Access-Control-Allow-Origin lets the page read', async () => {
    const other = await server(routes())
    const { electron, realm } = page([other], true)
    const { webRequest } = electron.session.defaultSession
    webRequest.onBeforeSendHeaders((details: { requestHeaders: Record<string, string> }, callback: (response: unknown) => void) => { callback({ requestHeaders: details.requestHeaders }) })
    await expect(realm.fetch(`${other.origin}/x`)).rejects.toThrow('Failed to fetch')
    webRequest.onHeadersReceived((details: { responseHeaders: Record<string, string[]> }, callback: (response: unknown) => void) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'access-control-allow-origin': ['*'] } })
    })
    await expect((await realm.fetch(`${other.origin}/x`)).text()).resolves.toBe('answer of /x')
  })

  it('takes only the requests a filter hears: any other stays the browser\'s', async () => {
    const other = await server(routes())
    const { electron, realm, asked } = page([other], true)
    electron.session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://elsewhere.test/*'] }, (_details: unknown, callback: (response: unknown) => void) => { callback({}) })
    await expect(realm.fetch(`${other.origin}/x`)).rejects.toThrow('Failed to fetch')
    expect([asked, other.seen]).toEqual([[[`${other.origin}/x`]], []])
  })

  it('net.fetch to the site\'s own origin, and a page without web security asking its own origin, are the browser\'s too', async () => {
    const other = await server(routes())
    const { electron, realm, asked } = page([other])
    const called = listenEverywhere(electron)
    await expect((await electron.net.fetch(`${SITE}/main`)).text()).resolves.toBe('from the site')
    await expect((await realm.fetch(`${SITE}/page`)).text()).resolves.toBe('from the site')
    expect([asked, called]).toEqual([[[`${SITE}/main`], [`${SITE}/page`]], []])
  })
})

/** The hooks alone, with no page: one request through them. */
function hooked (): { webRequest: ElectronWebRequest, add: (event: HookEvent, hear: (details: Record<string, any>) => Record<string, unknown> | undefined) => void, trip: () => NonNullable<ReturnType<NonNullable<ReturnType<typeof webRequestHooks>>['trip']>> } {
  const webRequest = createWebRequest({ report: () => {}, warn: () => {} })
  return {
    webRequest,
    add: (event, hear) => { addExtraHook(webRequest, event, { matches: () => true, hear }) },
    trip: () => webRequestHooks(webRequest)!.trip({ resourceType: 'xhr' }, new AbortController().signal)!
  }
}

const OUT = { url: new URL('http://other.test/x'), method: 'GET', body: undefined }
const SENT = new Map([['user-agent', 'a'], ['referer', 'r'], ['accept', '*/*']])
const HEAD = { status: 200, statusText: 'OK', httpVersion: '1.1', raw: ['content-type', 'text/plain', 'x-track', '1'] }

describe('session.webRequest, several listeners of one request', () => {
  it('joins what each changes in the request headers: added, changed and removed names', async () => {
    const { webRequest, add, trip } = hooked()
    add('onBeforeSendHeaders', ({ requestHeaders }) => { delete requestHeaders.Referer; return { requestHeaders } })
    add('onBeforeSendHeaders', ({ requestHeaders }) => ({ requestHeaders: { ...requestHeaders, 'X-One': '1', 'User-Agent': 'first' } }))
    webRequest.onBeforeSendHeaders(({ requestHeaders }: { requestHeaders: Record<string, string> }, callback: (r: unknown) => void) => {
      callback({ requestHeaders: { ...requestHeaders, 'X-App': 'app' } })
    })
    await expect(trip().beforeSendHeaders(OUT, SENT)).resolves.toEqual(new Map([['user-agent', 'first'], ['accept', '*/*'], ['x-one', '1'], ['x-app', 'app']]))
  })

  it('the app wins a header both change, and among extensions the first', async () => {
    const { webRequest, add, trip } = hooked()
    add('onBeforeSendHeaders', ({ requestHeaders }) => ({ requestHeaders: { ...requestHeaders, 'User-Agent': 'one', Accept: 'one' } }))
    add('onBeforeSendHeaders', ({ requestHeaders }) => ({ requestHeaders: { ...requestHeaders, 'User-Agent': 'two', Accept: 'two' } }))
    webRequest.onBeforeSendHeaders(({ requestHeaders }: { requestHeaders: Record<string, string> }, callback: (r: unknown) => void) => {
      callback({ requestHeaders: { ...requestHeaders, Accept: 'app' } })
    })
    const sent = await trip().beforeSendHeaders(OUT, SENT)
    expect(sent).not.toBe('cancel')
    expect([...(sent as Map<string, string>)]).toEqual([['user-agent', 'one'], ['referer', 'r'], ['accept', 'app']])
  })

  it('keeps an earlier listener\'s answer headers when a later one answers only a redirect', async () => {
    const { add, trip } = hooked()
    add('onHeadersReceived', ({ responseHeaders }) => { delete responseHeaders['x-track']; return { responseHeaders: { ...responseHeaders, 'x-one': ['1'] } } })
    add('onHeadersReceived', () => ({ redirectURL: 'http://other.test/y' }))
    await expect(trip().headersReceived(OUT, HEAD)).resolves.toMatchObject({ raw: ['content-type', 'text/plain', 'x-one', '1'] })
  })
})

describe('a header whose name every object also has', () => {
  it('is an ordinary header to the listeners, and the request goes on', async () => {
    const { webRequest, trip } = hooked()
    let seen: Record<string, string[]> | undefined
    webRequest.onHeadersReceived(({ responseHeaders }: { responseHeaders: Record<string, string[]> }, callback: (r: unknown) => void) => {
      seen = responseHeaders
      callback({ responseHeaders })
    })
    const raw = ['Constructor', 'a', '__proto__', 'b', 'toString', 'c']
    await expect(trip().headersReceived(OUT, { ...HEAD, raw })).resolves.toMatchObject({ raw: ['constructor', 'a', '__proto__', 'b', 'tostring', 'c'] })
    expect(Object.entries(seen!)).toEqual([['constructor', ['a']], ['__proto__', ['b']], ['tostring', ['c']]])
  })
})
