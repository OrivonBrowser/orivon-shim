// What a page of a session with a proxy does with what the browser would send itself: nothing goes around the proxy.
// A route that takes every address of `far.invalid` stands for the session's; a happy-dom window for the page.

import { Window } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import { otherOriginXhr, type XhrDeps } from '../other-origins-xhr.js'
import { installSocketHooks, type SocketHooksDeps } from '../socket-hooks.js'
import { createPageRequests } from '../page-requests.js'
import { installProxyPage, proxyRefusal, type ProxyPageRealm } from '../proxy-page.js'
import { createProxyRoute, type ProxyRoute } from '../proxy-route.js'
import { readProxyConfig } from '../proxy-rules.js'
import type { RealmGlobal } from '../seams.js'

const route = (): ProxyRoute => createProxyRoute(readProxyConfig({ proxyRules: '127.0.0.1:9' }), {
  layer: () => undefined, home: () => 'http://site.test', userAgent: () => 'agent/1', login: async () => undefined
})
const PROXY = Symbol.for('orivon.electron.sessionProxy')
const sessionWith = (proxy: ProxyRoute): object => ({ [PROXY]: { route: () => proxy } })
const settle = async (): Promise<void> => { for (let at = 0; at < 5; at++) await new Promise<void>((resolve) => { setTimeout(resolve, 0) }) }

const socketDeps = (proxy: ProxyRoute | undefined, node: () => unknown = () => undefined): SocketHooksDeps =>
  ({ hooks: () => undefined, contents: { id: 1 }, origin: 'http://site.test', network: { proxy: () => proxy, node } as never })

function pageRealm (): ProxyPageRealm & { WebSocket: new (url: string, protocols?: string) => object } & { readonly made: string[], readonly beacons: string[] } {
  const made: string[] = []
  const beacons: string[] = []
  class Browsers { constructor (url: unknown) { made.push(String(url)) } }
  return {
    made,
    beacons,
    WebSocket: class WebSocket extends Browsers {},
    EventSource: class EventSource extends Browsers {},
    navigator: { sendBeacon: (url: unknown) => { beacons.push(String(url)); return true } },
    location: new URL('http://site.test/index.html')
  }
}

function install (realm: ProxyPageRealm, proxy: ProxyRoute | undefined, more: Partial<Parameters<typeof installProxyPage>[1]> = {}): { warnings: string[], sent: string[] } {
  const warnings: string[] = []
  const sent: string[] = []
  installSocketHooks(realm, socketDeps(proxy))
  installProxyPage(realm, {
    route: () => proxy,
    send: async (url) => { sent.push(url.href) },
    warn: (message) => { warnings.push(message) },
    ...more
  })
  return { warnings, sent }
}

describe('a page of a session with a proxy', () => {
  it('fails a WebTransport to an address the proxy takes, and leaves every other to the browser', async () => {
    const made: string[] = []
    const realm = { ...pageRealm(), WebTransport: class { constructor (url: unknown) { made.push(String(url)) } } as never }
    const { warnings } = install(realm, route())
    const Transport = realm.WebTransport as unknown as new (url: string) => { ready: Promise<unknown>, closed: Promise<unknown>, close: () => void }
    const kept = new Transport('https://localhost:1/')
    const refused = new Transport('https://far.invalid/session')
    await expect(refused.ready).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    await expect(refused.closed).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    refused.close()
    expect([made, kept !== undefined, warnings.length]).toEqual([['https://localhost:1/'], true, 1])
  })

  it('leaves every address the proxy does not take to the browser', () => {
    const realm = pageRealm()
    const { sent } = install(realm, route())
    new realm.WebSocket('ws://localhost:1/')
    new realm.EventSource('/events')
    realm.navigator.sendBeacon('/beacon')
    expect([realm.made, realm.beacons, sent]).toEqual([['ws://localhost:1/', '/events'], ['/beacon'], []])
  })

  it('with no proxy, sends nothing of its own', () => {
    const realm = pageRealm()
    install(realm, undefined)
    new realm.WebSocket('wss://far.invalid/')
    realm.navigator.sendBeacon('https://far.invalid/b')
    expect([realm.made, realm.beacons]).toEqual([['wss://far.invalid/'], ['https://far.invalid/b']])
  })

  it('fails a WebSocket it cannot carry rather than letting the browser open it', () => {
    const realm = pageRealm()
    install(realm, route())
    expect(() => new realm.WebSocket('wss://far.invalid/')).toThrow('net::ERR_PROXY_CONNECTION_FAILED')
    expect(realm.made).toEqual([])
  })

  it('fails an EventSource, saying so once, and sends a beacon through the client', async () => {
    const realm = pageRealm()
    const { warnings, sent } = install(realm, route())
    const source = new realm.EventSource('https://far.invalid/events') as { readyState: number, addEventListener: (type: string, listener: () => void) => void }
    new realm.EventSource('https://far.invalid/events')
    let failed = false
    source.addEventListener('error', () => { failed = true })
    await settle()
    expect([source.readyState, failed, warnings.length, realm.made]).toEqual([2, true, 1, []])
    expect(realm.navigator.sendBeacon('https://far.invalid/b', 'x')).toBe(true)
    await settle()
    expect([sent, realm.beacons]).toEqual([['https://far.invalid/b'], []])
  })

  it('refuses a synchronous XMLHttpRequest the proxy takes', () => {
    const opened: unknown[] = []
    class Native { open (...args: unknown[]): void { opened.push(args) } }
    const Xhr = otherOriginXhr(Native as never, {
      resolve: (address) => new URL(address, 'http://site.test/'),
      takes: () => true,
      refuses: (url) => url.hostname === 'far.invalid',
      send: async () => new Response(''),
      realm: { DOMException } as XhrDeps['realm']
    })
    expect(() => new Xhr().open('GET', 'https://far.invalid/', false)).toThrow('net::ERR_PROXY_CONNECTION_FAILED')
    expect(opened).toEqual([])
  })

  it('refuses a page of another site in a frame or a webview of the session, and no other', () => {
    const warnings: string[] = []
    const session = sessionWith(route())
    const warn = (message: string): void => { warnings.push(message) }
    expect(proxyRefusal(session, 'https://far.invalid/page', warn)?.message).toBe('ERR_PROXY_CONNECTION_FAILED (-130) loading \'https://far.invalid/page\'')
    expect(proxyRefusal(session, 'https://far.invalid/other', warn)).toBeDefined()
    expect([proxyRefusal(session, 'http://localhost/', warn), proxyRefusal({}, 'https://far.invalid/', warn)]).toEqual([undefined, undefined])
    expect(warnings).toHaveLength(1)
  })

  it('keeps a frame the page writes empty, and says once that what the page\'s file names went the ordinary way', async () => {
    const window = new Window({ url: 'http://site.test/', settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, handleDisabledFileLoadingAsSuccess: true } })
    window.document.body.innerHTML = '<img id="a" src="https://far.invalid/a.png"><img id="b" src="https://far.invalid/b.png">'
    const warnings: string[] = []
    const proxy = route()
    const realm = {
      document: window.document, location: new URL('http://site.test/'), Element: window.Element, MutationObserver: window.MutationObserver,
      Event: window.Event, URL, HTMLImageElement: window.HTMLImageElement, HTMLIFrameElement: window.HTMLIFrameElement,
      Node: window.Node, Document: window.Document, ShadowRoot: window.ShadowRoot
    } as unknown as RealmGlobal
    const pages = createPageRequests({
      schemes: () => undefined,
      tab: () => ({ realm, contents: { id: 1, session: sessionWith(proxy) } }),
      network: () => ({
        hooks: () => undefined,
        deps: { node: () => ({ http: {}, https: {} }) as never, cookies: () => undefined, userAgent: () => '', proxy: () => proxy, warn: (message) => { warnings.push(message) } }
      })
    })
    const console_ = vi.spyOn(console, 'warn').mockImplementation(() => {})
    pages.arm()
    const frame = window.document.createElement('iframe')
    const failed = vi.fn()
    frame.addEventListener('error', failed)
    window.document.body.appendChild(frame)
    frame.setAttribute('src', 'https://far.invalid/page')
    await settle()
    expect([frame.attributes.getNamedItem('src')?.value, failed.mock.calls.length > 0]).toEqual([undefined, true])
    expect(warnings.filter((message) => message.includes('before the shim can act'))).toHaveLength(1)
    console_.mockRestore()
  })
})
