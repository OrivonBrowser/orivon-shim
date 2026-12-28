// `net`: main's network; without a session behind it, the page's own `fetch`.

import { describe, expect, it } from 'vitest'
import { createNet } from '../net.js'
import { createSessionCookies } from '../session-cookies.js'

describe('net', () => {
  it('fetch is the page\'s fetch, called as the page calls it', async () => {
    const asked: unknown[][] = []
    const page = { fetch: async function (this: unknown, ...args: unknown[]) { asked.push([this === page, ...args]); return 'answer' } }
    const net = createNet(page)
    await expect(net.fetch('https://example.com/a', { method: 'POST' })).resolves.toBe('answer')
    expect(asked).toEqual([[true, 'https://example.com/a', { method: 'POST' }]])
  })

  it('a file: address of the app\'s own files is asked of the app\'s origin', async () => {
    const asked: unknown[] = []
    const net = createNet({ fetch: async (input: unknown) => { asked.push(input); return 'file' } })
    await net.fetch('file:///orivon/app/static/index.html')
    expect(asked).toEqual(['/orivon/app/static/index.html'])
  })

  it.each(['..%2f..%2fx', '..%2F..%2Fx', 'a%00b'])('a file: address holding an encoded slash or NUL (%s) names no file, as in Chromium', async (name) => {
    const asked: unknown[] = []
    const readFile = async (path: string): Promise<Uint8Array> => { asked.push(path); return new Uint8Array() }
    const realm = { fetch: async (input: unknown) => { asked.push(input); return 'file' } }
    for (const net of [createNet(realm), createNet(realm, { fs: () => ({ readFile }) } as never)]) {
      await expect(net.fetch(`file:///orivon/app/static/${name}`)).rejects.toThrow('net::ERR_FILE_NOT_FOUND')
    }
    expect(asked).toEqual([])
  })

  it('fetch rejects by name in a realm that has none, and never throws', async () => {
    await expect(createNet({}).fetch('https://example.com/')).rejects.toMatchObject({ name: 'ElectronShimError', api: 'net.fetch', reason: 'invalid-usage' })
  })

  it('isOnline and online read the browser\'s own answer; with none, online', () => {
    const navigator = { onLine: false }
    const net = createNet({ navigator })
    expect([net.isOnline(), net.online]).toEqual([false, false])
    navigator.onLine = true
    expect([net.isOnline(), net.online, createNet({}).isOnline()]).toEqual([true, true, true])
  })

  it('any other member throws by name', () => {
    const net = createNet({}) as unknown as Record<string, (...args: unknown[]) => unknown>
    expect(() => net.request!('https://example.com/')).toThrow(/net\.request/)
  })
})

describe('net as main\'s network', () => {
  const unused = { request: () => { throw new Error('the shim\'s client was asked') } }

  it('a request to the site\'s own origin, and a file: address, are the page\'s fetch with what the app gave, a cookie that applies notwithstanding', async () => {
    const asked: unknown[][] = []
    const cookies = createSessionCookies()
    await cookies.set({ url: 'https://site.test/', name: 'a', value: '1' })
    const realm = { fetch: async (...args: unknown[]) => { asked.push(args); return 'answer' }, location: { origin: 'https://site.test' } }
    const net = createNet(realm, { cookies: () => cookies, node: () => ({ http: unused, https: unused }), userAgent: () => 'UA', warn: () => {} })
    await net.fetch('https://site.test/data', { method: 'POST' })
    await net.fetch('file:///orivon/app/static/index.html')
    expect(asked).toEqual([['https://site.test/data', { method: 'POST' }], ['/orivon/app/static/index.html']])
  })

  it('a request to another origin, in a realm with no Node layer, is the page\'s fetch with what the app gave, and warns once', async () => {
    const warned: string[] = []
    const asked: unknown[][] = []
    const net = createNet({ fetch: async (...args: unknown[]) => { asked.push(args); return 'answer' } }, {
      cookies: () => undefined, node: () => undefined, userAgent: () => 'UA', warn: (message) => { warned.push(message) }
    })
    await expect(net.fetch('https://example.com/x', { method: 'POST' })).resolves.toBe('answer')
    await net.fetch('https://example.com/y')
    expect([asked, warned.length]).toEqual([[['https://example.com/x', { method: 'POST' }], ['https://example.com/y']], 1])
  })
})
