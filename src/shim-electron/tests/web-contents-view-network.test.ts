// The requests of a view's page that no boot holds: sent as a page of the origin it has in Electron would send them,
// through the shim's client in the view's session, with that session's cookies and `webRequest` hooks. The shape is
// a worker an app keeps in a partition of its own: a `data:` page loaded with `baseURLForDataURL` of a site, whose code
// asks that site and a second one, and whose hooks add headers and let the second one's answer be read. Every server
// listens on this computer; a host the site was not granted is refused before any socket opens.

import { afterEach, describe, expect, it } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { openIsolatedFrames, startFittedRuntime } from './support/isolated-frame.js'
import { pageOrivon } from './support/real-page.js'

const pages: HeldPage[] = []
const servers: Served[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

/** A loopback server that answers `hello from <name>`, with a cookie, and the headers `extra` gives. */
async function server (name: string, extra: Record<string, string> = {}): Promise<Served> {
  const made = await serve((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': `${name}-visit=1; Path=/`, ...extra })
    response.end(`hello from ${name}`)
  })
  servers.push(made)
  return made
}

/** A page a build fitted at `http://site.test` whose runtime carries the shim's `http` with `hosts` granted. */
async function tab (hosts: readonly Served[]): Promise<ElectronModule> {
  const held = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  Object.assign(held.global, { orivon: pageOrivon(), reportError: () => {} })
  openIsolatedFrames(held, pages)
  const runtime = startFittedRuntime(held)
  const { layer } = grantedHttp(hosts.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https }
  // The runtime script writes its slot after the parts are composed, as it does here.
  Object.assign(held.global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return runtime.require('electron') as ElectronModule
}

const PAGE = 'data:text/html,<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>'

/** What the page reads of a request: the text, or the message it failed with. */
const asked = (address: string, init = '{}'): string =>
  `fetch(${JSON.stringify(address)}, ${init}).then((answer) => answer.text(), (error) => 'failed: ' + error.message)`

describe('the page of a view loaded from a data: address with baseURLForDataURL', () => {
  it('puts its requests for a scheme the app serves to the hooks of the view\'s session', async () => {
    const own = await server('own')
    const electron = await tab([own])
    const worker = electron.session.fromPartition('served', { cache: false })
    worker.protocol.handle('app', () => new Response('from app', { headers: { 'Access-Control-Allow-Origin': '*' } }))
    const heard: string[] = []
    worker.webRequest.onBeforeRequest((details: { url: string }, callback: (answer: unknown) => void) => {
      heard.push(details.url)
      callback({ cancel: details.url.endsWith('/blocked') })
    })
    const view = new electron.WebContentsView({ webPreferences: { session: worker } })
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: `${own.origin}/` })
    await expect(view.webContents.executeJavaScript(asked('app://bundle/open'))).resolves.toBe('from app')
    await expect(view.webContents.executeJavaScript(asked('app://bundle/blocked'))).resolves.toContain('failed: ')
    expect(heard).toEqual(['app://bundle/open', 'app://bundle/blocked'])
  })

  it('asks the origin of baseURLForDataURL as its own, in the view\'s session, with its cookies and through its hooks', async () => {
    const own = await server('own')
    const other = await server('other')
    const electron = await tab([own, other])
    const worker = electron.session.fromPartition('worker', { cache: false })
    await worker.cookies.set({ url: own.origin, name: 'CONSENT', value: 'YES' })
    const hooked: string[] = []
    worker.webRequest.onBeforeSendHeaders({ urls: [`${own.origin}/api/*`] }, (details: { url: string, requestHeaders: Record<string, string> }, callback: (answer: unknown) => void) => {
      hooked.push(details.url)
      callback({ requestHeaders: { ...details.requestHeaders, 'X-Hooked': 'yes' } })
    })
    const defaultHeard: string[] = []
    electron.session.defaultSession.webRequest.onBeforeRequest((details: { url: string }, callback: (answer: unknown) => void) => { defaultHeard.push(details.url); callback({}) })

    const view = new electron.WebContentsView({ webPreferences: { session: worker } })
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: `${own.origin}/` })
    const { webContents } = view

    await expect(webContents.executeJavaScript(asked('/api/get', '{ method: "POST", body: "{}" }'))).resolves.toBe('hello from own')
    await expect(webContents.executeJavaScript(asked('/plain'))).resolves.toBe('hello from own')
    expect(own.seen.map((entry) => [entry.method, entry.url, entry.headers.cookie, entry.headers['x-hooked'], entry.headers.origin])).toEqual([
      // Its own origin: the session's cookies, and the Origin a browser sends for a method that may change something.
      ['POST', '/api/get', 'CONSENT=YES', 'yes', own.origin],
      ['GET', '/plain', 'CONSENT=YES; own-visit=1', undefined, undefined]
    ])
    expect(hooked).toEqual([`${own.origin}/api/get`])

    // Another origin: no cookie, an Origin, and an answer that does not allow the page's origin is not read.
    await expect(webContents.executeJavaScript(asked(`${other.origin}/js/script.js`))).resolves.toBe('failed: Failed to fetch')
    expect(other.seen.map((entry) => [entry.url, entry.headers.cookie, entry.headers.origin])).toEqual([['/js/script.js', undefined, own.origin]])

    // The session's hooks may let it be read, as an app's own onHeadersReceived does.
    worker.webRequest.onHeadersReceived({ urls: [`${other.origin}/*`] }, (details: { responseHeaders: Record<string, string[]> }, callback: (answer: unknown) => void) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Access-Control-Allow-Origin': ['*'] } })
    })
    await expect(webContents.executeJavaScript(asked(`${other.origin}/js/script.js`))).resolves.toBe('hello from other')
    // A wildcard does not allow the cookies a page asked to send.
    await expect(webContents.executeJavaScript(asked(`${other.origin}/js/script.js`, '{ credentials: "include" }'))).resolves.toBe('failed: Failed to fetch')
    // Sent with the cookies all the same, which are kept by host: both servers are 127.0.0.1.
    expect(other.seen.at(-1)?.headers.cookie).toBe('CONSENT=YES; own-visit=1')

    // Nothing of it went to the default session.
    await expect(electron.session.defaultSession.cookies.get({})).resolves.toEqual([])
    expect(defaultHeard).toEqual([])
    // What the answers set is kept in the view's session: a credentialed answer's too, whether or not the page may read it.
    await expect(worker.cookies.get({ url: own.origin })).resolves.toMatchObject([{ name: 'CONSENT' }, { name: 'own-visit' }, { name: 'other-visit' }])
  })

  it('reads any answer where the view was made without web security, and refuses a host the site was not granted', async () => {
    const other = await server('other')
    const elsewhere = await server('elsewhere')
    const electron = await tab([other])
    const view = new electron.WebContentsView({ webPreferences: { webSecurity: false } })
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: 'https://www.example.com/' })
    await expect(view.webContents.executeJavaScript(asked(`${other.origin}/x`))).resolves.toBe('hello from other')
    await expect(view.webContents.executeJavaScript(asked(`${elsewhere.origin}/x`))).resolves.toBe('failed: Failed to fetch')
    expect(elsewhere.seen).toEqual([])
  })

  it('an about:blank page has an origin of its own: it sends Origin: null, and reads an answer that allows any origin', async () => {
    const open = await server('open', { 'access-control-allow-origin': '*' })
    const closed = await server('closed')
    const electron = await tab([open, closed])
    const view = new electron.WebContentsView()
    await view.webContents.loadURL('about:blank')
    await expect(view.webContents.executeJavaScript(asked(`${open.origin}/x`))).resolves.toBe('hello from open')
    await expect(view.webContents.executeJavaScript(asked(`${closed.origin}/x`))).resolves.toBe('failed: Failed to fetch')
    expect([open.seen[0]?.headers.origin, closed.seen[0]?.headers.origin]).toEqual(['null', 'null'])
    // A no-cors request is sent, and answers what the page cannot read.
    await expect(view.webContents.executeJavaScript(`fetch(${JSON.stringify(`${closed.origin}/ping`)}, { mode: 'no-cors' }).then((answer) => [answer.type, answer.status])`))
      .resolves.toEqual(['opaque', 0])
    expect(closed.seen.map((entry) => entry.url)).toEqual(['/x', '/ping'])
  })

  it('what no form could send reaches another origin only once that allows it, asked with OPTIONS and no cookie; a redirect there asks too', async () => {
    const closed = await server('closed', { 'access-control-allow-origin': '*' })
    const open = await server('open', { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'DELETE', 'access-control-allow-headers': 'x-one' })
    const own = await serve((_request, response) => { response.writeHead(307, { location: `${closed.origin}/moved` }); response.end() })
    servers.push(own)
    const electron = await tab([closed, open, own])
    const { webContents } = new electron.WebContentsView()
    await webContents.loadURL(PAGE, { baseURLForDataURL: `${own.origin}/` })
    const seen = ({ seen }: Served): unknown[] => seen.map(({ method, url, headers }) => [method, url, headers['access-control-request-method'], headers['access-control-request-headers'], headers.origin, headers.cookie])
    const init = '{ method: "DELETE", headers: { "X-One": "1" } }'

    await expect(webContents.executeJavaScript(asked(`${closed.origin}/x`, init))).resolves.toBe('failed: Failed to fetch')
    await expect(webContents.executeJavaScript(asked('/redirected', init))).resolves.toBe('failed: Failed to fetch')
    expect(seen(closed)).toEqual([['OPTIONS', '/x', 'DELETE', 'x-one', own.origin, undefined], ['OPTIONS', '/moved', 'DELETE', 'x-one', own.origin, undefined]])
    await expect(webContents.executeJavaScript(asked(`${open.origin}/x`, init))).resolves.toBe('hello from open')
    expect(seen(open)).toEqual([['OPTIONS', '/x', 'DELETE', 'x-one', own.origin, undefined], ['DELETE', '/x', undefined, undefined, own.origin, undefined]])
    // One for its own origin alone is not sent to another.
    await expect(webContents.executeJavaScript(asked(`${open.origin}/y`, '{ mode: "same-origin" }'))).resolves.toBe('failed: Failed to fetch')
    expect(open.seen).toHaveLength(2)
  })

  it('a request of the page is one of the view\'s session\'s connections, which closeAllConnections closes', async () => {
    const silent = await serve(() => {})
    servers.push(silent)
    const electron = await tab([silent])
    const worker = electron.session.fromPartition('worker')
    const view = new electron.WebContentsView({ webPreferences: { session: worker } })
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: `${silent.origin}/` })
    const waiting = view.webContents.executeJavaScript(asked('/never'))
    const pending = async (): Promise<unknown> => await Promise.race([waiting, new Promise((resolve) => { setTimeout(() => { resolve('pending') }, 20) })])
    await expect(pending()).resolves.toBe('pending')
    // Another session's connections are not the view's.
    await electron.session.defaultSession.closeAllConnections()
    await expect(pending()).resolves.toBe('pending')
    await worker.closeAllConnections()
    await expect(waiting).resolves.toBe('failed: Failed to fetch')
  })

  it('its XMLHttpRequest asks its own origin with the session\'s cookies', async () => {
    const own = await server('own')
    const electron = await tab([own])
    await electron.session.defaultSession.cookies.set({ url: own.origin, name: 'CONSENT', value: 'YES' })
    const view = new electron.WebContentsView()
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: `${own.origin}/` })
    const read = `new Promise((resolve) => {
      const request = new XMLHttpRequest()
      request.open('GET', '/xhr')
      request.onload = () => { resolve([request.status, request.responseText]) }
      request.onerror = () => { resolve('failed') }
      request.send()
    })`
    await expect(view.webContents.executeJavaScript(read)).resolves.toEqual([200, 'hello from own'])
    expect(own.seen.map((entry) => [entry.url, entry.headers.cookie])).toEqual([['/xhr', 'CONSENT=YES']])
  })
})
