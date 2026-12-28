// `session.enableNetworkEmulation`: what the session's requests meet.

import { describe, expect, it, vi } from 'vitest'
import { markOtherSite, otherSiteOf } from '../answer-source.js'
import { createSessionFetch } from '../net.js'
import { disableEmulation, emulatePage, emulationOf, enableEmulation } from '../net-emulation.js'

const answer = async (): Promise<Response> => new Response('x'.repeat(100))

describe('network emulation', () => {
  it('fails a session\'s requests when offline, as Chromium does, and lets them through once disabled', async () => {
    const session = {}
    const realm = { fetch: answer, location: { origin: 'http://site.test' } }
    const main = createSessionFetch(realm, 'net.fetch', { emulation: () => emulationOf(session) } as never)
    const page = { fetch: answer } as { fetch: () => Promise<Response> }
    emulatePage(page, () => session)
    enableEmulation(session, { offline: true })
    await expect(page.fetch()).rejects.toThrow('Failed to fetch')
    await expect(main('http://site.test/a')).rejects.toThrow('net::ERR_INTERNET_DISCONNECTED')
    disableEmulation(session)
    await expect(page.fetch()).resolves.toBeInstanceOf(Response)
  })

  it('keeps nothing of the page of a window that is gone once another joins', async () => {
    // A module of its own: here nothing has emulated yet, so joining wraps no page.
    vi.resetModules()
    const { emulatePage, enableEmulation } = await import('../net-emulation.js')
    const session = {}
    const closed = { fetch: answer, closed: false }
    emulatePage(closed, () => session)
    closed.closed = true
    const open = { fetch: answer }
    emulatePage(open, () => session)
    enableEmulation(session, { latency: 1 })
    expect([closed.fetch === answer, open.fetch === answer]).toEqual([true, false])
  })

  it('delays by latency and paces the body by the download rate', async () => {
    const session = {}
    const page = { fetch: answer } as { fetch: () => Promise<Response> }
    emulatePage(page, () => session)
    enableEmulation(session, { latency: 40, downloadThroughput: 1000 })
    const started = Date.now()
    const got = await page.fetch()
    expect(Date.now() - started).toBeGreaterThanOrEqual(35)
    expect((await got.text()).length).toBe(100)
    expect(Date.now() - started).toBeGreaterThanOrEqual(130)
  })

  it('keeps what is known of an answer whose body it paces', async () => {
    const session = {}
    const page = { fetch: async () => { const made = new Response('x'); markOtherSite(made, 'https://other.test/a'); return made } } as { fetch: () => Promise<Response> }
    emulatePage(page, () => session)
    enableEmulation(session, { downloadThroughput: 1000 })
    const got = await page.fetch()
    expect([got, got.clone(), new Response(got.body)].map(otherSiteOf)).toEqual(Array(3).fill('https://other.test/a'))
  })

  it('refuses a call with no options', () => {
    expect(() => { enableEmulation({}, undefined) }).toThrow(TypeError)
  })
})
