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
