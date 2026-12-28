// A frame keeps one `window` object from one document to the next, and nothing that was defined on it. So each document
// of a window is given what its session and its app give a page, as the first one was.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { emulatePage, enableEmulation } from '../net-emulation.js'
import { openToOtherOrigins, isOpened, type OtherOriginsDeps } from '../other-origins.js'
import { createPageRequests } from '../page-requests.js'
import { installProxyPage } from '../proxy-page.js'
import { openToSchemes } from '../scheme-fetch.js'
import { createSession } from '../session.js'
import { createSessionPages, type SessionContents } from '../session-pages.js'
import type { RealmGlobal } from '../seams.js'
import { watchDrags } from '../start-drag.js'
import { fakeDatabases, fakeStorage } from './support/fake-storage.js'
import { testProxy } from './support/proxied-session.js'
import { sameWindow } from './support/same-window.js'

const HREF = 'https://app.example/index.html'

/** A document's global, as much of it as these parts touch. */
function loaded (storage: Storage = fakeStorage()) {
  const beacons: string[] = []
  const own = async (): Promise<Response> => new Response('browser')
  class Document {
    baseURI = HREF
    get cookie (): string { return '' }
    set cookie (_: string) {}
  }
  const global: Record<string, any> = {
    fetch: own,
    location: new URL(HREF),
    document: new Document(),
    navigator: { sendBeacon: (url: unknown) => { beacons.push(String(url)); return true } },
    localStorage: storage,
    sessionStorage: fakeStorage(),
    indexedDB: fakeDatabases(),
    addEventListener: () => {}
  }
  return { global, own, beacons }
}

const deps: OtherOriginsDeps = { node: () => undefined, cookies: () => undefined, userAgent: () => '', warn: () => {} }

describe('the next document of a window', () => {
  it('has its fetch opened to other origins again', () => {
    const first = loaded()
    const frame = sameWindow(first.global)
    openToOtherOrigins(frame.window as never, deps)
    expect(frame.window['fetch']).not.toBe(first.own)

    const second = loaded()
    frame.load(second.global)
    expect(isOpened(frame.window)).toBe(false)
    openToOtherOrigins(frame.window as never, deps)
    expect(isOpened(frame.window)).toBe(true)
    expect(second.global['fetch']).not.toBe(second.own)
  })

  it('is opened once, however often it is asked', () => {
    const only = loaded()
    openToOtherOrigins(only.global as never, deps)
    const wrapped = only.global['fetch']
    openToOtherOrigins(only.global as never, deps)
    expect(only.global['fetch']).toBe(wrapped)
  })

  it('has its fetch answer the schemes the app serves', async () => {
    const table = { handles: (url: URL) => url.protocol === 'app:', serve: async () => new Response('from the app') }
    const frame = sameWindow(loaded().global)
    openToSchemes(frame.window as never, table as never)
    frame.load(loaded().global)
    openToSchemes(frame.window as never, table as never)
    await expect((await frame.window['fetch']('app://x/y')).text()).resolves.toBe('from the app')
  })

  it('sends a beacon through the session\'s proxy', () => {
    const sent: string[] = []
    const proxy = testProxy()
    const given = { route: () => proxy, send: async (url: URL) => { sent.push(url.href) }, warn: () => {} }
    const frame = sameWindow(loaded().global)
    installProxyPage(frame.window as never, given)
    const second = loaded()
    frame.load(second.global)
    installProxyPage(frame.window as never, given)
    frame.window['navigator'].sendBeacon('https://far.invalid/b')
    expect([sent, second.beacons]).toEqual([['https://far.invalid/b'], []])
  })

  it('is wrapped for the requests the app hears, and listed once', () => {
    const page = (): Record<string, any> => {
      const window = new Window({ url: HREF })
      return Object.assign(window as unknown as Record<string, any>, { fetch: async () => new Response('browser') })
    }
    const tab = page()
    const frame = sameWindow(page())
    let asked = 0
    const pages = createPageRequests({
      schemes: () => undefined,
      tab: () => ({ realm: tab as unknown as RealmGlobal, contents: { id: 1 } }),
      network: () => {
        asked++
        return { hooks: () => undefined, deps: { node: () => undefined, cookies: () => undefined, userAgent: () => '', warn: () => {} } }
      }
    })
    pages.arm()
    const contents = { id: 2 }
    pages.add(frame.window as unknown as RealmGlobal, contents)
    const second = page()
    const own = second['fetch']
    const setAttribute = second['Element'].prototype.setAttribute
    frame.load(second)
    pages.add(frame.window as unknown as RealmGlobal, contents)
    expect(second['fetch']).not.toBe(own)
    expect(second['Element'].prototype.setAttribute).not.toBe(setAttribute)
    asked = 0
    pages.arm()
    expect(asked).toBe(2)
  })

  it('has its drags watched again', () => {
    const heard = (): { global: object, types: string[] } => {
      const types: string[] = []
      return { global: { addEventListener: (type: string) => { types.push(type) } }, types }
    }
    const frame = sameWindow(heard().global)
    watchDrags(frame.window)
    const second = heard()
    frame.load(second.global)
    watchDrags(frame.window)
    watchDrags(frame.window)
    expect(second.types.filter((type) => type === 'dragend')).toHaveLength(1)
  })

  it('meets the session\'s network emulation', async () => {
    const session = {}
    const frame = sameWindow(loaded().global)
    emulatePage(frame.window, () => session)
    enableEmulation(session, { offline: true })
    const second = loaded()
    frame.load(second.global)
    emulatePage(frame.window, () => session)
    await expect(frame.window['fetch']()).rejects.toThrow('Failed to fetch')
  })

  it('has its window\'s partition and its own fetch, as the first had', async () => {
    const origin = fakeStorage({ saved: 'default' })
    const tab = loaded(origin)
    const pages = createSessionPages({
      tab: () => ({ realm: tab.global, contents: tabContents }),
      defaultSession: () => session.defaultSession,
      fs: () => undefined,
      downloads: () => '/orivon/app/Downloads',
      report: (error) => { throw error },
      token: () => 'run'
    })
    const session = createSession({ userAgent: () => '', fetchOf: () => async () => new Response(''), protocol: () => ({}), pages: () => pages, ownOrigin: () => 'https://app.example' })
    const tabContents: SessionContents = { id: 1, session: session.defaultSession }
    const work: SessionContents = { id: 2, session: session.fromPartition('persist:work') }
    pages.add(tab.global, tabContents)

    const frame = sameWindow(loaded(origin).global)
    pages.add(frame.window, work)
    frame.window['localStorage'].setItem('saved', 'work')

    const second = loaded(origin)
    frame.load(second.global)
    pages.add(frame.window, work)
    expect([frame.window['localStorage'].getItem('saved'), origin.getItem('saved')]).toEqual(['work', 'default'])
  })
})
