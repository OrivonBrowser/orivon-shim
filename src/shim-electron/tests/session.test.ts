// `session`: one session, the tab's. What works is built here; what does nothing, rejects or throws comes from the rows.

import { describe, expect, it } from 'vitest'
import { createSession } from '../session.js'

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

const deps = (given: Partial<Parameters<typeof createSession>[0]> = {}): Parameters<typeof createSession>[0] => ({
  userAgent: () => 'Mozilla/5.0 Page/1.0',
  fetch: async () => { throw new Error('unused') },
  protocol: () => undefined,
  ...given
})

describe('session', () => {
  it('has one session: defaultSession, which fromPartition and fromPath answer whatever they are given', () => {
    const session = createSession(deps())
    expect(session.fromPartition('persist:other')).toBe(session.defaultSession)
    expect(session.fromPartition('in-memory', { cache: false })).toBe(session.defaultSession)
    expect(session.fromPath('/orivon/app/session')).toBe(session.defaultSession)
  })

  it('getUserAgent answers the page\'s user agent until setUserAgent is given another, then that one', () => {
    const { defaultSession } = createSession(deps())
    expect(defaultSession.getUserAgent()).toBe('Mozilla/5.0 Page/1.0')
    defaultSession.setUserAgent('Mozilla/5.0 Changed/2.0', 'en-US')
    expect(defaultSession.getUserAgent()).toBe('Mozilla/5.0 Changed/2.0')
  })

  it('fetch is the page\'s fetch, and protocol is the protocol module of the realm, read at each access', async () => {
    const asked: unknown[][] = []
    let protocol: unknown
    const { defaultSession } = createSession(deps({ fetch: async (...args) => { asked.push(args); return 'answer' as never }, protocol: () => protocol }))
    await expect(defaultSession.fetch('https://example.com/', { method: 'HEAD' })).resolves.toBe('answer')
    expect(asked).toEqual([['https://example.com/', { method: 'HEAD' }]])
    protocol = { handle: () => {} }
    expect(defaultSession.protocol).toBe(protocol)
  })

  it('the session is an emitter whose events never fire, and webRequest is an object to hang listeners on', () => {
    const { defaultSession } = createSession(deps())
    expect(defaultSession.on('will-download', () => { throw new Error('never') })).toBe(defaultSession)
    expect([defaultSession.listenerCount('will-download'), typeof defaultSession.webRequest]).toEqual([1, 'object'])
  })

  it('cookies is a store of the session\'s own: set, get, remove and flushStore work, changed fires, and every partition answers the same one', async () => {
    const { defaultSession, fromPartition } = createSession(deps())
    const heard: string[] = []
    defaultSession.cookies.on('changed', (_event: unknown, cookie: { name: string }, cause: string, removed: boolean) => { heard.push(`${cookie.name} ${cause} ${removed}`) })
    await defaultSession.cookies.set({ url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', sameSite: 'no_restriction' })
    await expect(fromPartition('persist:other').cookies.get({ name: 'SOCS' })).resolves.toMatchObject([{ name: 'SOCS', value: 'CAI', domain: 'www.youtube.com', secure: true }])
    await defaultSession.cookies.remove('https://www.youtube.com', 'SOCS')
    await expect(defaultSession.cookies.flushStore()).resolves.toBeUndefined()
    expect(heard).toEqual(['SOCS explicit false', 'SOCS explicit true'])
  })

  it('the cookies with an expiry go to the store the realm gives and come back from it; the ones without do not', async () => {
    let text: string | undefined
    const storage = { load: async () => text, save: async (given: string) => { text = given } }
    const first = createSession(deps({ storage })).defaultSession
    await first.cookies.set({ url: 'https://a.test/', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
    await first.cookies.set({ url: 'https://a.test/', name: 'lasts-the-visit', value: '2' })
    await first.cookies.flushStore()
    const second = createSession(deps({ storage })).defaultSession
    await expect(second.cookies.get()).resolves.toMatchObject([{ name: 'kept', session: false }])
  })

  it('a listener of changed that throws goes where the runtime reports an error with no caller, and does not fail the call', async () => {
    const reported: unknown[] = []
    const { defaultSession } = createSession(deps({ report: (error) => { reported.push(error) } }))
    defaultSession.cookies.on('changed', () => { throw new Error('mine') })
    await expect(defaultSession.cookies.set({ url: 'https://a.test/', name: 'a', value: 'b' })).resolves.toBeUndefined()
    expect(reported).toHaveLength(1)
  })

  it('a member nothing gives throws by name, on the module, the session, its cookies and its webRequest', () => {
    const session = createSession(deps()) as unknown as Record<string, any>
    expect(thrown(() => session.anything())).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'session.anything' })
    expect(thrown(() => session.defaultSession.loadExtension('/x'))).toMatchObject({ api: 'session.loadExtension' })
    expect(thrown(() => session.defaultSession.cookies.anything())).toMatchObject({ api: 'session.cookies.anything' })
    expect(thrown(() => session.defaultSession.webRequest.anything())).toMatchObject({ api: 'session.webRequest.anything' })
  })
})

describe('session.clearStorageData', () => {
  /** A session with FreeTube's three cookies, a domain cookie of YouTube's, one of another site with an expiry, and the changes heard. */
  async function filled (): Promise<{ defaultSession: ReturnType<typeof createSession>['defaultSession'], removed: string[] }> {
    const { defaultSession } = createSession(deps())
    const { cookies } = defaultSession
    for (const url of ['https://www.youtube.com', 'https://youtube.com']) await cookies.set({ url, name: 'CONSENT', value: 'YES+', sameSite: 'no_restriction' })
    await cookies.set({ url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', sameSite: 'no_restriction' })
    await cookies.set({ url: 'https://youtube.com', name: 'PREF', value: 'f1', domain: '.youtube.com' })
    await cookies.set({ url: 'https://other.test', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
    const removed: string[] = []
    cookies.on('changed', (_event: unknown, cookie: { name: string, domain: string }, cause: string, gone: boolean) => { removed.push(`${cookie.domain} ${cookie.name} ${cause} ${String(gone)}`) })
    return { defaultSession, removed }
  }

  it('with storages listing cookies, as FreeTube asks, empties the session\'s cookie store and tells the changed listeners', async () => {
    const { defaultSession, removed } = await filled()
    const storages = ['appcache', 'cookies', 'filesystem', 'indexdb', 'shadercache', 'websql', 'serviceworkers', 'cachestorage']
    await expect(defaultSession.clearStorageData({ storages })).resolves.toBeUndefined()
    await expect(defaultSession.cookies.get()).resolves.toEqual([])
    expect(removed).toEqual([
      'www.youtube.com CONSENT explicit true', 'youtube.com CONSENT explicit true', 'www.youtube.com SOCS explicit true',
      '.youtube.com PREF explicit true', 'other.test kept explicit true'
    ])
  })

  it('with no storages clears the cookies too; with others alone it leaves them', async () => {
    const first = await filled()
    await expect(first.defaultSession.clearStorageData()).resolves.toBeUndefined()
    await expect(first.defaultSession.cookies.get()).resolves.toEqual([])
    const second = await filled()
    await expect(second.defaultSession.clearStorageData({ storages: ['localstorage', 'indexdb', 'cachestorage'] })).resolves.toBeUndefined()
    await expect(second.defaultSession.cookies.get()).resolves.toHaveLength(5)
    expect(second.removed).toEqual([])
  })

  it('with an origin clears the cookies of its host, a domain cookie over it included, and leaves every other', async () => {
    const { defaultSession } = await filled()
    await defaultSession.clearStorageData({ origin: 'https://www.youtube.com', storages: ['cookies'] })
    await expect(defaultSession.cookies.get()).resolves.toMatchObject([{ domain: 'youtube.com', name: 'CONSENT' }, { domain: 'other.test', name: 'kept' }])
  })
})
