// What a page gets from its window's session: a partition's storage and the tab's plain names, `document.cookie` over
// the session's store, `will-download` for its download links, and the permission handlers.

import { describe, expect, it } from 'vitest'
import { createSession } from '../session.js'
import { createSessionPages, type SessionContents } from '../session-pages.js'
import { fakeDatabases, fakeStorage } from './support/fake-storage.js'
import { proxyOn } from './support/proxied-session.js'

const HREF = 'https://app.example/index.html'

/** A page's realm, as much of it as the session's parts touch; `cookie` is the browser's own store. */
function fakePage (storage: Storage, cookie = '') {
  const jar = new Map(cookie === '' ? [] : cookie.split('; ').map((pair) => [pair.split('=')[0]!, pair]))
  class Document {
    baseURI = HREF
    get cookie (): string { return [...jar.values()].join('; ') }
    set cookie (line: string) {
      const [pair = '', ...attributes] = line.split(';')
      const name = pair.split('=')[0]!
      if (attributes.some((attribute) => attribute.includes('1970'))) jar.delete(name)
      else jar.set(name, pair)
    }
  }
  const listeners: Array<(event: object) => void> = []
  class Anchor extends EventTarget {
    isConnected = false
    href = ''
    attributes: Record<string, string> = {}
    hasAttribute (name: string): boolean { return name in this.attributes }
    getAttribute (name: string): string | null { return this.attributes[name] ?? null }
    click (): void { this.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { button: 0 })) }
  }
  const realm: Record<string, any> = {
    localStorage: storage,
    sessionStorage: fakeStorage(),
    indexedDB: fakeDatabases(),
    location: new URL(HREF),
    document: new Document(),
    navigator: {},
    HTMLAnchorElement: Anchor,
    fetch: async () => new Response('file', { headers: { 'content-type': 'text/plain' } }),
    addEventListener: (type: string, run: (event: object) => void) => { if (type === 'click') listeners.push(run) }
  }
  return { realm, listeners, Anchor, native: () => [...jar.values()].join('; ') }
}

function setUp (files = new Map<string, string>()) {
  const tab = fakePage(fakeStorage({ saved: 'before' }), 'old=1')
  const written: string[] = []
  const pages = createSessionPages({
    tab: () => ({ realm: tab.realm, contents: tabContents }),
    defaultSession: () => session.defaultSession,
    fs: () => undefined,
    downloads: () => '/orivon/app/Downloads',
    report: (error) => { throw error },
    token: () => 'run'
  })
  const session = createSession({
    userAgent: () => '',
    fetchOf: () => async () => new Response(''),
    protocol: () => ({}),
    pages: () => pages,
    ownOrigin: () => 'https://app.example',
    storage: (folder) => ({ load: async () => files.get(folder), save: async (text) => { written.push(folder); files.set(folder, text) } })
  })
  const contents = (id: number, partition?: string): SessionContents =>
    ({ id, session: partition === undefined ? session.defaultSession : session.fromPartition(partition) })
  const tabContents = contents(1)
  return { session, pages, tab, contents, tabContents, written }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

describe('a page\'s storage, by its window\'s session', () => {
  it('the tab keeps the plain names, whichever partition it is, so what was written before is still read', () => {
    const { session, pages, tab } = setUp()
    pages.add(tab.realm, { id: 1, session: session.defaultSession })
    expect(tab.realm.localStorage.getItem('saved')).toBe('before')

    const other = setUp()
    Object.assign(other.tabContents, { session: other.session.fromPartition('persist:main') })
    other.pages.add(other.tab.realm, other.tabContents)
    expect(other.tab.realm.localStorage.getItem('saved')).toBe('before')
  })

  it('a window in another partition has its own, which clearStorageData of that session empties and no other', async () => {
    const { session, pages, tab, contents, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    const origin = tab.realm.localStorage as Storage
    const second = fakePage(origin)
    pages.add(second.realm, contents(2, 'persist:work'))
    expect(second.realm.localStorage.getItem('saved')).toBeNull()
    second.realm.localStorage.setItem('saved', 'work')
    expect([origin.getItem('saved'), second.realm.localStorage.getItem('saved')]).toEqual(['before', 'work'])
    await session.fromPartition('persist:work').clearStorageData()
    expect([origin.getItem('saved'), second.realm.localStorage.getItem('saved')]).toEqual(['before', null])
    second.realm.localStorage.setItem('saved', 'again')
    await session.defaultSession.clearStorageData()
    expect([origin.getItem('saved'), second.realm.localStorage.getItem('saved'), tab.native()]).toEqual([null, 'again', ''])
  })

  it('clearData names what it clears, and an origin that is not the site\'s names no storage', async () => {
    const { session, pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    await session.defaultSession.clearData({ dataTypes: ['cookies', 'cache'] })
    await session.defaultSession.clearData({ origins: ['https://elsewhere.example'] })
    expect(tab.realm.localStorage.getItem('saved')).toBe('before')
    await session.defaultSession.clearData({ origins: ['https://app.example'], dataTypes: ['localStorage'] })
    expect(tab.realm.localStorage.getItem('saved')).toBeNull()
  })
})

describe('which session has the plain names, from one run to the next', () => {
  /** One start of the app over the browser's storage: its windows in the sessions named, the first of them the tab. */
  function start (storage: Storage, ...partitions: Array<string | undefined>): { session: ReturnType<typeof setUp>['session'], pages: Storage[] } {
    const { session, pages, tab, contents, tabContents } = setUp()
    Object.assign(tab.realm, { localStorage: storage })
    Object.assign(tabContents, { session: contents(1, partitions[0]).session })
    pages.add(tab.realm, tabContents)
    const others = partitions.slice(1).map((partition, at) => {
      const page = fakePage(storage)
      pages.add(page.realm, contents(at + 2, partition))
      return page.realm
    })
    return { session, pages: [tab.realm, ...others].map((realm) => realm.localStorage as Storage) }
  }

  it('a persist: partition reads what it wrote whichever window is made first', async () => {
    const storage = fakeStorage()
    const first = start(storage, undefined, 'persist:main')
    first.pages[0]!.setItem('who', 'sign-in')
    first.pages[1]!.setItem('who', 'main')
    const next = start(storage, 'persist:main', undefined)
    expect([next.pages[0]!.getItem('who'), next.pages[1]!.getItem('who')]).toEqual(['main', 'sign-in'])
    await next.session.fromPartition('persist:main').clearStorageData()
    expect([next.pages[0]!.getItem('who'), next.pages[1]!.getItem('who')]).toEqual([null, 'sign-in'])
  })

  it('a partition that had the plain names keeps them, and the default session does not empty them as its own', async () => {
    const storage = fakeStorage()
    start(storage, 'persist:main').pages[0]!.setItem('who', 'main')
    const next = start(storage, undefined, 'persist:main')
    expect([next.pages[0]!.getItem('who'), next.pages[1]!.getItem('who')]).toEqual(['main', 'main'])
    await next.session.defaultSession.clearStorageData()
    expect(next.pages[1]!.getItem('who')).toBe('main')
  })

  it('data kept before anything was written down goes to the session that is first now, and stays its', () => {
    const storage = fakeStorage({ who: 'before' })
    expect(start(storage, 'persist:main').pages[0]!.getItem('who')).toBe('before')
    expect(start(storage, undefined, 'persist:main').pages[1]!.getItem('who')).toBe('before')
  })

  it('a first window in a partition kept in memory starts empty, and leaves the plain names to the default session', async () => {
    const storage = fakeStorage({ who: 'before' })
    const run = start(storage, 'work', undefined)
    expect([run.pages[0]!.getItem('who'), run.pages[1]!.getItem('who')]).toEqual([null, 'before'])
    run.pages[0]!.setItem('who', 'work')
    await run.session.fromPartition('work').clearStorageData()
    expect([run.pages[0]!.getItem('who'), run.pages[1]!.getItem('who')]).toEqual([null, 'before'])
    await run.session.defaultSession.clearStorageData()
    expect(run.pages[1]!.getItem('who')).toBeNull()
  })

  it('an app with the default session alone has nothing written down', () => {
    const storage = fakeStorage()
    start(storage, undefined, undefined)
    expect(storage.length).toBe(0)
  })
})

describe('document.cookie', () => {
  it('reads the browser\'s cookies and the store\'s, httpOnly hidden, and a write is kept in both', async () => {
    const { session, pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    await session.defaultSession.cookies.set({ url: HREF, name: 'main', value: '2' })
    await session.defaultSession.cookies.set({ url: HREF, name: 'secret', value: '3', httpOnly: true })
    expect(tab.realm.document.cookie).toBe('old=1; main=2')
    tab.realm.document.cookie = 'page=4'
    tab.realm.document.cookie = 'secret=taken'
    expect(tab.realm.document.cookie).toContain('page=4')
    await expect(session.defaultSession.cookies.get({ url: HREF, name: 'page' })).resolves.toMatchObject([{ value: '4' }])
    await expect(session.defaultSession.cookies.get({ url: HREF, name: 'secret' })).resolves.toMatchObject([{ value: '3', httpOnly: true }])
  })

  it('a cookie the app takes out of the store is taken out of the browser too', async () => {
    const { session, pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    tab.realm.document.cookie = 'token=1'
    await session.defaultSession.cookies.remove(HREF, 'token')
    expect([tab.native(), tab.realm.document.cookie]).toEqual(['old=1', 'old=1'])
  })

  it('another partition reads and writes its own store alone, kept for the next run where it is persistent', async () => {
    const files = new Map<string, string>()
    const first = setUp(files)
    first.pages.add(first.tab.realm, first.tabContents)
    const page = fakePage(fakeStorage(), 'old=1')
    first.pages.add(page.realm, first.contents(2, 'persist:work'))
    expect(page.realm.document.cookie).toBe('')
    page.realm.document.cookie = 'mine=1; max-age=3600'
    expect([page.realm.document.cookie, page.native()]).toEqual(['mine=1', 'old=1'])
    await settle()
    const next = createSession({ userAgent: () => '', fetchOf: () => async () => new Response(''), protocol: () => ({}), storage: (folder) => ({ load: async () => files.get(folder), save: async () => {} }) })
    await expect(next.fromPartition('persist:work').cookies.get({})).resolves.toMatchObject([{ name: 'mine' }])
  })
})

describe('will-download', () => {
  const link = (page: ReturnType<typeof fakePage>, name: string) => Object.assign(new page.Anchor(), { href: 'https://app.example/files/a.txt', attributes: { download: name } })

  it('with no listener leaves a download link to the browser', () => {
    const { pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    let prevented = false
    const anchor = link(tab, 'a.txt')
    anchor.addEventListener('click', (event) => { queueMicrotask(() => { prevented = event.defaultPrevented }) })
    anchor.click()
    expect(prevented).toBe(false)
  })

  it('fires with the item and the page\'s webContents for a link clicked outside the document, and reads it to done', async () => {
    const { session, pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    const seen: unknown[] = []
    const done = new Promise<void>((resolve) => {
      session.defaultSession.on('will-download', (_event, item: any, contents) => {
        seen.push(item.getFilename(), item.getMimeType(), item.getURL(), contents === tabContents)
        item.on('updated', (_e: unknown, state: string) => { seen.push(state, item.getReceivedBytes()) })
        item.once('done', (_e: unknown, state: string) => { seen.push(state, item.getState()); resolve() })
      })
    })
    // Handing the finished file to the browser needs a document that makes links.
    const handed: string[] = []
    Object.assign(tab.realm.document, { createElement: () => Object.assign(new tab.Anchor(), { click () { handed.push((this as any).download) } }) })
    link(tab, 'named.txt').click()
    await done
    expect(seen).toEqual(['named.txt', 'text/plain', 'https://app.example/files/a.txt', true, 'progressing', 4, 'completed', 'completed'])
    expect(handed).toEqual(['named.txt'])
  })

  it('preventDefault stops it, and downloadURL of a session asks the same listeners', async () => {
    const { session, pages, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    const asked: string[] = []
    session.defaultSession.on('will-download', (event: any, item: any) => {
      asked.push(item.getFilename())
      item.once('done', () => { asked.push('done') })
      event.preventDefault()
    })
    session.defaultSession.downloadURL('data:text/plain,hi')
    await settle()
    expect(asked).toEqual(['download.txt', 'done'])
  })
})

describe('permission handlers', () => {
  it('a handler that says no refuses before the browser is asked; one that says yes goes on to it', async () => {
    const { session, pages, tab, tabContents } = setUp()
    const asked: string[] = []
    Object.assign(tab.realm, {
      navigator: { mediaDevices: { getUserMedia: async () => 'stream' }, permissions: { query: async () => ({ state: 'prompt' }) } },
      Notification: { requestPermission: async () => 'granted' }
    })
    pages.add(tab.realm, tabContents)
    session.defaultSession.setPermissionRequestHandler((contents: unknown, permission: string, callback: (yes: boolean) => void) => {
      asked.push(`${permission} ${String(contents === tabContents)}`)
      callback(permission === 'media')
    })
    session.defaultSession.setPermissionCheckHandler((_contents: unknown, permission: string) => permission !== 'geolocation')
    await expect(tab.realm.navigator.mediaDevices.getUserMedia({ audio: true })).resolves.toBe('stream')
    await expect(tab.realm.Notification.requestPermission()).resolves.toBe('denied')
    await expect(tab.realm.navigator.permissions.query({ name: 'geolocation' })).resolves.toMatchObject({ state: 'denied' })
    await expect(tab.realm.navigator.permissions.query({ name: 'camera' })).resolves.toMatchObject({ state: 'prompt' })
    expect(asked).toEqual(['media true', 'notifications true'])
    session.defaultSession.setPermissionRequestHandler(null)
    await expect(tab.realm.Notification.requestPermission()).resolves.toBe('granted')
  })
})

describe('full screen under a permission handler', () => {
  it('is asked of the element it was called on, while a handler is set and after it is taken off', async () => {
    const { session, pages, tab, tabContents } = setUp()
    class Element {
      async requestFullscreen (this: unknown): Promise<unknown> {
        if (!(this instanceof Element)) throw new TypeError('Illegal invocation')
        return this
      }
    }
    Object.assign(tab.realm, { Element })
    pages.add(tab.realm, tabContents)
    const video = new Element()
    let allowed = true
    session.defaultSession.setPermissionRequestHandler((_contents: unknown, _permission: string, callback: (yes: boolean) => void) => { callback(allowed) })
    await expect(video.requestFullscreen()).resolves.toBe(video)
    allowed = false
    await expect(video.requestFullscreen()).rejects.toMatchObject({ name: 'NotAllowedError' })
    session.defaultSession.setPermissionRequestHandler(null)
    await expect(video.requestFullscreen()).resolves.toBe(video)
    session.defaultSession.setPermissionCheckHandler(() => true)
    await expect(video.requestFullscreen()).resolves.toBe(video)
  })
})

describe('setProxy and the caches', () => {
  it('direct and system resolve, a proxy rejects, and each clear of a cache resolves', async () => {
    const { session } = setUp()
    const own = session.defaultSession
    await expect(Promise.all([own.setProxy(), own.setProxy({}), own.setProxy({ mode: 'direct' }), own.setProxy({ mode: 'system' }), own.setProxy({ proxyRules: 'direct://' }),
      own.clearCache(), own.clearAuthCache(), own.clearHostResolverCache(), own.clearCodeCaches(), own.forceReloadProxyConfig()])).resolves.toHaveLength(10)
    for (const config of [{ proxyRules: 'http://127.0.0.1:8080' }, { pacScript: 'http://a/p.pac' }, { mode: 'auto_detect' }]) {
      await expect(own.setProxy(config)).rejects.toThrow('session.setProxy')
    }
  })

  it('fromPath answers one persistent session for a folder and refuses what Electron refuses', () => {
    const { session } = setUp()
    const made = session.fromPath('/data/one/')
    expect([session.fromPath('/data//x/../one'), made === session.defaultSession, made.isPersistent(), made.getStoragePath()]).toEqual([made, false, true, '/data/one'])
    expect(() => session.fromPath('')).toThrow('empty path')
    expect(() => session.fromPath('data')).toThrow('absolute path')
  })
})

describe('the tab\'s listings once the app has a partition', () => {
  const work = `orivon-partition/p/work/`

  it('leaves its storage as the browser gave it while the origin holds no partition', async () => {
    const { session, pages, tab } = setUp()
    const native = [tab.realm.localStorage, tab.realm.indexedDB.databases]
    pages.add(tab.realm, { id: 1, session: session.defaultSession })
    await settle()
    expect([tab.realm.localStorage, tab.realm.indexedDB.databases]).toEqual(native)
  })

  it('shows the plain names alone, and clear leaves the partitions\' keys, also through a reference taken before', async () => {
    const { session, pages, tab, contents } = setUp()
    const real = tab.realm.localStorage as Storage
    pages.add(tab.realm, { id: 1, session: session.defaultSession })
    const taken = tab.realm.localStorage as Storage
    real.setItem(`${work}theirs`, '2')
    real.setItem(`${work}other`, '3')
    pages.add(fakePage(real).realm, contents(2, 'persist:work'))
    const shown = tab.realm.localStorage as Storage
    expect([shown.length, Object.keys(shown), shown.key(0), shown.key(1)]).toEqual([1, ['saved'], 'saved', null])
    taken.clear()
    expect([taken.getItem('saved'), taken.getItem(`${work}theirs`)]).toEqual([null, '2'])
    shown.setItem('again', '1')
    shown.clear()
    expect([shown.length, real.getItem(`${work}other`)]).toEqual([0, '3'])
  })

  it('hides what an earlier run left from the start, a database alone too', async () => {
    const stored = setUp()
    ;(stored.tab.realm.localStorage as Storage).setItem(`${work}k`, 'v')
    stored.pages.add(stored.tab.realm, { id: 1, session: stored.session.defaultSession })
    expect(Object.keys(stored.tab.realm.localStorage)).toEqual(['saved'])

    const database = setUp()
    database.tab.realm.indexedDB = fakeDatabases(['mine', `${work}db`])
    database.pages.add(database.tab.realm, { id: 1, session: database.session.defaultSession })
    await settle()
    await expect((database.tab.realm.indexedDB as IDBFactory).databases()).resolves.toMatchObject([{ name: 'mine' }])
    await database.pages.clear(database.session.fromPartition('persist:work'), ['indexdb'], false)
    expect([...(database.tab.realm.indexedDB as unknown as { names: Set<string> }).names]).toEqual(['mine'])
  })
})

describe('a frame of a window\'s page', () => {
  /** `page` with one frame showing `inner`, as `inEveryFrame` reads a frame. */
  const framing = (page: ReturnType<typeof fakePage>, inner: ReturnType<typeof fakePage>, src = 'inner.html'): void => {
    const frame = { contentWindow: inner.realm, contentDocument: inner.realm.document, getAttribute: () => src, hasAttribute: () => false }
    Object.assign(page.realm.document, { querySelectorAll: () => [frame] })
    Object.assign(inner.realm.document, { querySelectorAll: () => [] })
  }

  it('has the storage and the cookies of the window\'s session, not the default one\'s', async () => {
    const { session, pages, tab, contents, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    const origin = tab.realm.localStorage as Storage
    const window = fakePage(origin)
    const inner = fakePage(origin)
    framing(window, inner)
    pages.add(window.realm, contents(2, 'persist:work'))
    expect(inner.realm.localStorage.getItem('saved')).toBeNull()
    inner.realm.localStorage.setItem('inner', '1')
    expect([origin.getItem('inner'), window.realm.localStorage.getItem('inner')]).toEqual([null, '1'])
    await session.fromPartition('persist:work').cookies.set({ url: HREF, name: 'mine', value: '2' })
    await settle()
    expect(inner.realm.document.cookie).toBe('mine=2')
  })

  it('leaves the empty document a frame holds before its own arrives', () => {
    const { pages, contents, tab, tabContents } = setUp()
    pages.add(tab.realm, tabContents)
    const origin = tab.realm.localStorage as Storage
    const window = fakePage(origin)
    const blank = fakePage(origin)
    blank.realm.location = new URL('about:blank')
    framing(window, blank)
    pages.add(window.realm, contents(2, 'persist:work'))
    expect(blank.realm.localStorage).toBe(origin)
  })
})

describe('a download link to another site, in a session with a proxy', () => {
  const href = 'https://other.test/a.txt'
  /** Clicks `href` outside the document and in it; answers what was kept from the browser. */
  function clicked (proxied: boolean, address = href): { outside: boolean, within: boolean, fetched: string[] } {
    const { session, pages, tab, tabContents } = setUp()
    const fetched: string[] = []
    tab.realm.fetch = async (given: unknown) => { fetched.push(String((given as { url?: string }).url ?? given)); return new Response('file') }
    pages.add(tab.realm, tabContents)
    // Handing a finished file to the browser needs a document that makes links.
    Object.assign(tab.realm.document, { createElement: () => Object.assign(new tab.Anchor(), { click () {} }) })
    if (proxied) proxyOn(session.defaultSession)
    const link = (): InstanceType<typeof tab.Anchor> => Object.assign(new tab.Anchor(), { href: address, attributes: { download: 'a.txt' } })
    let outside = false
    const anchor = link()
    anchor.addEventListener('click', (event) => { queueMicrotask(() => { outside = event.defaultPrevented }) })
    anchor.click()
    let within = false
    const inDocument = link()
    for (const run of tab.listeners) run({ defaultPrevented: false, button: 0, target: { closest: () => inDocument }, preventDefault: () => { within = true } })
    return { get outside () { return outside }, get within () { return within }, fetched }
  }

  it('is kept from the browser, clicked in the document or out of it', async () => {
    const answer = clicked(true)
    await settle()
    expect([answer.outside, answer.within]).toEqual([true, true])
  })

  it('is left to the browser with no proxy, and so is a link of the site\'s own with one', async () => {
    for (const answer of [clicked(false), clicked(true, 'https://app.example/files/a.txt')]) {
      await settle()
      expect([answer.outside, answer.within, answer.fetched]).toEqual([false, false, []])
    }
  })
})
