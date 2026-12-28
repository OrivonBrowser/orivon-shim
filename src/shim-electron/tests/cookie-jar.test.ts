// The cookie jar of a session: what `cookies.set` stores, what a request to an address carries, and what a
// `Set-Cookie` line of an answer stores. The jar is plain data and a clock, so each case reads it back.

import { describe, expect, it } from 'vitest'
import { createCookieJar, type Cookie, type CookieJar } from '../cookie-jar.js'

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const seconds = (ms: number): number => ms / 1000

function jarAt (now = NOW): { jar: CookieJar, tick: (ms: number) => void } {
  let at = now
  return { jar: createCookieJar(() => at), tick: (ms) => { at += ms } }
}

const names = (cookies: readonly Cookie[]): string[] => cookies.map((cookie) => cookie.name)

describe('set', () => {
  it('a cookie set from an address is bound to that host, for every path, until the session ends', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', sameSite: 'no_restriction' })
    expect(jar.get({})).toEqual([{
      name: 'SOCS', value: 'CAI', domain: 'www.youtube.com', hostOnly: true, path: '/', secure: true, httpOnly: false, session: true, sameSite: 'no_restriction'
    }])
  })

  it('SameSite=None makes a cookie secure, and a cookie with no SameSite is unspecified and not secure', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'none', value: '1', sameSite: 'no_restriction' })
    jar.set({ url: 'https://a.test/', name: 'plain', value: '1' })
    expect(jar.get({}).map((cookie) => [cookie.name, cookie.secure, cookie.sameSite])).toEqual([['none', true, 'no_restriction'], ['plain', false, 'unspecified']])
  })

  it('a domain makes it a domain cookie: a leading dot, sent to the host and its subdomains, not to a name that only ends the same', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://www.youtube.com/', name: 'd', value: '1', domain: 'youtube.com' })
    expect(jar.get({})[0]).toMatchObject({ domain: '.youtube.com', hostOnly: false })
    for (const sent of ['https://youtube.com/', 'https://www.youtube.com/a', 'https://m.music.youtube.com/']) expect(jar.header(sent), sent).toBe('d=1')
    for (const not of ['https://notyoutube.com/', 'https://youtube.com.evil.test/', 'https://com/']) expect(jar.header(not), not).toBe('')
  })

  it('a host-only cookie is not sent to a subdomain', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://example.com/', name: 'h', value: '1' })
    expect([jar.header('https://example.com/'), jar.header('https://www.example.com/')]).toEqual(['h=1', ''])
  })

  it('the default path is the directory of the address, and a cookie goes to that path and below it only', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/x/y/z', name: 'p', value: '1' })
    expect(jar.get({})[0]?.path).toBe('/x/y')
    for (const sent of ['https://a.test/x/y', 'https://a.test/x/y/', 'https://a.test/x/y/z/w']) expect(jar.header(sent), sent).toBe('p=1')
    for (const not of ['https://a.test/x/yz', 'https://a.test/x', 'https://a.test/']) expect(jar.header(not), not).toBe('')
    jar.set({ url: 'https://a.test/x/y/z', name: 'q', value: '1', path: '/' })
    expect(jar.header('https://a.test/other')).toBe('q=1')
  })

  it('a secure cookie is sent to https and to loopback, and to no other http address', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 's', value: '1', secure: true })
    jar.set({ url: 'http://localhost:3000/', name: 'l', value: '1', secure: true })
    expect([jar.header('https://a.test/'), jar.header('http://a.test/')]).toEqual(['s=1', ''])
    expect(jar.header('http://localhost:3000/')).toBe('l=1')
  })

  it('an expiry makes it persistent, and a cookie is not sent once it has expired', () => {
    const { jar, tick } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'e', value: '1', expirationDate: seconds(NOW + 60_000) })
    expect(jar.get({})[0]).toMatchObject({ session: false, expirationDate: seconds(NOW + 60_000) })
    expect(jar.header('https://a.test/')).toBe('e=1')
    tick(61_000)
    expect(jar.header('https://a.test/')).toBe('')
    expect(jar.get({})).toEqual([])
  })

  it('a set with the same name, domain and path replaces the cookie, and says what was removed first', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    const changes = jar.set({ url: 'https://a.test/', name: 'n', value: '2' })
    expect(changes.map((change) => [change.cookie.value, change.cause, change.removed])).toEqual([['1', 'overwrite', true], ['2', 'explicit', false]])
    expect(jar.header('https://a.test/')).toBe('n=2')
  })

  it('a set whose expiry is past removes the cookie it names and adds none', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    const changes = jar.set({ url: 'https://a.test/', name: 'n', value: '2', expirationDate: seconds(NOW - 1000) })
    expect(changes.map((change) => [change.cause, change.removed])).toEqual([['expired-overwrite', true]])
    expect(jar.get({})).toEqual([])
  })

  it('refuses what Chromium\'s store refuses, by a message that says which attribute', () => {
    const { jar } = jarAt()
    const refused = (details: Parameters<CookieJar['set']>[0]): string => {
      try { jar.set(details) } catch (error) { return (error as Error).message }
      return 'accepted'
    }
    expect(refused({ url: 'not a url', name: 'a', value: 'b' })).toMatch(/url/i)
    expect(refused({ url: '', name: 'a', value: 'b' })).toMatch(/url/i)
    expect(refused({ url: 'https://a.test/', name: 'a', value: 'b', domain: 'b.test' })).toMatch(/domain/i)
    expect(refused({ url: 'https://a.test/', name: 'a', value: 'b', path: 'x' })).toMatch(/path/i)
    expect(refused({ url: 'https://a.test/', name: 'a;b', value: 'c' })).toMatch(/name/i)
    expect(refused({ url: 'https://a.test/', name: 'a=b', value: 'c' })).toMatch(/name/i)
    expect(refused({ url: 'https://a.test/', name: 'a', value: 'b\nc' })).toMatch(/value/i)
    expect(refused({ url: 'http://a.test/', name: 'a', value: 'b', secure: true })).toMatch(/secure/i)
    expect(refused({ url: 'https://a.test/', name: '__Host-a', value: 'b', secure: true, path: '/x' })).toMatch(/__Host-/)
    expect(refused({ url: 'https://a.test/', name: '__Secure-a', value: 'b' })).toMatch(/__Secure-/)
    expect(refused({ url: 'https://a.test/', name: 'a', value: 'b', sameSite: 'sideways' as never })).toMatch(/sameSite/)
    expect(jar.get({})).toEqual([])
    expect(refused({ url: 'https://a.test/', name: '__Host-a', value: 'b', secure: true })).toBe('accepted')
  })
})

describe('the header of an address', () => {
  it('lists the longer path first, then the older cookie, and an empty name sends the value alone', () => {
    const { jar, tick } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'old', value: '1' })
    tick(1)
    jar.set({ url: 'https://a.test/', name: 'new', value: '2' })
    jar.set({ url: 'https://a.test/a/b', name: 'deep', value: '3', path: '/a/b' })
    jar.set({ url: 'https://a.test/', name: '', value: 'bare' })
    expect(jar.header('https://a.test/a/b/c')).toBe('deep=3; old=1; new=2; bare')
  })

  it('answers an empty string for an address that is not http or https, or not an address', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    expect([jar.header('ftp://a.test/'), jar.header('nonsense'), jar.header('')]).toEqual(['', '', ''])
  })

  it('sends a cookie whatever its SameSite is, as a request of the app\'s own with no page behind it', () => {
    const { jar } = jarAt()
    for (const sameSite of ['lax', 'strict', 'unspecified', 'no_restriction'] as const) jar.set({ url: 'https://a.test/', name: sameSite, value: '1', sameSite })
    expect(jar.header('https://a.test/').split('; ').sort()).toEqual(['lax=1', 'no_restriction=1', 'strict=1', 'unspecified=1'])
  })

  it('keeps a cookie set with a domain from an IP address host-only', () => {
    const { jar } = jarAt()
    jar.set({ url: 'http://127.0.0.1:8080/', name: 'n', value: '1', domain: '127.0.0.1' })
    expect(jar.get({})[0]).toMatchObject({ domain: '127.0.0.1', hostOnly: true })
    expect([jar.header('http://127.0.0.1:9/'), jar.header('http://127.0.0.2/')]).toEqual(['n=1', ''])
  })
})

describe('get', () => {
  function stocked (): CookieJar {
    const { jar } = jarAt()
    jar.set({ url: 'https://www.youtube.com/', name: 'a', value: '1', domain: 'youtube.com', httpOnly: true })
    jar.set({ url: 'https://www.youtube.com/watch', name: 'b', value: '2', secure: true })
    jar.set({ url: 'https://example.org/', name: 'c', value: '3', expirationDate: seconds(NOW + 1000) })
    return jar
  }

  it('filters by name, domain (and its subdomains), path, secure, session and httpOnly', () => {
    const jar = stocked()
    expect(names(jar.get({})).sort()).toEqual(['a', 'b', 'c'])
    expect(names(jar.get({ name: 'b' }))).toEqual(['b'])
    expect(names(jar.get({ domain: 'youtube.com' })).sort()).toEqual(['a', 'b'])
    expect(names(jar.get({ domain: 'www.youtube.com' }))).toEqual(['b'])
    expect(names(jar.get({ domain: 'example.org' }))).toEqual(['c'])
    expect(names(jar.get({ path: '/watch' }))).toEqual([])
    expect(names(jar.get({ path: '/' })).sort()).toEqual(['a', 'b', 'c'])
    expect(names(jar.get({ secure: true }))).toEqual(['b'])
    expect(names(jar.get({ session: false }))).toEqual(['c'])
    expect(names(jar.get({ httpOnly: true }))).toEqual(['a'])
  })

  it('with a url, answers the cookies that address would carry', () => {
    const jar = stocked()
    expect(names(jar.get({ url: 'https://www.youtube.com/watch?v=1' })).sort()).toEqual(['a', 'b'])
    expect(names(jar.get({ url: 'https://example.org/x' }))).toEqual(['c'])
    expect(names(jar.get({ url: 'https://other.test/' }))).toEqual([])
  })

  it('answers copies: changing one changes nothing in the jar', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    jar.get({})[0]!.value = 'changed'
    expect(jar.header('https://a.test/')).toBe('n=1')
  })
})

describe('remove', () => {
  it('removes the cookies of that name that the address would carry, and only those', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    jar.set({ url: 'https://a.test/x', name: 'n', value: '2', path: '/x' })
    jar.set({ url: 'https://b.test/', name: 'n', value: '3' })
    const changes = jar.remove('https://a.test/x/y', 'n')
    expect(changes.map((change) => [change.cookie.value, change.cause, change.removed])).toEqual([['2', 'explicit', true], ['1', 'explicit', true]])
    expect(jar.get({}).map((cookie) => cookie.value)).toEqual(['3'])
  })

  it('removes nothing for an address with no cookie of that name', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'n', value: '1' })
    expect(jar.remove('https://a.test/', 'other')).toEqual([])
    expect(jar.remove('not a url', 'n')).toEqual([])
  })
})

describe('what an answer sets', () => {
  const stored = (jar: CookieJar): Array<Partial<Cookie>> => jar.get({}).map(({ name, value, domain, hostOnly, path, secure, httpOnly, session, sameSite }) => ({ name, value, domain, hostOnly, path, secure, httpOnly, session, sameSite }))

  it('a Set-Cookie line stores the cookie with its attributes', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://www.example.com/a/b', ['id=42; Domain=example.com; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600'])
    expect(stored(jar)).toEqual([{ name: 'id', value: '42', domain: '.example.com', hostOnly: false, path: '/', secure: true, httpOnly: true, session: false, sameSite: 'lax' }])
    expect(jar.get({})[0]?.expirationDate).toBe(seconds(NOW + 3_600_000))
  })

  it('without a Domain it is host-only and the path is the address\'s directory; without an expiry it is a session cookie', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://example.com/a/b', ['k=v'])
    expect(stored(jar)).toEqual([{ name: 'k', value: 'v', domain: 'example.com', hostOnly: true, path: '/a', secure: false, httpOnly: false, session: true, sameSite: 'unspecified' }])
  })

  it('Max-Age wins over Expires, and a Max-Age of zero or less removes the cookie', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://example.com/', [`k=v; Expires=${new Date(NOW + 1_000_000).toUTCString()}; Max-Age=10`])
    expect(jar.get({})[0]?.expirationDate).toBe(seconds(NOW + 10_000))
    const changes = jar.setFromResponse('https://example.com/', ['k=gone; Max-Age=0'])
    expect(changes.map((change) => [change.cause, change.removed])).toEqual([['expired-overwrite', true]])
    expect(jar.get({})).toEqual([])
  })

  it('an Expires date is read as HTTP dates are written', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://example.com/', [`k=v; Expires=${new Date(NOW + 86_400_000).toUTCString()}`])
    expect(jar.get({})[0]).toMatchObject({ session: false, expirationDate: seconds(NOW + 86_400_000) })
  })

  it('ignores a cookie whose Domain is not the host or a parent of it, or is a bare top-level name', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://www.example.com/', ['a=1; Domain=other.test', 'b=2; Domain=com', 'c=3; Domain=sub.www.example.com'])
    expect(jar.get({})).toEqual([])
  })

  it('ignores SameSite=None without Secure, and Secure from an address that is not secure, and a __Host- cookie that breaks its rules', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://example.com/', ['a=1; SameSite=None', '__Host-b=2; Secure; Path=/x'])
    jar.setFromResponse('http://example.com/', ['c=3; Secure'])
    expect(jar.get({})).toEqual([])
    jar.setFromResponse('https://example.com/', ['d=4; SameSite=None; Secure', '__Host-e=5; Secure; Path=/'])
    expect(names(jar.get({})).sort()).toEqual(['__Host-e', 'd'])
  })

  it('takes every line of a list, ignores one it cannot read, and answers the changes in order', () => {
    const { jar } = jarAt()
    const changes = jar.setFromResponse('https://example.com/', ['a=1', '', ';;;', 'b=2', 'a=3'])
    expect(changes.map((change) => `${change.cookie.name}=${change.cookie.value}:${change.cause}`)).toEqual(['a=1:explicit', 'b=2:explicit', 'a=1:overwrite', 'a=3:explicit'])
  })

  it('keeps an equals sign inside a value, and a line with no equals sign sets a cookie with an empty name', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://example.com/', ['token=a=b=c', 'bare'])
    expect(jar.get({}).map((cookie) => [cookie.name, cookie.value])).toEqual([['token', 'a=b=c'], ['', 'bare']])
  })
})

describe('what a restart keeps', () => {
  it('a snapshot holds the cookies with an expiry, and loading it into a new jar puts them back unless they have run out', () => {
    const { jar } = jarAt()
    jar.set({ url: 'https://a.test/', name: 'session', value: '1' })
    jar.set({ url: 'https://a.test/', name: 'kept', value: '2', expirationDate: seconds(NOW + 60_000) })
    jar.set({ url: 'https://a.test/', name: 'short', value: '3', expirationDate: seconds(NOW + 1_000) })
    const snapshot = jar.snapshot()
    expect(names(snapshot)).toEqual(['kept', 'short'])

    const later = jarAt(NOW + 10_000)
    later.jar.load(JSON.parse(JSON.stringify(snapshot)))
    expect(names(later.jar.get({}))).toEqual(['kept'])
  })

  it('refuses a snapshot entry that is not a cookie, and keeps the rest', () => {
    const { jar } = jarAt()
    jar.load([null, 3, { name: 'a' }, { name: 'ok', value: '1', domain: 'a.test', hostOnly: true, path: '/', secure: false, httpOnly: false, session: false, expirationDate: seconds(NOW + 1000), sameSite: 'lax' }] as never)
    expect(names(jar.get({}))).toEqual(['ok'])
  })
})

describe('the header of a request of a page', () => {
  const jar = createCookieJar()
  jar.set({ url: 'https://www.example.com', name: 'host', value: '1' })
  jar.set({ url: 'https://example.com', domain: 'example.com', name: 'domain', value: '1', sameSite: 'lax' })
  jar.set({ url: 'https://www.example.com', name: 'none', value: '1', sameSite: 'no_restriction' })

  it('holds every cookie for a page of the same site, and the SameSite=None ones alone for any other', () => {
    for (const from of ['https://www.example.com', 'https://example.com', 'https://a.www.example.com']) expect(jar.header('https://www.example.com/', { from }), from).toBe('host=1; domain=1; none=1')
    // A sibling is of the site where a domain cookie covers both.
    expect(jar.header('https://www.example.com/', { from: 'https://api.example.com' })).toBe('domain=1; none=1')
    for (const from of ['https://other.test', 'http://www.example.com', 'null']) expect(jar.header('https://www.example.com/', { from }), from).toBe('none=1')
  })
})

describe('what an address that is not secure, a shared suffix and the limits may not do', () => {
  it('an http answer neither replaces nor removes a Secure cookie, and sets its own beside it under another name', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://a.test/', ['sid=one; Secure; Path=/'])
    jar.setFromResponse('http://a.test/', ['sid=two; Path=/', 'sid=; Max-Age=0; Path=/', 'sid=three; Domain=a.test', 'other=1'])
    jar.setFromDocument('http://a.test/', 'sid=four')
    expect(() => jar.set({ url: 'http://a.test/', name: 'sid', value: 'five' })).toThrow('Secure')
    expect(jar.header('https://a.test/')).toBe('sid=one; other=1')
    jar.setFromResponse('https://a.test/', ['sid=six; Path=/'])
    expect(jar.header('https://a.test/')).toBe('sid=six; other=1')
  })

  it('a Domain that is a public suffix is refused, unless it is the host, which then holds the cookie alone', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://a.co.uk/', ['a=1; Domain=co.uk', 'b=1; Domain=a.co.uk'])
    jar.setFromResponse('https://me.github.io/', ['c=1; Domain=github.io'])
    jar.setFromResponse('https://github.io/', ['d=1; Domain=github.io'])
    expect(jar.get({}).map((cookie) => [cookie.name, cookie.domain])).toEqual([['b', '.a.co.uk'], ['d', 'github.io']])
  })

  it('a cookie with no name cannot begin as a prefixed one does', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://a.test/', ['=__Host-sid=1; Domain=a.test', '=__secure-x=1', '=plain'])
    expect(jar.header('https://a.test/')).toBe('plain')
  })

  it('keeps 180 cookies of a domain, the oldest one that is not Secure going first, and none over 4096 bytes', () => {
    const { jar } = jarAt()
    jar.setFromResponse('https://a.test/', ['kept=1; Secure', `long=${'v'.repeat(4096)}`])
    for (let at = 0; at < 179; at++) jar.setFromResponse('https://a.test/', [`c${at}=1`])
    const changes = jar.setFromResponse('https://a.test/', ['last=1'])
    expect(changes.map(({ cookie, cause }) => [cookie.name, cause])).toEqual([['last', 'explicit'], ['c0', 'evicted']])
    expect(jar.get({})).toHaveLength(180)
  })
})
