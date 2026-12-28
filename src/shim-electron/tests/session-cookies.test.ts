// `session.cookies`: Electron's promises and its `changed` event over the jar, and what a restart keeps.

import { describe, expect, it } from 'vitest'
import { cookieAccess, createSessionCookies, type CookieStorage } from '../session-cookies.js'

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)

function memoryStorage (initial?: string): CookieStorage & { text: string | undefined, saves: number } {
  const storage = {
    text: initial,
    saves: 0,
    load: async () => storage.text,
    save: async (text: string) => { storage.saves++; storage.text = text }
  }
  return storage
}

function cookiesAt (storage?: CookieStorage, now = NOW): { cookies: ReturnType<typeof createSessionCookies>, tick: (ms: number) => void, warned: unknown[][], reported: unknown[] } {
  let at = now
  const warned: unknown[][] = []
  const reported: unknown[] = []
  const cookies = createSessionCookies({ storage, clock: () => at, warn: (...args) => { warned.push(args) }, report: (error) => { reported.push(error) } })
  return { cookies, tick: (ms) => { at += ms }, warned, reported }
}

const seconds = (ms: number): number => ms / 1000

describe('the members', () => {
  it('set resolves with nothing, get answers the cookies, and remove takes one away', async () => {
    const { cookies } = cookiesAt()
    await expect(cookies.set({ url: 'https://www.youtube.com', name: 'CONSENT', value: 'YES+', sameSite: 'no_restriction' })).resolves.toBeUndefined()
    await expect(cookies.get({ name: 'CONSENT' })).resolves.toMatchObject([{ name: 'CONSENT', value: 'YES+', domain: 'www.youtube.com', secure: true, session: true }])
    await expect(cookies.get()).resolves.toHaveLength(1)
    await expect(cookies.remove('https://www.youtube.com', 'CONSENT')).resolves.toBeUndefined()
    await expect(cookies.get({})).resolves.toEqual([])
  })

  it('set rejects with an Error that says which attribute is wrong, and stores nothing', async () => {
    const { cookies } = cookiesAt()
    await expect(cookies.set({ url: 'not a url', name: 'a', value: 'b' })).rejects.toThrow(/url/)
    await expect(cookies.set({ url: 'https://a.test/', name: 'a', value: 'b', domain: 'b.test' })).rejects.toThrow(/domain/)
    await expect(cookies.get()).resolves.toEqual([])
  })

  it('a member given nothing it can use rejects and does not throw', async () => {
    const { cookies } = cookiesAt()
    const calls = [cookies.set(undefined as never), cookies.remove(undefined as never, undefined as never), cookies.get(null as never)]
    await expect(calls[0]).rejects.toBeInstanceOf(Error)
    await expect(calls[1]).resolves.toBeUndefined()
    await expect(calls[2]).resolves.toEqual([])
  })

  it('flushStore resolves, with or without a store behind it', async () => {
    await expect(cookiesAt().cookies.flushStore()).resolves.toBeUndefined()
    await expect(cookiesAt(memoryStorage()).cookies.flushStore()).resolves.toBeUndefined()
  })
})

describe('the changed event', () => {
  it('is given the event, the cookie, the cause and whether it was removed, once for each change', async () => {
    const { cookies } = cookiesAt()
    const heard: unknown[][] = []
    cookies.on('changed', (event: unknown, cookie: any, cause: string, removed: boolean) => { heard.push([typeof (event as { preventDefault: unknown }).preventDefault, cookie.name + '=' + cookie.value, cause, removed]) })
    await cookies.set({ url: 'https://a.test/', name: 'n', value: '1' })
    await cookies.set({ url: 'https://a.test/', name: 'n', value: '2' })
    await cookies.remove('https://a.test/', 'n')
    expect(heard).toEqual([
      ['function', 'n=1', 'explicit', false],
      ['function', 'n=1', 'overwrite', true],
      ['function', 'n=2', 'explicit', false],
      ['function', 'n=2', 'explicit', true]
    ])
  })

  it('reports a cookie that has run out when the store next looks, with the cause expired', async () => {
    const { cookies, tick } = cookiesAt()
    const heard: unknown[][] = []
    cookies.on('changed', (_event: unknown, cookie: any, cause: string, removed: boolean) => { heard.push([cookie.name, cause, removed]) })
    await cookies.set({ url: 'https://a.test/', name: 'short', value: '1', expirationDate: seconds(NOW + 1000) })
    tick(2000)
    await expect(cookies.get()).resolves.toEqual([])
    expect(heard).toEqual([['short', 'explicit', false], ['short', 'expired', true]])
  })

  it('a listener that throws is reported where an error no caller is left to catch goes, and the call still succeeds', async () => {
    const { cookies, reported } = cookiesAt()
    cookies.on('changed', () => { throw new Error('listener failed') })
    await expect(cookies.set({ url: 'https://a.test/', name: 'n', value: '1' })).resolves.toBeUndefined()
    expect(reported).toHaveLength(1)
    expect(reported[0]).toMatchObject({ message: 'listener failed' })
    await expect(cookies.get()).resolves.toHaveLength(1)
  })

  it('is an emitter with the rest of Electron\'s: on, once, off, listenerCount', () => {
    const { cookies } = cookiesAt()
    const listener = (): void => {}
    expect(cookies.on('changed', listener)).toBe(cookies)
    expect(cookies.listenerCount('changed')).toBe(1)
    cookies.off('changed', listener)
    expect(cookies.listenerCount('changed')).toBe(0)
  })
})

describe('what a restart keeps', () => {
  it('writes the cookies with an expiry, and none without, when the store is flushed', async () => {
    const storage = memoryStorage()
    const { cookies } = cookiesAt(storage)
    await cookies.set({ url: 'https://a.test/', name: 'session', value: '1' })
    await cookies.set({ url: 'https://a.test/', name: 'kept', value: '2', expirationDate: seconds(NOW + 86_400_000) })
    await cookies.flushStore()
    expect((JSON.parse(storage.text ?? 'null') as { cookies: Array<{ name: string }> }).cookies.map((cookie) => cookie.name)).toEqual(['kept'])
  })

  it('writes without being asked, once for the changes of one task', async () => {
    const storage = memoryStorage()
    const { cookies } = cookiesAt(storage)
    const sets = [1, 2, 3].map((n) => cookies.set({ url: 'https://a.test/', name: `k${n}`, value: 'v', expirationDate: seconds(NOW + 60_000) }))
    await Promise.all(sets)
    await cookies.flushStore()
    expect(storage.saves).toBeLessThanOrEqual(2)
    expect((JSON.parse(storage.text ?? 'null') as { cookies: unknown[] }).cookies).toHaveLength(3)
  })

  it('a new session over the same store has the cookies back, with the same attributes, and not the session ones', async () => {
    const storage = memoryStorage()
    const first = cookiesAt(storage).cookies
    await first.set({ url: 'https://a.test/x/y', name: 'kept', value: '2', httpOnly: true, sameSite: 'lax', expirationDate: seconds(NOW + 86_400_000) })
    await first.set({ url: 'https://a.test/', name: 'session', value: '1' })
    await first.flushStore()

    const second = cookiesAt(storage, NOW + 1000).cookies
    await expect(second.get()).resolves.toEqual([
      { name: 'kept', value: '2', domain: 'a.test', hostOnly: true, path: '/x', secure: false, httpOnly: true, session: false, expirationDate: seconds(NOW + 86_400_000), sameSite: 'lax' }
    ])
  })

  it('loading the store reports nothing, and a cookie that ran out while the app was closed is not back', async () => {
    const storage = memoryStorage()
    const first = cookiesAt(storage).cookies
    await first.set({ url: 'https://a.test/', name: 'short', value: '1', expirationDate: seconds(NOW + 1000) })
    await first.flushStore()
    const { cookies } = cookiesAt(storage, NOW + 60_000)
    const heard: unknown[] = []
    cookies.on('changed', (...args: unknown[]) => { heard.push(args) })
    await expect(cookies.get()).resolves.toEqual([])
    expect(heard).toEqual([])
  })

  it('a store that cannot be read, or holds nonsense, is an empty one; a store that cannot be written is said once and the cookies stay in memory', async () => {
    const broken: CookieStorage = { load: async () => { throw new Error('no such file') }, save: async () => { throw new Error('read-only') } }
    const { cookies, warned } = cookiesAt(broken)
    await cookies.set({ url: 'https://a.test/', name: 'a', value: '1', expirationDate: seconds(NOW + 60_000) })
    await cookies.set({ url: 'https://a.test/', name: 'b', value: '1', expirationDate: seconds(NOW + 60_000) })
    await expect(cookies.flushStore()).resolves.toBeUndefined()
    await expect(cookies.get()).resolves.toHaveLength(2)
    expect(warned).toHaveLength(1)
    expect(String(warned[0]?.[0])).toMatch(/cookies/)

    for (const text of ['{', 'null', '{"cookies":3}', '[]']) {
      await expect(cookiesAt(memoryStorage(text)).cookies.get(), text).resolves.toEqual([])
    }
  })
})

describe('what the shim\'s own requests ask of it', () => {
  it('cookieAccess gives the header an address carries and keeps what an answer sets, through the same store', async () => {
    const { cookies } = cookiesAt()
    const access = cookieAccess(cookies)!
    await cookies.set({ url: 'https://a.test/', name: 'one', value: '1' })
    await expect(access.header('https://a.test/x')).resolves.toBe('one=1')
    await access.keep('https://a.test/x', ['two=2; Path=/'])
    await expect(cookies.get({ url: 'https://a.test/' })).resolves.toMatchObject([{ name: 'one' }, { name: 'two' }])
    await expect(access.header('https://b.test/')).resolves.toBe('')
  })

  it('answers undefined for an object that is not a session\'s cookies', () => {
    expect(cookieAccess({})).toBeUndefined()
    expect(cookieAccess(null)).toBeUndefined()
  })

  it('the changes an answer makes are heard on changed, as the app\'s own are', async () => {
    const { cookies } = cookiesAt()
    const heard: string[] = []
    cookies.on('changed', (_event: unknown, cookie: any, cause: string) => { heard.push(`${cookie.name}:${cause}`) })
    await cookieAccess(cookies)!.keep('https://a.test/', ['x=1'])
    expect(heard).toEqual(['x:explicit'])
  })
})

describe('the cookies an earlier run kept', () => {
  it('are read by a script once the wait a page is held for has ended, and there is nothing to wait for after', async () => {
    const storage = memoryStorage()
    const first = cookiesAt(storage).cookies
    await first.set({ url: 'https://app.example/', name: 'login', value: 'yes', expirationDate: seconds(NOW) + 3600 })
    await first.flushStore()
    const access = cookieAccess(cookiesAt(storage).cookies)!
    await access.loading()
    expect([access.read('https://app.example/'), access.loading()]).toEqual(['login=yes', undefined])
  })
})

describe('two tabs of one app over one store', () => {
  const lasting = (name: string, value = '1') => ({ url: 'https://a.test/', name, value, expirationDate: seconds(NOW) + 3600 })
  const namesKept = async (storage: CookieStorage): Promise<string[]> => (await cookiesAt(storage).cookies.get()).map((cookie) => `${cookie.name}=${cookie.value}`).sort()

  async function tabs (): Promise<{ storage: ReturnType<typeof memoryStorage>, one: ReturnType<typeof createSessionCookies>, two: ReturnType<typeof createSessionCookies> }> {
    const storage = memoryStorage()
    const first = cookiesAt(storage).cookies
    await first.set(lasting('old'))
    await first.flushStore()
    const one = cookiesAt(storage).cookies
    const two = cookiesAt(storage).cookies
    await Promise.all([one.get(), two.get()])
    return { storage, one, two }
  }

  it('each keeps what the other saved', async () => {
    const { storage, one, two } = await tabs()
    await one.set(lasting('login'))
    await one.flushStore()
    await two.set(lasting('theme'))
    await two.flushStore()
    expect(await namesKept(storage)).toEqual(['login=1', 'old=1', 'theme=1'])
  })

  it('what one took out or replaced is not put back by the other', async () => {
    const { storage, one, two } = await tabs()
    await one.remove('https://a.test/', 'old')
    await one.flushStore()
    await two.set(lasting('theme'))
    await two.flushStore()
    expect(await namesKept(storage)).toEqual(['theme=1'])
    await one.set(lasting('theme', 'dark'))
    await one.flushStore()
    await two.set(lasting('other'))
    await two.flushStore()
    expect(await namesKept(storage)).toEqual(['other=1', 'theme=dark'])
  })

  it('clearing every cookie takes those the other tab saved too', async () => {
    const { storage, one, two } = await tabs()
    await two.set(lasting('login'))
    await two.flushStore()
    await cookieAccess(one)?.clear()
    await one.flushStore()
    expect(await namesKept(storage)).toEqual([])
  })

  it('a removal made before the store was read is kept', async () => {
    const { storage } = await tabs()
    const late = cookiesAt(storage).cookies
    cookieAccess(late)?.write('https://a.test/', 'old=; Max-Age=0', true)
    await cookieAccess(late)?.loading()
    await late.flushStore()
    expect(await namesKept(storage)).toEqual([])
  })
})

describe('a store that could not be read', () => {
  const failing = (code: string, storage: ReturnType<typeof memoryStorage>): CookieStorage & { open: () => void } => {
    let refused = true
    return {
      load: async () => { if (refused) throw Object.assign(new Error(code), { code }); return storage.text },
      save: storage.save,
      open: () => { refused = false }
    }
  }
  const lasting = (name: string): { url: string, name: string, value: string, expirationDate: number } => ({ url: 'https://a.test/', name, value: '1', expirationDate: seconds(NOW + 60_000) })
  const names = (text: string | undefined): string[] => (JSON.parse(text ?? '{}') as { cookies: Array<{ name: string }> }).cookies.map((cookie) => cookie.name).sort()

  it('is left as it is while it cannot be read, and keeps what it held once it can', async () => {
    const file = memoryStorage()
    const first = cookiesAt(file).cookies
    await first.set(lasting('old'))
    await first.flushStore()
    const held = file.text
    const store = failing('EACCES', file)
    const { cookies, warned } = cookiesAt(store)
    await cookies.set(lasting('new'))
    await cookies.flushStore()
    expect([file.text, warned.length]).toEqual([held, 1])
    await expect(cookies.get()).resolves.toMatchObject([{ name: 'new' }])
    store.open()
    await cookies.set(lasting('next'))
    await cookies.flushStore()
    expect(names(file.text)).toEqual(['new', 'next', 'old'])
    await expect(cookies.get()).resolves.toHaveLength(3)
  })

  it('is written where the file is not there, or holds a text that is not ours', async () => {
    for (const store of [memoryStorage('not json'), Object.assign(memoryStorage(), { load: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) } })]) {
      const { cookies, warned } = cookiesAt(store)
      await cookies.set(lasting('new'))
      await cookies.flushStore()
      expect([names(store.text), warned]).toEqual([['new'], []])
    }
  })
})
