// A window an app opens with `webPreferences.webSecurity: false`: its page reads the answers of other origins, as in
// Electron, through the shim's own client over the site's network permission, with the cookies of the session and
// never the person's. Every request leaves the shim's `http` for a server on this computer; the page's own `fetch` is
// a stand-in that refuses another origin as the browser's CORS check would, so a request that reaches it is told
// apart from one the shim sent.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWindowModel } from '../browser-window.js'
import { applyIdentity } from '../identity.js'
import type { ElectronModule } from '../runtime.js'
import type { BootConfig, RealmGlobal } from '../seams.js'
import { fakeWindow, type FakeWindow } from './support/fake-window.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'
import { fakeAppCore, fakeEnv, fakeIpcBus, fakePageHost, manualTasks } from './support/seam-fakes.js'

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

/** The answer of a `Response` the page reads: what a test compares. */
async function read (response: Response): Promise<[number, string, string]> {
  return [response.status, response.headers.get('x-from') ?? '', await response.text()]
}

interface Page {
  readonly electron: ElectronModule
  readonly realm: RealmGlobal & { fetch: (input: unknown, init?: unknown) => Promise<Response> }
  /** The browser's own `fetch` of the page, as it was before any window: what reached it, as given. */
  readonly own: (input: unknown, init?: unknown) => Promise<Response>
  readonly asked: unknown[][]
  readonly dials: string[]
}

/** A built app's page at `SITE`, whose runtime carries the shim's `http` with `hosts` granted, and nothing else. */
function page (hosts: readonly string[], given: Partial<RealmGlobal> = {}): Page {
  const asked: unknown[][] = []
  const own = async (...args: unknown[]): Promise<Response> => {
    asked.push(args)
    const [input] = args
    const address = new URL(input instanceof Request ? input.url : String(input), `${SITE}/`)
    // The browser's CORS check: another origin that sends no Access-Control-Allow-Origin is a network error.
    if (address.origin !== SITE) throw new TypeError('Failed to fetch')
    return new Response('from the site', { headers: { 'x-from': 'site' } })
  }
  const { electron, global } = realPage({ fetch: own, location: new URL(`${SITE}/index.html`) as unknown as Location, ...given })
  const { layer, dials } = grantedHttp(hosts)
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https }
  // The runtime script writes its slot after the parts are composed, as it does here.
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { electron, realm: global as Page['realm'], own, asked, dials }
}

const answerFrom = (name: string) => (_request: unknown, response: import('node:http').ServerResponse): void => {
  response.writeHead(200, { 'content-type': 'text/plain', 'x-from': name, 'set-cookie': 'visit=1; Path=/' })
  response.end(`hello from ${name}`)
}

describe('the page of a window opened with webSecurity: false', () => {
  it('reads the answer of another origin, which sends no CORS header, with the cookie main set, and keeps what the answer sets', async () => {
    const other = await server(answerFrom('other'))
    const { electron, realm, own, asked } = page([`127.0.0.1:${String(other.port)}`])
    const { cookies } = electron.session.defaultSession
    await cookies.set({ url: other.origin, name: 'CONSENT', value: 'YES+' })
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    expect(realm.fetch).not.toBe(own)

    await expect(read(await realm.fetch(`${other.origin}/first`))).resolves.toEqual([200, 'other', 'hello from other'])
    await expect(read(await realm.fetch(`${other.origin}/second`))).resolves.toEqual([200, 'other', 'hello from other'])
    expect(other.seen.map((entry) => [entry.url, entry.headers.cookie])).toEqual([['/first', 'CONSENT=YES+'], ['/second', 'CONSENT=YES+; visit=1']])
    await expect(cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'CONSENT' }, { name: 'visit', value: '1' }])
    expect(asked).toEqual([])
  })

  it('a window that keeps web security leaves the page\'s fetch as it was: another origin is the browser\'s, which sends no cookie of the session', async () => {
    const other = await server(answerFrom('other'))
    const { electron, realm, own, asked } = page([`127.0.0.1:${String(other.port)}`])
    await electron.session.defaultSession.cookies.set({ url: other.origin, name: 'CONSENT', value: 'YES+' })
    void new electron.BrowserWindow({ webPreferences: { webSecurity: true, preload: 'preload.js' } })
    expect(realm.fetch).toBe(own)

    const init = { headers: { 'x-mine': '1' } }
    await expect(realm.fetch(`${other.origin}/first`, init)).rejects.toThrow('Failed to fetch')
    expect(asked).toEqual([[`${other.origin}/first`, init]])
    expect(other.seen).toEqual([])
  })

  it('a host the site was not granted is refused as the shim refuses any connection it may not make, and nothing reaches it', async () => {
    const granted = await server(answerFrom('granted'))
    const elsewhere = await server(answerFrom('elsewhere'))
    const { electron, realm, dials, asked } = page([`127.0.0.1:${String(granted.port)}`])
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })

    const error = await realm.fetch(`${elsewhere.origin}/`).catch((thrown: unknown) => thrown) as TypeError & { cause?: Record<string, unknown> }
    expect(error).toBeInstanceOf(TypeError)
    expect(error.message).toBe('Failed to fetch')
    expect(error.cause).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'connect', address: '127.0.0.1', port: elsewhere.port })
    expect(String(error.cause?.message)).toContain(`127.0.0.1:${String(elsewhere.port)}`)
    expect([elsewhere.seen, asked, dials]).toEqual([[], [], [`127.0.0.1:${String(elsewhere.port)}`]])
  })

  it('a request to the page\'s own origin, or at an address that is not http or https, is the browser\'s fetch, called with what the page gave', async () => {
    const { electron, realm, asked, dials } = page([])
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    const init = { method: 'POST', body: 'x' }
    await expect(read(await realm.fetch('/api/items', init))).resolves.toEqual([200, 'site', 'from the site'])
    await realm.fetch(`${SITE}/index.html`)
    await realm.fetch('data:text/plain,hi').catch(() => undefined)
    expect(asked).toEqual([['/api/items', init], [`${SITE}/index.html`], ['data:text/plain,hi']])
    expect(dials).toEqual([])
  })
})

/** Gives a fake page what a hidden frame is made with: it answers an element whose `load` nobody fires. */
function frameable (realm: FakeWindow): void {
  const document = realm.document as unknown as { createElement: (tag: string) => unknown, documentElement: { appendChild?: (frame: unknown) => void } }
  const createElement = document.createElement
  document.createElement = (tag) => tag !== 'iframe'
    ? createElement(tag)
    : { attributes: {}, style: { cssText: '' }, setAttribute: () => {}, addEventListener: () => {} }
  document.documentElement.appendChild = () => {}
}

const TWO_PAGES: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'worker.html', hidden: true, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app'
}

describe('the window model reads webPreferences.webSecurity', () => {
  it('opens the tab\'s realm as a first window that turns it off is constructed, and a later one\'s frame as it joins; never a window that keeps it', () => {
    const opened: unknown[] = []
    const make = (): { realm: FakeWindow, windows: ReturnType<typeof createWindowModel>, tasks: ReturnType<typeof manualTasks> } => {
      const tasks = manualTasks()
      const realm = fakeWindow()
      frameable(realm)
      const env = fakeEnv(tasks, [], { global: realm, config: TWO_PAGES })
      const windows = createWindowModel({ ...env, ipc: fakeIpcBus(env), app: fakeAppCore(env) }, { openToOtherOrigins: (given: unknown) => { opened.push(given) } } as never)
      return { realm, windows, tasks }
    }

    const kept = make()
    void new kept.windows.BrowserWindow({ webPreferences: { webSecurity: true } })
    const keptLater = new kept.windows.BrowserWindow({ show: false })
    void keptLater.loadURL('app://bundle/worker.html')
    kept.windows.adopt({ global: fakeWindow('https://app.example/worker.html'), page: fakePageHost(kept.tasks) })
    expect(opened).toEqual([])

    const off = make()
    void new off.windows.BrowserWindow({ webPreferences: { webSecurity: false } })
    expect(opened).toEqual([off.realm])
    const later = new off.windows.BrowserWindow({ show: false, webPreferences: { webSecurity: false } })
    void later.loadURL('app://bundle/worker.html')
    expect(opened).toHaveLength(1)
    const frame = fakeWindow('https://app.example/worker.html')
    off.windows.adopt({ global: frame, page: fakePageHost(off.tasks) })
    expect(opened).toEqual([off.realm, frame])
  })
})

describe('what the page reads, beside what the browser\'s fetch answers', () => {
  /** A page at `SITE` whose window turned web security off, granted the server `other`. */
  async function opened (other: Served, given: Partial<RealmGlobal> = {}): Promise<Page> {
    const made = page([`127.0.0.1:${String(other.port)}`], given)
    void new made.electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    return made
  }

  it('is a Response of the page\'s realm, of type basic, at the address it came from, streamed, and shows no Set-Cookie', async () => {
    class PageResponse extends Response {}
    const other = await server((request, response) => {
      if (request.url === '/start') { response.writeHead(302, { location: '/landed' }); response.end(); return }
      response.writeHead(200, { 'x-from': 'other', 'set-cookie': 'k=v' })
      response.write('one,')
      setTimeout(() => { response.end('two') }, 20)
    })
    const { realm } = await opened(other, { Response: PageResponse })
    const response = await realm.fetch(`${other.origin}/start`)
    expect(response).toBeInstanceOf(PageResponse)
    expect([response.type, response.url, response.redirected, response.ok, response.headers.get('set-cookie')]).toEqual(['basic', `${other.origin}/landed`, true, true, null])
    const copy = response.clone()
    expect([copy.type, copy.url]).toEqual(['basic', `${other.origin}/landed`])
    const chunks: string[] = []
    const reader = response.body!.getReader()
    for (let part = await reader.read(); !part.done; part = await reader.read()) chunks.push(new TextDecoder().decode(part.value))
    expect(chunks).toEqual(['one,', 'two'])
    await expect(copy.text()).resolves.toBe('one,two')
  })

  it('redirect manual answers an opaque redirect, and error rejects, as the browser\'s fetch', async () => {
    const other = await server((_request, response) => { response.writeHead(302, { location: '/elsewhere', 'x-from': 'other' }); response.end() })
    const { realm } = await opened(other)
    const manual = await realm.fetch(`${other.origin}/`, { redirect: 'manual' })
    expect([manual.type, manual.status, manual.ok, manual.statusText, manual.body, manual.headers.get('location'), manual.url])
      .toEqual(['opaqueredirect', 0, false, '', null, null, `${other.origin}/`])
    await expect(realm.fetch(`${other.origin}/`, { redirect: 'error' })).rejects.toThrow(TypeError)
    expect(other.seen).toHaveLength(2)
  })

  it('credentials omit sends no cookie of the session and keeps none; a Cookie header the page wrote is never sent; every mode reads the answer', async () => {
    const other = await server((_request, response) => { response.writeHead(200, { 'set-cookie': 'set=1', 'x-from': 'other' }); response.end('read') })
    const { electron, realm } = await opened(other)
    const { cookies } = electron.session.defaultSession
    await cookies.set({ url: other.origin, name: 'main', value: '1' })
    await expect(read(await realm.fetch(`${other.origin}/omit`, { credentials: 'omit' }))).resolves.toEqual([200, 'other', 'read'])
    await expect(cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'main' }])
    await realm.fetch(`${other.origin}/written`, { headers: { Cookie: 'mine=2' } })
    await expect(read(await realm.fetch(`${other.origin}/no-cors`, { mode: 'no-cors' }))).resolves.toEqual([200, 'other', 'read'])
    await expect(read(await realm.fetch(`${other.origin}/same-origin`, { mode: 'same-origin' }))).resolves.toEqual([200, 'other', 'read'])
    expect(other.seen.map((entry) => [entry.url, entry.headers.cookie])).toEqual([
      ['/omit', undefined], ['/written', 'main=1'], ['/no-cors', 'main=1; set=1'], ['/same-origin', 'main=1; set=1']
    ])
  })

  it('an abort rejects with the signal\'s reason before the answer, and errors the body after it', async () => {
    const other = await server((request, response) => {
      if (request.url === '/silent') return
      response.writeHead(200)
      response.write('first')
    })
    const { realm } = await opened(other)
    const before = new AbortController()
    before.abort()
    await expect(realm.fetch(`${other.origin}/silent`, { signal: before.signal })).rejects.toMatchObject({ name: 'AbortError' })
    const waiting = new AbortController()
    const pending = realm.fetch(`${other.origin}/silent`, { signal: waiting.signal })
    setTimeout(() => { waiting.abort(new DOMException('stop', 'AbortError')) }, 20)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: 'stop' })
    const reading = new AbortController()
    const response = await realm.fetch(`${other.origin}/body`, { signal: reading.signal })
    const reader = response.body!.getReader()
    await expect(reader.read()).resolves.toMatchObject({ done: false })
    reading.abort(new DOMException('later', 'AbortError'))
    await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError', message: 'later' })
  })

  it('sends a body and the headers the page gave, a Request the page made too, with the session\'s user agent', async () => {
    const other = await server((_request, response) => { response.end('') })
    const { electron, realm } = await opened(other)
    electron.session.defaultSession.setUserAgent('Mozilla/5.0 Fixed')
    await realm.fetch(`${other.origin}/post`, { method: 'POST', body: 'payload é', headers: { 'X-Mine': 'v' } })
    await realm.fetch(new Request(`${other.origin}/made`, { method: 'PUT', body: new URLSearchParams({ a: 'b c' }) }))
    expect(other.seen[0]).toMatchObject({ method: 'POST', body: 'payload é', headers: { 'content-type': 'text/plain;charset=UTF-8', 'content-length': '10', 'x-mine': 'v', 'user-agent': 'Mozilla/5.0 Fixed', accept: '*/*' } })
    expect(other.seen[1]).toMatchObject({ method: 'PUT', body: 'a=b+c', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' } })
  })

  it('a server sees the browser\'s own user agent, with no Electron token, until the app sets one with setUserAgent', async () => {
    const other = await server(answerFrom('other'))
    const navigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36' }
    const { electron, realm } = await opened(other, { navigator: navigator as unknown as Navigator })
    applyIdentity(realm, { electron: '44.0.0', chrome: '', identify: true })
    expect(navigator.userAgent).toContain('Electron/44.0.0')
    await realm.fetch(`${other.origin}/first`)
    electron.session.defaultSession.setUserAgent('Mozilla/5.0 Fixed')
    await realm.fetch(`${other.origin}/second`)
    expect(other.seen.map((entry) => entry.headers['user-agent'])).toEqual([
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36', 'Mozilla/5.0 Fixed'
    ])
  })

  it('net.fetch is main\'s, whatever the window: it reads another origin before and after, with the session\'s user agent, never asking the page', async () => {
    const other = await server(answerFrom('other'))
    const { electron, asked } = page([`127.0.0.1:${String(other.port)}`])
    electron.session.defaultSession.setUserAgent('Mozilla/5.0 Fixed')
    await expect(read(await electron.net.fetch(`${other.origin}/before`))).resolves.toEqual([200, 'other', 'hello from other'])
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    await expect(read(await electron.net.fetch(`${other.origin}/after`))).resolves.toEqual([200, 'other', 'hello from other'])
    expect([asked, other.seen.map((entry) => [entry.url, entry.headers['user-agent']])]).toEqual([[], [['/before', 'Mozilla/5.0 Fixed'], ['/after', 'Mozilla/5.0 Fixed']]])
  })

  it('a page with no Node layer keeps the browser\'s fetch for another origin, and says so once', async () => {
    const other = await server(answerFrom('other'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron, realm, asked } = page([`127.0.0.1:${String(other.port)}`])
    Object.assign(realm, { __orivonElectron: undefined })
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    await expect(realm.fetch(`${other.origin}/a`)).rejects.toThrow('Failed to fetch')
    await expect(realm.fetch(`${other.origin}/b`)).rejects.toThrow('Failed to fetch')
    expect([asked, other.seen]).toEqual([[[`${other.origin}/a`], [`${other.origin}/b`]], []])
    expect(warn.mock.calls.filter(([message]) => String(message).includes('webSecurity false'))).toHaveLength(1)
  })
})
