// `session.webRequest` over the requests of a scheme the app serves: each step is shown to the hooks, and what they
// answer is what the handler is asked and what the page is given.

import { describe, expect, it } from 'vitest'
import { sourceOf } from '../answer-source.js'
import { createPageRequests } from '../page-requests.js'
import { createProtocol, schemeTable } from '../protocol.js'
import { heardBy } from '../scheme-hooks.js'
import { createServedPages } from '../served-page.js'
import type { RuntimeEnv } from '../seams.js'
import { Window } from 'happy-dom'
import { createWebRequest, webRequestHooks } from '../web-request.js'

function set (): { webRequest: ReturnType<typeof createWebRequest>, table: ReturnType<typeof heardBy>, asked: string[], heard: unknown[][] } {
  const asked: string[] = []
  const heard: unknown[][] = []
  const protocol = createProtocol()
  protocol.handle('app', async (request: Request) => {
    asked.push(`${request.method} ${request.url} ${request.headers.get('x-added') ?? '-'}`)
    if (request.url.endsWith('/redirect')) return new Response(null, { status: 302, headers: { location: '/echo?from=redirect' } })
    return new Response(await request.text() || 'body', { headers: { 'x-served': 'yes' } })
  })
  const webRequest = createWebRequest({ report: (error) => { throw error }, warn: () => {} })
  const filter = { urls: ['app://*/*'] }
  webRequest.onBeforeRequest(filter, (details: { url: string, method: string, resourceType: string, webContentsId: number }, answer: (given: object) => void) => {
    heard.push(['before', details.method, details.url, details.resourceType, details.webContentsId])
    if (details.url.endsWith('/blocked')) return answer({ cancel: true })
    if (details.url.endsWith('/moved')) return answer({ redirectURL: 'app://h/echo?moved=1' })
    answer({})
  })
  webRequest.onBeforeSendHeaders(filter, (details: { requestHeaders: object }, answer: (given: object) => void) => answer({ requestHeaders: { ...details.requestHeaders, 'x-added': 'A' } }))
  webRequest.onHeadersReceived(filter, (details: { responseHeaders: object }, answer: (given: object) => void) => answer({ responseHeaders: { ...details.responseHeaders, 'x-hr': ['H'] } }))
  webRequest.onCompleted(filter, (details: { statusCode: number, url: string }) => { heard.push(['completed', details.statusCode, details.url]) })
  webRequest.onErrorOccurred(filter, (details: { error: string }) => { heard.push(['error', details.error]) })
  const table = heardBy(schemeTable(protocol) as NonNullable<ReturnType<typeof schemeTable>>, () => webRequestHooks(webRequest), { id: 7 })
  return { webRequest, table, asked, heard }
}

describe('a request of a scheme the app serves', () => {
  it('is shown to the hooks, which edit its headers and the answer\'s', async () => {
    const { table, asked, heard } = set()
    const answer = await table.serve(new Request('app://h/echo', { method: 'POST', body: 'sent' }))
    expect(asked).toEqual(['POST app://h/echo A'])
    expect([answer.headers.get('x-hr'), answer.headers.get('x-served'), answer.url, await answer.text()]).toEqual(['H', 'yes', 'app://h/echo', 'sent'])
    expect(heard).toEqual([['before', 'POST', 'app://h/echo', 'xhr', 7], ['completed', 200, 'app://h/echo']])
  })

  it('is cancelled, and sent elsewhere, as onBeforeRequest says', async () => {
    const { table, asked, heard } = set()
    await expect(table.serve(new Request('app://h/blocked'), 'image')).rejects.toThrow('net::ERR_BLOCKED_BY_CLIENT')
    expect(asked).toEqual([])
    expect(heard.at(-1)).toEqual(['error', 'net::ERR_BLOCKED_BY_CLIENT'])
    const moved = await table.serve(new Request('app://h/moved'), 'script')
    expect(moved.url).toBe('app://h/echo?moved=1')
    expect(asked).toEqual(['GET app://h/echo?moved=1 A'])
  })

  it('hears each address of a handler\'s redirect', async () => {
    const { table, heard } = set()
    const answer = await table.serve(new Request('app://h/redirect'))
    expect(answer.url).toBe('app://h/echo?from=redirect')
    expect(heard.map((each) => each[0] === 'before' ? each[2] : each[0])).toEqual(['app://h/redirect', 'app://h/echo?from=redirect', 'completed'])
  })
})

describe('another site\'s answer that a listener\'s headers rebuild', () => {
  it('is still known as that site\'s', async () => {
    const protocol = createProtocol()
    // What a `fetch` the app kept from before the page's was wrapped answers: an address and no mark.
    class Unmarked extends Response { override get url (): string { return 'https://other.test/a' } }
    protocol.handle('app', () => new Unmarked('<p>x</p>'))
    const webRequest = createWebRequest({ report: (error) => { throw error }, warn: () => {} })
    webRequest.onHeadersReceived((details: { responseHeaders: object }, answer: (given: object) => void) => answer({ responseHeaders: { ...details.responseHeaders, 'x-hr': ['H'] } }))
    const answer = await heardBy(schemeTable(protocol) as NonNullable<ReturnType<typeof schemeTable>>, () => webRequestHooks(webRequest), { id: 7 }).serve(new Request('app://h/a'))
    expect([answer.headers.get('x-hr'), sourceOf('app://h/a', answer)]).toEqual(['H', { own: false, site: 'https://other.test/a' }])
  })
})

describe('a page of the app', () => {
  it('has its fetch of the app\'s scheme heard by the listeners of its session', async () => {
    const protocol = createProtocol()
    protocol.handle('app', () => new Response('body'))
    const webRequest = createWebRequest({ report: () => {}, warn: () => {} })
    const heard: unknown[] = []
    webRequest.onBeforeRequest((details: { url: string, resourceType: string, webContentsId: number }, answer: (given: object) => void) => {
      heard.push([details.url, details.resourceType, details.webContentsId])
      answer({ cancel: details.url.endsWith('/blocked') })
    })
    const realm = { fetch: async (_input?: unknown) => new Response('site'), location: { origin: 'https://site.test', href: 'https://site.test/a' } }
    const pages = createPageRequests({
      schemes: () => schemeTable(protocol),
      tab: () => ({ realm: realm as never, contents: { id: 3 } }),
      network: () => ({ hooks: () => webRequestHooks(webRequest), deps: {} as never })
    })
    pages.arm()
    expect(await (await realm.fetch('app://h/one')).text()).toBe('body')
    await expect(realm.fetch('app://h/blocked')).rejects.toThrow('net::ERR_BLOCKED_BY_CLIENT')
    expect(heard).toEqual([['app://h/one', 'xhr', 3], ['app://h/blocked', 'xhr', 3]])
  })

  it('has its document, and what the document names, heard by kind', async () => {
    const protocol = createProtocol()
    protocol.handle('app', (request: Request) => request.url.endsWith('.png')
      ? new Response('png', { headers: { 'content-type': 'image/png' } })
      : new Response('<img src="/a.png">', { headers: { 'content-type': 'text/html' } }))
    const webRequest = createWebRequest({ report: () => {}, warn: () => {} })
    const heard: unknown[] = []
    webRequest.onBeforeRequest((details: { url: string, resourceType: string }, answer: (given: object) => void) => {
      heard.push([details.url, details.resourceType])
      answer({})
    })
    const env = {
      global: { location: { href: 'https://site.test/shell.html' }, DOMParser: new Window().DOMParser, fetch: async () => new Response('', { status: 404 }) },
      config: null, orivon: {}, task: (run: () => void) => { run() }, report: () => {}
    } as unknown as RuntimeEnv
    const table = heardBy(schemeTable(protocol) as NonNullable<ReturnType<typeof schemeTable>>, () => webRequestHooks(webRequest), { id: 1 })
    await createServedPages(env, () => {}).load('app://h/first', table)
    expect(heard).toEqual([['app://h/first', 'mainFrame'], ['app://h/a.png', 'image']])
  })
})
