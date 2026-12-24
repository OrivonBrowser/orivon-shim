// `netLog`: the file it writes, what it records of a page's `fetch` and of the shim's `http` client, and that private
// headers are stripped unless the capture mode asks for them.

import { describe, expect, it, vi } from 'vitest'
// The real program's answers, recorded by `tests/facts/net-log.cjs` (`scripts/record-electron-facts.ts`).
import FACTS from '../../../scripts/data/electron-facts.json' with { type: 'json' }
import { createHttpModule } from '../../shim/http/client.js'
import { createFakeTcpSocket } from '../../shim/tests/support/fake-tcp-socket.js'
import { NET_OBSERVER, type NetObserver } from '../net-observer.js'
import { createNetLog, netLogText } from '../net-log.js'

const real = FACTS.facts['net-log']

function setup () {
  const files = new Map<string, string>()
  const page = async (_input: unknown, _init?: unknown): Promise<Response> => new Response('hello', { status: 200, headers: { 'set-cookie': 'a=1', 'content-type': 'text/plain' } })
  const realm = { fetch: page, location: { href: 'https://app.test/' }, Headers }
  const netLog = createNetLog({
    global: globalThis,
    realms: () => [realm],
    write: async (path, text) => { if (path === '/refused') throw new Error('EACCES'); if (path.startsWith('/nonexistent/')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); files.set(path, text) }
  })
  return { files, realm, netLog, page }
}

interface Log { constants: Record<string, any>, events: Array<{ type: number, phase: number, source: { id: number, type: number }, params?: Record<string, any> }> }

const read = (files: Map<string, string>, path: string): Log => JSON.parse(files.get(path)!) as Log
const names = (log: Log, id: number): string[] => log.events.filter((event) => event.source.id === id && event.source.type === log.constants.logSourceType.URL_REQUEST)
  .map((event) => `${Object.keys(log.constants.logEventTypes)[event.type]}:${event.phase}`)

describe('netLog', () => {
  it('refuses what the real Electron refuses, in its words, and says whether it is logging', async () => {
    const { netLog } = setup()
    const start = netLog.startLogging as (path?: unknown, options?: unknown) => Promise<void>
    const attempt = async (run: () => Promise<unknown>): Promise<unknown> => await run().then(() => 'resolves', (error: Error) => [error.constructor.name, error.message])
    expect({
      stopIdle: await attempt(() => netLog.stopLogging()),
      noPath: await attempt(() => start()),
      emptyPath: await attempt(() => start('')),
      captureMode: await attempt(() => start('/x', { captureMode: 'nope' })),
      maxFileSize: await attempt(() => start('/x', { maxFileSize: 'x' })),
      noFolder: await attempt(() => start('/nonexistent/dir/x'))
    }).toEqual({ ...real.errors, twice: undefined })
    await expect(netLog.startLogging('/refused')).rejects.toThrow('EACCES')
    expect(netLog.currentlyLogging).toBe(false)
    expect(typeof (netLog as unknown as { currentlyLoggingPath?: unknown }).currentlyLoggingPath).toBe(real.currentlyLoggingPath)
    await netLog.startLogging('/a')
    expect(netLog.currentlyLogging).toBe(true)
    expect(await attempt(() => netLog.startLogging('/b'))).toEqual(real.errors.twice)
    await netLog.stopLogging()
    expect(netLog.currentlyLogging).toBe(false)
  })

  it('writes the events of a request, a redirect, a refused connection and an untrusted server in Chromium\'s order', async () => {
    const { netLog, files } = setup()
    await netLog.startLogging('/log', { captureMode: 'everything' })
    const observer = (globalThis as unknown as { [NET_OBSERVER]: NetObserver })[NET_OBSERVER]
    const answered = (url: string, status: number, headers: Array<[string, string]>, body?: string): void => {
      const seen = observer.request()
      seen.sent('GET', url, [])
      seen.answered(status, 'x', '1.1', headers)
      if (body !== undefined) seen.body(new TextEncoder().encode(body))
      seen.done()
    }
    const failed = (url: string, code: string): void => {
      const seen = observer.request()
      seen.sent('GET', url, [])
      seen.done(Object.assign(new Error('no'), { code }))
    }
    answered('http://a.test/plain', 200, [], 'hello')
    answered('http://a.test/redirect', 302, [['Location', '/plain']])
    failed('http://a.test/refused', 'ECONNREFUSED')
    failed('https://a.test/untrusted', 'DEPTH_ZERO_SELF_SIGNED_CERT')
    await netLog.stopLogging()
    const log = read(files, '/log')
    expect(Object.keys(log)).toEqual(real.top)
    expect(log.constants.netError).toMatchObject(real.netError)
    const types = Object.keys(log.constants.logEventTypes)
    const written = (id: number): string[] => log.events.filter((event) => event.source.id === id).map((event) => `${types[event.type]!}:${event.phase}` +
      `${event.params?.net_error === undefined ? '' : ` ${String(event.params.net_error)}`}${event.params?.location === undefined ? '' : ' location'}${event.params?.bytes === undefined ? '' : ' bytes'}`)
    expect(written(1)).toEqual(real.requests.plain)
    // Each hop of a redirect is a request of its own here; the first one's events are Chromium's up to the next hop.
    expect(written(2)).toEqual([...real.requests.redirect.slice(0, 10), 'REQUEST_ALIVE:2'])
    expect(written(3)).toEqual(real.requests.refused)
    expect(written(4)).toEqual(real.requests.untrusted)
  })

  it('writes a page request in Chromium\'s order, private headers stripped, and puts the page back', async () => {
    const { netLog, files, realm, page } = setup()
    await netLog.startLogging('/log')
    expect(realm.fetch).not.toBe(page)
    await realm.fetch('/x', { headers: { authorization: 'Bearer SECRET', 'x-mine': 'v' } } as never)
    await netLog.stopLogging()
    expect(realm.fetch).toBe(page)
    expect((globalThis as { [NET_OBSERVER]?: unknown })[NET_OBSERVER]).toBeUndefined()
    const log = read(files, '/log')
    expect(Object.keys(log)).toEqual(real.top)
    expect(log.constants).toMatchObject({ logFormatVersion: 1, logCaptureMode: 'Default' })
    expect(names(log, 1)).toEqual(real.requests.plain.map((each) => each.replace(' bytes', '')).filter((each) => !each.startsWith('URL_REQUEST_JOB')))
    const text = files.get('/log')!
    expect(text).toContain('https://app.test/x')
    expect(text).toContain('authorization: [13 bytes were stripped]')
    expect(text).toContain('x-mine: v')
    expect(text).not.toContain('SECRET')
  })

  it('records the shim\'s http client, and keeps private headers with includeSensitive', async () => {
    const { netLog, files } = setup()
    await netLog.startLogging('/log', { captureMode: 'includeSensitive' })
    const fake = createFakeTcpSocket()
    const http = createHttpModule({ connect: async () => fake.socket, defaultPort: 80 })
    let body = ''
    const request = http.request({ host: 'example.test', path: '/y', headers: { Cookie: 'k=SECRET' } }, ((response: any) => {
      response.on('data', (chunk: Uint8Array) => { body += new TextDecoder().decode(chunk) })
    }) as never)
    request.end()
    await vi.waitFor(() => { expect(fake.written.length).toBeGreaterThan(0) })
    fake.push(new TextEncoder().encode('HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok'))
    await vi.waitFor(() => { expect(body).toBe('ok') })
    await netLog.stopLogging()
    const text = files.get('/log')!
    expect(text).toContain('"url":"http://example.test/y"')
    expect(text).toContain('Cookie: k=SECRET')
    expect(text).toContain('HTTP/1.1 201 Created')
    expect(text).toContain('TCP_CONNECT')
  })

  it('drops the oldest events to stay within maxFileSize', () => {
    const events = [{ n: 'first'.repeat(20) }, { n: 'second' }]
    const text = netLogText({}, events, 100)
    expect(JSON.parse(text)).toEqual({ constants: {}, events: [events[1]], polledData: {} })
    expect(JSON.parse(netLogText({}, events)).events).toHaveLength(2)
    expect(JSON.parse(netLogText({}, events, 1)).events).toEqual([])
  })
})
