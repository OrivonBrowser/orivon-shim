// The elements a `session.webRequest` listener hears are loaded by the shim's client, which sends the cookies of the
// session and keeps what an answer sets, as for every other request it sends.

import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (each) => { await each.close() })) })

describe('an element of another origin that a webRequest listener hears', () => {
  it.each(['img', 'script'])('an %s is sent the session\'s cookies, and its Set-Cookie is kept', async (tag) => {
    const server = await serve((_, response) => { response.writeHead(200, { 'content-type': 'image/png', 'set-cookie': 'answered=yes' }); response.end('bytes') })
    servers.push(server)
    const window = new Window({ url: 'http://site.test/', settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
    const members = ['document', 'Element', 'MutationObserver', 'Event', 'HTMLImageElement', 'HTMLScriptElement', 'Node', 'Document', 'ShadowRoot'] as const
    const { electron, global } = realPage({
      ...Object.fromEntries(members.map((name) => [name, (window as unknown as Record<string, unknown>)[name]])),
      URL: class extends URL {
        static override createObjectURL (): string { return 'blob:http://site.test/1' }
        static override revokeObjectURL (): void {}
      },
      location: new URL('http://site.test/index.html') as unknown as Location,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      setTimeout: window.setTimeout.bind(window)
    } as Partial<RealmGlobal>)
    const { layer } = grantedHttp([`127.0.0.1:${String(server.port)}`])
    Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => ({ http: layer.http, https: layer.https, buffer: { Buffer } } as Record<string, unknown>)[specifier] } } })
    const session = electron.session.defaultSession
    await session.cookies.set({ url: server.origin, name: 'mine', value: '1' })
    session.webRequest.onBeforeRequest((_: unknown, callback: (answer: object) => void) => { callback({}) })
    const document = window.document as unknown as Document
    const element = document.createElement(tag) as HTMLImageElement
    element.src = `${server.origin}/a`
    document.body.append(element)
    await vi.waitFor(() => { expect(server.seen).toHaveLength(1) })
    expect(server.seen[0]!.headers.cookie).toBe('mine=1')
    await vi.waitFor(async () => { expect((await session.cookies.get({ name: 'answered' })).map((cookie: { value: string }) => cookie.value)).toEqual(['yes']) })
  })
})
