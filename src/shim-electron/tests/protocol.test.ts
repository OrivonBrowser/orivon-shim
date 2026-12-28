// `protocol`: the schemes an app serves, beside what Electron 44 answered when recorded (`facts/requests.cjs`).

import { describe, expect, it } from 'vitest'
import FACTS from '../../../scripts/data/electron-facts.json'
import { sourceOf } from '../answer-source.js'
import { createProtocol, schemeTable, type ProtocolDeps } from '../protocol.js'
import { realPage } from './support/real-page.js'

const recorded = FACTS.facts.requests.schemes

const deps = (given: Partial<ProtocolDeps> = {}): ProtocolDeps => ({
  page: async () => new Response('', { status: 404 }),
  fs: () => ({ readFile: async (path) => new TextEncoder().encode(`file ${path}`) }),
  http: async (url) => new Response(`http ${url}`),
  bytes: (data) => data,
  origin: () => 'http://site.test',
  isReady: () => false,
  ...given
})

/** What `run` returned or threw, as the recording writes it. */
const failed = (run: () => unknown): { returned: unknown } | { threw: string } => {
  try { return { returned: run() ?? null } } catch (error) { return { threw: (error as Error).message } }
}

const read = async (protocol: ReturnType<typeof createProtocol>, url: string): Promise<unknown> => {
  try {
    const response = await schemeTable(protocol)!.serve(new Request(url))
    return { status: response.status, type: response.headers.get('content-type'), text: await response.text() }
  } catch (error) { return { rejected: (error as Error).message } }
}

describe('protocol, as Electron answers', () => {
  it('keeps, refuses a second time and drops a scheme', () => {
    const protocol = createProtocol(deps())
    const nothing = (): void => {}
    expect(failed(() => protocol.handle('app', nothing))).toEqual(recorded.handle)
    expect(failed(() => protocol.handle('app', nothing))).toEqual(recorded.handleTwice)
    expect(failed(() => protocol.registerStringProtocol!('app', nothing))).toEqual(recorded.registerTaken)
    expect(failed(() => protocol.registerStringProtocol!('str', nothing))).toEqual(recorded.registerFresh)
    expect(failed(() => protocol.registerStringProtocol!('str', nothing))).toEqual(recorded.registerAgain)
    expect([protocol.isProtocolHandled('app'), protocol.isProtocolHandled('str'), protocol.isProtocolHandled('none')]).toEqual(recorded.handled)
    expect([protocol.isProtocolRegistered('app'), protocol.isProtocolRegistered('str')]).toEqual(recorded.registered)
    expect(failed(() => protocol.interceptStringProtocol!('https', nothing))).toEqual(recorded.intercept)
    expect([protocol.isProtocolIntercepted('https'), protocol.isProtocolHandled('https')]).toEqual(recorded.intercepted)
    expect(failed(() => protocol.uninterceptProtocol('https'))).toEqual(recorded.unintercept)
    expect(failed(() => protocol.uninterceptProtocol('https'))).toEqual(recorded.uninterceptAgain)
    expect(failed(() => protocol.unhandle('none'))).toEqual(recorded.unhandleUnknown)
    expect(failed(() => protocol.unregisterProtocol('none'))).toEqual(recorded.unregisterUnknown)
  })

  it('refuses privileges once the app is ready, as recorded', () => {
    expect(failed(() => createProtocol(deps({ isReady: () => true })).registerSchemesAsPrivileged([]))).toEqual(recorded.privilegedAfterReady)
    expect(createProtocol(deps()).registerSchemesAsPrivileged([{ scheme: 'app' }])).toBeUndefined()
  })

  it('answers a request with the handler, and the older calls with what their callback is given', async () => {
    const protocol = createProtocol(deps())
    protocol.handle('app', () => new Response('<p>one', { headers: { 'content-type': 'text/html' } }))
    protocol.registerStringProtocol!('str', (_request: unknown, callback: (response: unknown) => void) => { callback({ data: 'hello', mimeType: 'text/plain' }) })
    protocol.registerStringProtocol!('err', (_request: unknown, callback: (response: unknown) => void) => { callback({ error: -6 }) })
    protocol.registerStringProtocol!('status', (_request: unknown, callback: (response: unknown) => void) => { callback({ data: 'no', statusCode: 404 }) })
    expect(await read(protocol, 'app://x/')).toEqual(recorded.fetched.app)
    expect(await read(protocol, 'str://x/')).toEqual(recorded.fetched.str)
    expect(await read(protocol, 'err://x/')).toEqual(recorded.fetched.err)
    expect(await read(protocol, 'status://x/')).toMatchObject({ status: 404, text: 'no' })
  })

  it('reads a file for registerFileProtocol and a buffer for registerBufferProtocol, and follows a stream', async () => {
    const protocol = createProtocol(deps())
    protocol.registerFileProtocol!('f', (_request: unknown, callback: (response: unknown) => void) => { callback({ path: '/elsewhere/a.css' }) })
    protocol.registerBufferProtocol!('b', (_request: unknown, callback: (response: unknown) => void) => { callback(new TextEncoder().encode('bytes')) })
    protocol.registerStreamProtocol!('s', (_request: unknown, callback: (response: unknown) => void) => {
      callback({ data: new Blob(['piped']).stream(), headers: { 'content-type': 'text/plain' } })
    })
    expect(await read(protocol, 'f://x/')).toEqual({ status: 200, type: 'text/css', text: 'file /elsewhere/a.css' })
    expect(await read(protocol, 'b://x/')).toMatchObject({ type: 'text/html', text: 'bytes' })
    expect(await read(protocol, 's://x/')).toMatchObject({ type: 'text/plain', text: 'piped' })
  })

  it.each([
    [301, 'POST', 'GET', ''], [302, 'POST', 'GET', ''], [303, 'PUT', 'GET', ''], [302, 'PUT', 'PUT', 'one=1'], [307, 'POST', 'POST', 'one=1'], [308, 'POST', 'POST', 'one=1']
  ])('a %i sends a %s on as %s, to an address of its own and to the web', async (status, method, then, body) => {
    const heard: unknown[] = []
    const protocol = createProtocol(deps({ http: async (url, { method, body, headers }) => { heard.push([url, method, await new Response(body).text(), new Headers(headers).get('content-type')]); return new Response() } }))
    protocol.handle('app', async (request: Request) => {
      const { pathname } = new URL(request.url)
      const text = await request.text()
      if (pathname === '/end') { heard.push([request.url, request.method, text, request.headers.get('content-type')]); return new Response() }
      return new Response(null, { status, headers: { location: pathname === '/own' ? '/end' : 'http://other.test/end' } })
    })
    const type = then === 'GET' ? null : 'application/x-www-form-urlencoded'
    for (const from of ['own', 'web']) await schemeTable(protocol)!.serve(new Request(`app://host/${from}`, { method, body: 'one=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } }))
    expect(heard).toEqual([['app://host/end', then, body, type], ['http://other.test/end', then, body, type]])
  })

  it('follows a redirect of the handler, and leaves the site\'s own origin alone when it intercepts http', async () => {
    const protocol = createProtocol(deps())
    protocol.handle('app', (request: Request) => request.url.endsWith('/a') ? new Response(null, { status: 302, headers: { location: '/b' } }) : new Response(request.url))
    protocol.handle('https', () => new Response('intercepted'))
    expect(await read(protocol, 'app://x/a')).toMatchObject({ text: 'app://x/b' })
    const table = schemeTable(protocol)!
    expect([table.handles(new URL('https://other.test/')), table.handles(new URL('http://site.test/'))]).toEqual([true, false])
  })

  it('takes the Authorization off a request a listener sends to another address', async () => {
    const heard: unknown[] = []
    const protocol = createProtocol(deps({ http: async (url, { headers }) => { heard.push([url, new Headers(headers).get('authorization'), new Headers(headers).get('x-kept')]); return new Response() } }))
    protocol.handle('app', () => new Response(''))
    const sends = (to: string) => ({ beforeRequest: async () => new URL(to), beforeRedirect: () => {} }) as never
    await schemeTable(protocol)!.serve(new Request('app://host/own', { headers: { authorization: 'Bearer secret', 'x-kept': 'yes' } }), undefined, sends('http://other.test/end'))
    expect(heard).toEqual([['http://other.test/end', null, 'yes']])
  })

  it('follows a redirect to no data:, file: or blob: address, as Chromium does not, but for file: from file:', async () => {
    const protocol = createProtocol(deps())
    protocol.handle('app', (request: Request) => new Response(null, { status: 302, headers: { location: new URL(request.url).searchParams.get('to')! } }))
    for (const to of ['data:text/html,<p>x</p>', 'file:///etc/a', 'blob:http://site.test/1']) {
      expect(await read(protocol, `app://x/a?to=${encodeURIComponent(to)}`)).toEqual({ rejected: 'net::ERR_UNSAFE_REDIRECT' })
    }
    expect(await read(protocol, `app://x/a?to=${encodeURIComponent('https://other.test/b')}`)).toMatchObject({ text: 'http https://other.test/b' })
  })

  it('judges what a redirect answered by the address it went to', async () => {
    const protocol = createProtocol(deps())
    protocol.handle('app', () => new Response(null, { status: 302, headers: { location: 'https://other.test/b' } }))
    const answer = await schemeTable(protocol)!.serve(new Request('app://x/a'))
    expect(sourceOf('app://x/a', answer)).toEqual({ own: false })
  })

  it('a page\'s fetch and net.fetch ask the handler; bypassCustomProtocolHandlers does not', async () => {
    const asked: unknown[] = []
    const { electron, global } = realPage({ fetch: async (input: unknown) => { asked.push(input); return new Response('the browser') }, location: new URL('http://site.test/') as unknown as Location })
    electron.protocol.handle('app', (request: Request) => new Response(`handled ${request.url}`))
    const page = global as unknown as { fetch: (input: unknown) => Promise<Response> }
    await expect((await page.fetch('app://x/page')).text()).resolves.toBe('handled app://x/page')
    await expect((await electron.net.fetch('app://x/main')).text()).resolves.toBe('handled app://x/main')
    await expect((await page.fetch('/own')).text()).resolves.toBe('the browser')
    expect(asked).toEqual(['/own'])
  })

  it('a name Electron does not have is undefined, as on Electron', () => {
    const protocol = createProtocol() as unknown as Record<string, unknown>
    expect(protocol.notAMember).toBeUndefined()
  })
})

describe('a request a handler passes on to the web', () => {
  type Sent = [string, RequestCredentials | undefined, unknown]
  const session = { name: 'partition' }
  const ask = async (register: (protocol: ReturnType<typeof createProtocol>) => void): Promise<Sent[]> => {
    const sent: Sent[] = []
    const protocol = createProtocol(deps({ http: async (url, init, where) => { sent.push([url, init.credentials, where]); return new Response() } }))
    register(protocol)
    await schemeTable(protocol)!.serve(new Request('app://page/x', { credentials: 'omit' }), undefined, undefined, { session })
    return sent
  }

  it('leaves in the session that asked, with the credentials it asked with, by a redirect or an Http answer', async () => {
    const redirected = await ask((protocol) => { protocol.handle('app', () => new Response(null, { status: 302, headers: { location: 'https://web.test/a' } })) })
    const answered = await ask((protocol) => { protocol.registerHttpProtocol!('app', (_request: unknown, callback: (given: unknown) => void) => { callback({ url: 'https://web.test/b' }) }) })
    expect([...redirected, ...answered]).toEqual([['https://web.test/a', 'omit', session], ['https://web.test/b', 'omit', session]])
  })

  it('of a page with an origin of its own, sent elsewhere by a hook, names the page there and takes no cookie it did not ask for', async () => {
    const sent: unknown[] = []
    const protocol = createProtocol(deps({ http: async (url, init) => { sent.push([url, init.credentials, new Headers(init.headers).get('origin'), new Headers(init.headers).get('authorization')]); return new Response() } }))
    protocol.handle('app', () => new Response())
    const moved: string[] = []
    const trip = { beforeRequest: async () => new URL('https://web.test/a'), beforeRedirect: () => {} }
    const request = new Request('app://page/x', { credentials: 'same-origin', headers: { authorization: 'mine' } })
    await schemeTable(protocol)!.serve(request, undefined, trip as never, { origin: 'app://page', moved: (to) => { moved.push(to.href) } })
    expect([sent, moved]).toEqual([[['https://web.test/a', 'omit', 'app://page', null]], ['https://web.test/a']])
  })

  it('leaves in the session an Http answer names, and with no cookie where it names none', async () => {
    const named = { name: 'named' }
    const answer = (given: unknown) => (protocol: ReturnType<typeof createProtocol>): void => {
      protocol.registerHttpProtocol!('app', (_request: unknown, callback: (given: unknown) => void) => { callback({ url: 'https://web.test/c', session: given }) })
    }
    await expect(ask(answer(named))).resolves.toEqual([['https://web.test/c', 'omit', named]])
    // With no cookie, it still goes the way the session that asked goes: its proxy and its hooks.
    await expect(ask(answer(null))).resolves.toEqual([['https://web.test/c', 'omit', session]])
  })
})
