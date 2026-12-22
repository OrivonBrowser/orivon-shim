// `session.enableNetworkEmulation`: what the session's requests meet.

import { describe, expect, it } from 'vitest'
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

  it('refuses a call with no options', () => {
    expect(() => { enableEmulation({}, undefined) }).toThrow(TypeError)
  })
})
