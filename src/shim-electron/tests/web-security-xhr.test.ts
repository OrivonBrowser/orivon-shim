// `XMLHttpRequest` in the page of a window without web security: the test DOM's own class stands for the browser's,
// and the page is served from a loopback server, so a request the browser's class makes stays on this computer too.
// An asynchronous request to another origin is the shim's, read with the session's cookies; any other is the
// browser's own.

import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openToOtherOrigins } from '../other-origins.js'
import { cookieAccess, createSessionCookies } from '../session-cookies.js'
import { createWebRequest, webRequestHooks } from '../web-request.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { testProxy } from './support/proxied-session.js'

const servers: Served[] = []
const windows: Window[] = []
afterEach(async () => {
  await Promise.all(windows.splice(0).map(async (window) => { await window.happyDOM.close() }))
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

async function server (answer: Parameters<typeof serve>[0]): Promise<Served> {
  const made = await serve(answer)
  servers.push(made)
  return made
}

let site: Served
beforeEach(async () => { site = await server((_request, response) => { response.end('from the site') }) })

/** The page, served from `site`, opened to the other origins of `granted`, with the session's `cookies`. */
function opened (granted: readonly Served[], cookies = createSessionCookies(), proxy?: ReturnType<typeof testProxy>): { window: Window, XHR: typeof XMLHttpRequest, dials: string[], opened: string[] } {
  const window = new Window({ url: `${site.origin}/index.html` })
  windows.push(window)
  const { layer, dials } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const Browser = window.XMLHttpRequest
  const opened: string[] = []
  const open = Browser.prototype.open
  Browser.prototype.open = function (this: InstanceType<typeof Browser>, ...args: Parameters<typeof open>) { opened.push(String(args[1])); return open.apply(this, args) }
  openToOtherOrigins(window as never, { proxy: () => proxy, node: () => layer, cookies: () => cookieAccess(cookies), userAgent: () => 'UA', warn: () => {} })
  expect(window.XMLHttpRequest).not.toBe(Browser)
  return { window, XHR: window.XMLHttpRequest as unknown as typeof XMLHttpRequest, dials, opened }
}

/** Every event the object and its `upload` dispatch, with the state at the time, and the `on...` handlers that ran. */
function watch (xhr: XMLHttpRequest): string[] {
  const seen: string[] = []
  for (const type of ['readystatechange', 'loadstart', 'progress', 'load', 'error', 'abort', 'timeout', 'loadend']) {
    xhr.addEventListener(type, () => { seen.push(type === 'readystatechange' ? `${type} ${String(xhr.readyState)}` : type) })
    xhr.upload.addEventListener(type, () => { seen.push(`upload ${type}`) })
  }
  xhr.onload = () => { seen.push('onload') }
  return seen
}

const ended = async (xhr: XMLHttpRequest): Promise<void> => { await new Promise<void>((resolve) => { xhr.addEventListener('loadend', () => { resolve() }) }) }

describe('XMLHttpRequest in a page without web security', () => {
  it('reads another origin\'s answer, with the session\'s cookie, in the events and states of the standard', async () => {
    const other = await server((_request, response) => {
      response.writeHead(201, 'Made', { 'content-type': 'text/plain; charset=utf-8', 'x-b': '2', 'x-a': '1', 'set-cookie': 'got=1' })
      response.end('hello é')
    })
    const cookies = createSessionCookies()
    await cookies.set({ url: other.origin, name: 'main', value: '1' })
    const { XHR, window } = opened([other], cookies)
    const xhr = new XHR()
    expect(xhr).toBeInstanceOf(window.XMLHttpRequest)
    const seen = watch(xhr)
    xhr.open('get', `${other.origin}/item?x=1`)
    xhr.setRequestHeader('X-Mine', 'v')
    xhr.send()
    await ended(xhr)
    expect(seen).toEqual([
      'readystatechange 1', 'loadstart', 'readystatechange 2', 'readystatechange 3', 'progress', 'progress', 'readystatechange 4', 'load', 'onload', 'loadend'
    ])
    expect([xhr.status, xhr.statusText, xhr.responseURL, xhr.responseText, xhr.response]).toEqual([201, 'Made', `${other.origin}/item?x=1`, 'hello é', 'hello é'])
    expect([xhr.getResponseHeader('X-A'), xhr.getResponseHeader('set-cookie')]).toEqual(['1', null])
    expect(xhr.getAllResponseHeaders()).toMatch(/^connection: [^\r]+\r\ncontent-type: text\/plain; charset=utf-8\r\n.*x-a: 1\r\nx-b: 2\r\n$/s)
    expect(other.seen[0]).toMatchObject({ method: 'GET', url: '/item?x=1', headers: { cookie: 'main=1', 'x-mine': 'v', 'user-agent': 'UA' } })
    await expect(cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'main' }, { name: 'got' }])
  })

  it('answers each responseType as the standard reads it', async () => {
    const other = await server((request, response) => {
      if (request.url === '/xml') { response.writeHead(200, { 'content-type': 'application/xml' }); response.end('<list><item>a</item></list>'); return }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"n":1}')
    })
    const { XHR } = opened([other])
    const answer = async (type: XMLHttpRequestResponseType, path = '/json'): Promise<XMLHttpRequest> => {
      const xhr = new XHR()
      xhr.open('GET', `${other.origin}${path}`)
      xhr.responseType = type
      xhr.send()
      await ended(xhr)
      return xhr
    }
    expect((await answer('json')).response).toEqual({ n: 1 })
    expect(new TextDecoder().decode((await answer('arraybuffer')).response as ArrayBuffer)).toBe('{"n":1}')
    const blob = (await answer('blob')).response as Blob
    expect([blob.type, await blob.text()]).toEqual(['application/json', '{"n":1}'])
    expect(((await answer('document', '/xml')).response as Document).getElementsByTagName('item')[0]?.textContent).toBe('a')
    expect((await answer('', '/xml')).responseXML?.documentElement.nodeName).toBe('list')
    const json = await answer('json')
    expect(() => json.responseText).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
    expect(() => { json.responseType = 'text' }).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
  })

  it('sends a body with the upload events, and a host the site was not granted ends in error with nothing sent', async () => {
    const other = await server((_request, response) => { response.end('ok') })
    const elsewhere = await server((_request, response) => { response.end('never') })
    const { XHR, dials } = opened([other])
    const posted = new XHR()
    const seen = watch(posted)
    posted.open('POST', `${other.origin}/post`)
    posted.send('payload')
    await ended(posted)
    expect(seen).toEqual([
      'readystatechange 1', 'loadstart', 'upload loadstart', 'upload progress', 'upload load', 'upload loadend',
      'readystatechange 2', 'readystatechange 3', 'progress', 'progress', 'readystatechange 4', 'load', 'onload', 'loadend'
    ])
    expect(other.seen[0]).toMatchObject({ method: 'POST', body: 'payload', headers: { 'content-type': 'text/plain;charset=UTF-8' } })

    const refused = new XHR()
    const failed = watch(refused)
    refused.open('GET', `${elsewhere.origin}/`)
    refused.send()
    await ended(refused)
    expect(failed).toEqual(['readystatechange 1', 'loadstart', 'readystatechange 4', 'error', 'loadend'])
    expect([refused.status, refused.readyState, refused.responseText, elsewhere.seen]).toEqual([0, 4, '', []])
    expect(dials).toContain(`127.0.0.1:${String(elsewhere.port)}`)
  })

  it('abort and timeout end the request with their own event', async () => {
    const other = await server(() => { /* never answers */ })
    const { XHR } = opened([other])
    const stopped = new XHR()
    const seen = watch(stopped)
    stopped.open('GET', `${other.origin}/`)
    stopped.send()
    stopped.abort()
    expect(seen).toEqual(['readystatechange 1', 'loadstart', 'readystatechange 4', 'abort', 'loadend'])
    expect(stopped.readyState).toBe(0)

    const slow = new XHR()
    const late = watch(slow)
    slow.open('GET', `${other.origin}/`)
    slow.timeout = 30
    slow.send()
    await ended(slow)
    expect(late).toEqual(['readystatechange 1', 'loadstart', 'readystatechange 4', 'timeout', 'loadend'])
  })

  it('a request to the page\'s own origin, and a synchronous one, are the browser\'s, which sends no cookie of the session', async () => {
    const cookies = createSessionCookies()
    await cookies.set({ url: site.origin, name: 'main', value: '1' })
    const other = await server(() => {})
    const { XHR, dials } = opened([other], cookies)
    const own = new XHR()
    own.open('GET', '/data')
    own.send()
    await ended(own)
    expect([own.status, own.responseText]).toEqual([200, 'from the site'])
    expect(site.seen[0]?.headers.cookie).toBeUndefined()
    const sync = new XHR()
    sync.open('GET', `${other.origin}/`, false)
    expect(sync.readyState).toBe(1)
    expect([dials, other.seen]).toEqual([[], []])
  })
})

describe('XMLHttpRequest and the session\'s webRequest hooks', () => {
  it('shows an asynchronous request to another origin to the hooks, as a request of the window\'s page, and sends what they give back', async () => {
    const other = await server((_request, response) => { response.writeHead(200, { 'set-cookie': 'track=1' }); response.end('ok') })
    const window = new Window({ url: `${site.origin}/index.html` })
    windows.push(window)
    const { layer } = grantedHttp([`127.0.0.1:${String(other.port)}`])
    const cookies = createSessionCookies()
    const webRequest = createWebRequest({ report: (error) => { throw error }, warn: () => {} })
    const heard: unknown[] = []
    webRequest.onBeforeSendHeaders({ urls: [`${other.origin}/*`], types: ['xhr'] }, (details: { requestHeaders: Record<string, string> }, callback: (response: unknown) => void) => {
      heard.push(details)
      callback({ requestHeaders: { ...details.requestHeaders, Referer: 'https://app.example/' } })
    })
    webRequest.onHeadersReceived((details: { responseHeaders: Record<string, string[]> }, callback: (response: unknown) => void) => {
      const { 'set-cookie': _dropped, ...kept } = details.responseHeaders
      callback({ responseHeaders: kept })
    })
    const contents = { id: 7 }
    openToOtherOrigins(window as never, {
      node: () => layer, cookies: () => cookieAccess(cookies), userAgent: () => 'UA', warn: () => {}, hooks: () => webRequestHooks(webRequest), webContents: contents
    })
    const xhr = new (window.XMLHttpRequest as unknown as typeof XMLHttpRequest)()
    xhr.open('GET', `${other.origin}/item`)
    xhr.send()
    await ended(xhr)
    expect([xhr.status, xhr.responseText]).toEqual([200, 'ok'])
    expect(heard).toMatchObject([{ resourceType: 'xhr', webContents: contents, webContentsId: 7, initiatorOrigin: site.origin, url: `${other.origin}/item` }])
    expect(other.seen[0]?.headers.referer).toBe('https://app.example/')
    await expect(cookies.get({ url: other.origin })).resolves.toEqual([])
  })
})

describe('XMLHttpRequest the shim cannot send, in a session with a proxy', () => {
  const forms: Array<[string, unknown[]]> = [['synchronous', [false]], ['with a name and password', [true, 'name', 'word']]]

  it.each(forms)('is refused where it is %s, and the browser is not asked to open it', async (_form, rest) => {
    const other = await server((_request, response) => { response.end('x') })
    const { XHR, opened: asked, dials } = opened([other], createSessionCookies(), testProxy('<-loopback>'))
    const xhr = new XHR()
    expect(() => { (xhr.open as (...args: unknown[]) => void)('GET', `${other.origin}/a`, ...rest) }).toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect([asked, dials, other.seen.length]).toEqual([[], [], 0])
  })

  it.each(forms)('is the browser\'s where it is %s with no proxy', async (_form, rest) => {
    const other = await server((_request, response) => { response.end('x') })
    const { XHR, opened: asked } = opened([other])
    const xhr = new XHR()
    ;(xhr.open as (...args: unknown[]) => void)('GET', `${other.origin}/a`, ...rest)
    expect(asked).toEqual([`${other.origin}/a`])
  })
})
