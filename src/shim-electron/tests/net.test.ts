// `net`: requests are the page's own.

import { describe, expect, it } from 'vitest'
import { createNet } from '../net.js'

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
