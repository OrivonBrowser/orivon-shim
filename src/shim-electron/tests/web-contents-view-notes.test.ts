// What the support rows say a view's page is, held to what the parts do. A `WebContentsView` runs in a frame of the tab
// whose page, once written, is at the tab's address and origin; the rows of `WebContentsView`, `webContents.loadURL`,
// `webContents.executeJavaScript`, `webContents.debugger.sendCommand`, `session.webRequest` and `session.setUserAgent`
// say so, say which `webPreferences` are read, and say what its requests carry. The first group holds the text of the
// rows; the second runs the parts the text speaks of. The tab is a happy-dom document, so what only an engine shows (the
// frame's `location`, `window.top`) is not asserted here: view-frame.ts says it, and the rows follow that file.

import { afterEach, describe, expect, it } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import { MODULE_ABOUT, SUPPORT_ROWS, type SupportRow } from '../support-rows.js'
import { VIEW_MARK } from '../view-frame.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { openIsolatedFrames, startFittedRuntime } from './support/isolated-frame.js'
import { pageOrivon } from './support/real-page.js'

const row = (kind: SupportRow['kind'], api: string): SupportRow => {
  const found = SUPPORT_ROWS.find((each) => each.kind === kind && each.api === api)
  if (found === undefined) throw new Error(`no row ${kind} ${api}`)
  return found
}

describe('the rows that say what a view\'s page is', () => {
  it('WebContentsView: a frame of the tab, the page\'s address and origin, the webPreferences read, what its requests carry', () => {
    const { note, report } = row('static', 'WebContentsView')
    expect(report).toBe('a frame, or a webview for another site; data: pages apart')
    expect(MODULE_ABOUT.WebContentsView).toBe('A page in a frame of the tab')
    for (const text of [
      'not a page of its own',
      'A `data:` page has an origin of its own, as in Electron, and reaches nothing of the tab',
      '`window.top` and `window.parent` are the tab\'s',
      '`baseURLForDataURL` gives it a `<base>` and the origin its requests are sent as',
      'Of `webPreferences` only `session`, `partition`, `webSecurity`, `offscreen`, `javascript` (`false` runs none of the page\'s scripts) and, for what a preload may `require`, `nodeIntegration` and `sandbox` are read: `contextIsolation` and `backgroundThrottling` are not',
      'no `Referer`, `Sec-Fetch-*`, `Accept-Language` or client hints unless a hook adds them'
    ]) expect(note).toContain(text)
  })

  it('loadURL and loadFile: a window\'s page is open, a view\'s first load opens it, and baseURLForDataURL is a base and an Origin only', () => {
    for (const api of ['webContents.loadURL', 'webContents.loadFile']) {
      const { note, report } = row('instance', api)
      expect(report, api).toBe('loads the pages the build lists')
      expect(note, api).toContain('Of the options only `baseURLForDataURL` is read')
      expect(note, api).toContain('A page of a `data:` address has an origin of its own, as in Electron')
      expect(note, api).toContain('`loadFile` of a view takes a listed page')
    }
  })

  it('debugger.sendCommand: of the override only its width and height apply', () => {
    const { note, report } = row('instance', 'webContents.debugger.sendCommand')
    expect(report).toBe('only the commands a page can carry out')
    expect(note).toContain('on a view\'s page only, `Emulation.setDeviceMetricsOverride` (`width` and `height` only)')
  })

  it('the webRequest hooks and the user agent: a view\'s about:blank or data: page is among the requests, in the view\'s session', () => {
    for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) {
      expect(row('instance', `session.webRequest.${name}`).note, name).toContain('So are those of a view in it: its `about:blank` or `data:` page')
    }
    for (const name of ['getUserAgent', 'setUserAgent']) {
      expect(row('instance', `session.${name}`).note, name).toContain('`about:blank` or `data:` page in it is among those requests')
    }
  })

  it('executeJavaScript: a view\'s page is a realm of its own, not the preload\'s world', () => {
    const { note, report } = row('instance', 'webContents.executeJavaScript')
    expect(report).toBe('a window\'s one world; a view\'s page has a world of its own')
    expect(note).toContain('A view\'s `about:blank` or `data:` page is a realm of its own, with no preload and no Node')
  })
})

const pages: HeldPage[] = []
const servers: Served[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

/** A loopback server that answers `hello`, and lets any origin read it and send `X-Page`. */
async function open (): Promise<Served> {
  const made = await serve((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-page' })
    response.end('hello')
  })
  servers.push(made)
  return made
}

/** A page a build fitted at `http://site.test` whose runtime carries the shim's `http` with `hosts` granted. */
async function tab (hosts: readonly Served[]): Promise<{ held: HeldPage, electron: ElectronModule }> {
  const held = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  Object.assign(held.global, { orivon: pageOrivon(), reportError: () => {} })
  openIsolatedFrames(held, pages)
  const runtime = startFittedRuntime(held)
  const { layer } = grantedHttp(hosts.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https }
  Object.assign(held.global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { held, electron: runtime.require('electron') as ElectronModule }
}

const PAGE = 'data:text/html,<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>'

describe('what the rows of a view say, run', () => {
  it('reads only session, partition, webSecurity, offscreen, javascript, nodeIntegration and sandbox of a view\'s webPreferences', async () => {
    const { electron } = await tab([])
    const read = new Set<string>()
    const preferences = new Proxy({
      session: electron.session.fromPartition('worker'), offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false, webSecurity: true, preload: '/x.js'
    }, { get: (target, key, receiver) => { if (typeof key === 'string') read.add(key); return Reflect.get(target, key, receiver) } })
    const view = new electron.WebContentsView({ webPreferences: preferences })
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: 'https://www.example.com/' })
    await view.webContents.executeJavaScript('1')
    view.setBounds({ x: 0, y: 0, width: 300, height: 200 })
    view.webContents.close()
    expect([...read].sort()).toEqual(['javascript', 'nodeIntegration', 'offscreen', 'partition', 'sandbox', 'session', 'webSecurity'])
  })

  it('sends a data: page\'s request with its own user agent, the Origin of the base, and none of the browser\'s own headers, as its hooks see it', async () => {
    const other = await open()
    const { held, electron } = await tab([other])
    const worker = electron.session.fromPartition('worker')
    worker.setUserAgent('Mozilla/5.0 Worker')
    const heard: Array<[string, string]> = []
    worker.webRequest.onBeforeSendHeaders((details: { url: string, resourceType: string }, callback: (answer: unknown) => void) => { heard.push([details.url, details.resourceType]); callback({}) })
    const view = new electron.WebContentsView({ webPreferences: { session: worker } })
    // A user agent given to the view's own webContents is kept, read back, and sent in place of the session's.
    view.webContents.setUserAgent('Mozilla/5.0 View')
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: 'https://www.example.com/' })
    await view.webContents.executeJavaScript(`fetch(${JSON.stringify(`${other.origin}/post`)}, { method: 'POST', body: '{}', headers: { 'X-Page': 'set' } }).then((answer) => answer.text())`)
    expect(view.webContents.getUserAgent()).toBe('Mozilla/5.0 View')
    // A header of the page's own is asked about first.
    expect(other.seen.map(({ method }) => method)).toEqual(['OPTIONS', 'POST'])
    const sent = other.seen[1]?.headers ?? {}
    expect(sent).toMatchObject({ 'user-agent': 'Mozilla/5.0 View', accept: '*/*', 'accept-encoding': 'identity', origin: 'https://www.example.com', 'x-page': 'set' })
    expect(Object.keys(sent).filter((name) => name === 'referer' || name === 'accept-language' || name.startsWith('sec-'))).toEqual([])
    expect(heard).toEqual([[`${other.origin}/post`, 'xhr'], [`${other.origin}/post`, 'xhr']])

    // A session with no user agent given sends the browser's own.
    const plain = new electron.WebContentsView()
    await plain.webContents.loadURL('about:blank')
    await plain.webContents.executeJavaScript(`fetch(${JSON.stringify(`${other.origin}/blank`)}).then((answer) => answer.text())`)
    expect(other.seen[2]?.headers['user-agent']).toBe(held.view.navigator.userAgent)
    expect(other.seen[2]?.headers.origin).toBe('null')
  })

  it('gives a data: page the base it was loaded with, and a page no preload world: what the tab defined is not there', async () => {
    const { held, electron } = await tab([])
    Object.assign(held.global, { definedByTheTab: 1 })
    const view = new electron.WebContentsView()
    await view.webContents.loadURL(PAGE, { baseURLForDataURL: 'https://www.example.com/watch' })
    await expect(view.webContents.executeJavaScript('[document.baseURI, typeof definedByTheTab, typeof require, typeof process]'))
      .resolves.toEqual(['https://www.example.com/watch', 'undefined', 'undefined', 'undefined'])
    expect((held.global as { definedByTheTab?: number }).definedByTheTab).toBe(1)
  })

  it('lays a view\'s page out at the width and height of setDeviceMetricsOverride and reads the screen and pixel ratio as before', async () => {
    const { held, electron } = await tab([])
    const view = new electron.WebContentsView()
    view.setBounds({ x: 0, y: 0, width: 300, height: 200 })
    await view.webContents.loadURL(PAGE)
    const screenOf = '[devicePixelRatio, screen.width, screen.height]'
    const before = await view.webContents.executeJavaScript(screenOf)
    view.webContents.debugger.attach()
    await view.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 1920, height: 1080, deviceScaleFactor: 3, mobile: true, screenWidth: 5000, screenHeight: 4000, positionX: 10, positionY: 10, screenOrientation: { type: 'portraitPrimary', angle: 90 }
    })
    const frame = held.document.querySelector(`iframe[${VIEW_MARK}="${String(view.webContents.id)}"]`) as HTMLIFrameElement
    expect([frame.style.getPropertyValue('width'), frame.style.getPropertyValue('height')]).toEqual(['1920px', '1080px'])
    await expect(view.webContents.executeJavaScript(screenOf)).resolves.toEqual(before)
  })
})
