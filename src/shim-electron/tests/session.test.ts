// `session`: the default session and one for each partition. What works is built here; what does nothing, rejects or
// throws comes from the rows.

import { watchShown } from '../proxy-shown.js'
import { describe, expect, it } from 'vitest'
import { createSession, partitionFolder } from '../session.js'

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

const deps = (given: Partial<Parameters<typeof createSession>[0]> = {}): Parameters<typeof createSession>[0] => ({
  userAgent: () => 'Mozilla/5.0 Page/1.0',
  fetchOf: () => async () => { throw new Error('unused') },
  protocol: () => undefined,
  ...given
})

describe('session', () => {
  it('fromPartition answers a session of each partition\'s own, persistent for persist:; \'\' and persist: alone answer defaultSession, and fromPath one of its own', () => {
    const session = createSession(deps())
    const kept = session.fromPartition('persist:other')
    const run = session.fromPartition('other', { cache: false })
    expect(new Set([session.defaultSession, kept, run]).size).toBe(3)
    expect([session.fromPartition('persist:other'), session.fromPartition('other')]).toEqual([kept, run])
    expect([kept.isPersistent(), run.isPersistent(), session.defaultSession.isPersistent()]).toEqual([true, false, true])
    expect([session.fromPartition(''), session.fromPartition('persist:'), session.fromPath('/orivon/app/session') === session.defaultSession]).toEqual([
      session.defaultSession, session.defaultSession, false
    ])
    expect(() => session.fromPartition(5 as unknown as string)).toThrow(TypeError)
  })

  it('a persist: partition keeps its data in a folder of its own under Partitions, named as Electron names it, and never outside', () => {
    const folders: string[] = []
    const session = createSession(deps({ storage: (folder) => { folders.push(folder); return { load: async () => undefined, save: async () => {} } } }))
    for (const name of ['persist:potoken', 'persist:My Store', 'temporary', 'persist:a/b', 'persist:..', 'persist:caf\u00e9']) session.fromPartition(name)
    expect(folders).toEqual(['', 'Partitions/potoken', 'Partitions/my%20store', 'Partitions/a%2Fb', 'Partitions/%2E%2E', 'Partitions/caf%C3%A9'])
    expect(partitionFolder('Q#1:2')).toBe('q%231%3A2')
  })

  it('getUserAgent answers the page\'s user agent until setUserAgent is given another, then that one, each session its own', () => {
    const { defaultSession, fromPartition } = createSession(deps())
    expect(defaultSession.getUserAgent()).toBe('Mozilla/5.0 Page/1.0')
    defaultSession.setUserAgent('Mozilla/5.0 Changed/2.0', 'en-US')
    expect([defaultSession.getUserAgent(), fromPartition('other').getUserAgent()]).toEqual(['Mozilla/5.0 Changed/2.0', 'Mozilla/5.0 Page/1.0'])
  })

  it('fetch is the one made for each session, and protocol is the protocol module of the realm, read at each access', async () => {
    const asked: unknown[][] = []
    let protocol: unknown
    const made: unknown[] = []
    const session = createSession(deps({
      fetchOf: (owner) => { made.push(owner); return async (...args) => { asked.push([made.indexOf(owner), ...args]); return 'answer' } },
      protocol: () => protocol
    }))
    const { defaultSession } = session
    await expect(defaultSession.fetch('https://example.com/', { method: 'HEAD' })).resolves.toBe('answer')
    await expect(session.fromPartition('other').fetch('https://example.com/x')).resolves.toBe('answer')
    expect(asked).toEqual([[0, 'https://example.com/', { method: 'HEAD' }], [1, 'https://example.com/x']])
    protocol = { handle: () => {} }
    expect(defaultSession.protocol).toBe(protocol)
  })

  it('the session is an emitter whose events never fire, and webRequest is an object to hang listeners on', () => {
    const { defaultSession } = createSession(deps())
    expect(defaultSession.on('will-download', () => { throw new Error('never') })).toBe(defaultSession)
    expect([defaultSession.listenerCount('will-download'), typeof defaultSession.webRequest]).toEqual([1, 'object'])
  })

  it('cookies is a store of the session\'s own: set, get, remove and flushStore work, changed fires, and a partition has another', async () => {
    const { defaultSession, fromPartition } = createSession(deps())
    const heard: string[] = []
    defaultSession.cookies.on('changed', (_event: unknown, cookie: { name: string }, cause: string, removed: boolean) => { heard.push(`${cookie.name} ${cause} ${removed}`) })
    await defaultSession.cookies.set({ url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', sameSite: 'no_restriction' })
    await expect(defaultSession.cookies.get({ name: 'SOCS' })).resolves.toMatchObject([{ name: 'SOCS', value: 'CAI', domain: 'www.youtube.com', secure: true }])
    await expect(fromPartition('persist:other').cookies.get()).resolves.toEqual([])
    await defaultSession.cookies.remove('https://www.youtube.com', 'SOCS')
    await expect(defaultSession.cookies.flushStore()).resolves.toBeUndefined()
    expect(heard).toEqual(['SOCS explicit false', 'SOCS explicit true'])
  })

  it('the cookies with an expiry go to the store the realm gives and come back from it; the ones without do not', async () => {
    let text: string | undefined
    const storage = { load: async () => text, save: async (given: string) => { text = given } }
    const first = createSession(deps({ storage: () => storage })).defaultSession
    await first.cookies.set({ url: 'https://a.test/', name: 'kept', value: '1', expirationDate: Date.now() / 1000 + 3600 })
    await first.cookies.set({ url: 'https://a.test/', name: 'lasts-the-visit', value: '2' })
    await first.cookies.flushStore()
    const second = createSession(deps({ storage: () => storage })).defaultSession
    await expect(second.cookies.get()).resolves.toMatchObject([{ name: 'kept', session: false }])
  })

  it('a listener of changed that throws goes where the runtime reports an error with no caller, and does not fail the call', async () => {
    const reported: unknown[] = []
    const { defaultSession } = createSession(deps({ report: (error) => { reported.push(error) } }))
    defaultSession.cookies.on('changed', () => { throw new Error('mine') })
    await expect(defaultSession.cookies.set({ url: 'https://a.test/', name: 'a', value: 'b' })).resolves.toBeUndefined()
    expect(reported).toHaveLength(1)
  })

  it('a member of Electron\'s nothing gives throws by name, and a name it does not have is undefined', () => {
    const session = createSession(deps()) as unknown as Record<string, any>
    for (const object of [session, session.defaultSession, session.defaultSession.cookies, session.defaultSession.webRequest]) expect(object.anything).toBeUndefined()
    expect(thrown(() => session.defaultSession.setCertificateVerifyProc(null))).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'session.setCertificateVerifyProc' })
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

describe('clearing a session that has shown pages of other sites', () => {
  it('says that theirs are kept where the clearing covers them, and nothing otherwise', async () => {
    const warned: string[] = []
    const session = createSession(deps({ warn: (message) => { warned.push(message) }, ownOrigin: () => 'https://app.example' }))
    const { defaultSession } = session
    await defaultSession.clearStorageData()
    expect(warned).toEqual([])
    watchShown(defaultSession, () => {})
    await defaultSession.clearStorageData({ origin: 'https://app.example' })
    await defaultSession.clearData({ origins: ['https://app.example'] })
    await defaultSession.clearData({ dataTypes: ['cache'] })
    expect(warned).toEqual([])
    await defaultSession.clearStorageData()
    await defaultSession.clearData({ origins: ['https://other.example'] })
    expect(warned).toEqual([expect.stringContaining('NOT cleared'), expect.stringContaining('NOT cleared')])
  })
})
