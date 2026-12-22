// `netLog`: the file it writes, what it records of a page's `fetch` and of the shim's `http` client, and that private
// headers are stripped unless the capture mode asks for them.

import { describe, expect, it, vi } from 'vitest'
import { createHttpModule } from '../../shim/http/client.js'
import { createFakeTcpSocket } from '../../shim/tests/support/fake-tcp-socket.js'
import { NET_OBSERVER } from '../net-observer.js'
import { createNetLog, netLogText } from '../net-log.js'

function setup () {
  const files = new Map<string, string>()
  const page = async (_input: unknown, _init?: unknown): Promise<Response> => new Response('hello', { status: 200, headers: { 'set-cookie': 'a=1', 'content-type': 'text/plain' } })
  const realm = { fetch: page, location: { href: 'https://app.test/' }, Headers }
  const netLog = createNetLog({
    global: globalThis,
    realms: () => [realm],
    write: async (path, text) => { if (path === '/refused') throw new Error('EACCES'); files.set(path, text) }
  })
  return { files, realm, netLog, page }
}

interface Log { constants: Record<string, any>, events: Array<{ type: number, phase: number, source: { id: number, type: number }, params?: Record<string, any> }> }

const read = (files: Map<string, string>, path: string): Log => JSON.parse(files.get(path)!) as Log
const names = (log: Log, id: number): string[] => log.events.filter((event) => event.source.id === id && event.source.type === log.constants.logSourceType.URL_REQUEST)
  .map((event) => `${Object.keys(log.constants.logEventTypes)[event.type]}:${event.phase}`)

describe('netLog', () => {
  it('refuses what Electron refuses and says whether it is logging', async () => {
    const { netLog } = setup()
    await expect(netLog.stopLogging()).rejects.toThrow('No net log in progress')
    await expect(netLog.startLogging()).rejects.toThrow(TypeError)
    await expect(netLog.startLogging('/a', { captureMode: 'nope' })).rejects.toThrow('captureMode')
    await expect(netLog.startLogging('/refused')).rejects.toThrow('EACCES')
    expect(netLog.currentlyLogging).toBe(false)
    await netLog.startLogging('/a')
    expect([netLog.currentlyLogging, netLog.currentlyLoggingPath]).toEqual([true, '/a'])
    await expect(netLog.startLogging('/b')).rejects.toThrow('already')
    await netLog.stopLogging()
    expect([netLog.currentlyLogging, netLog.currentlyLoggingPath]).toEqual([false, ''])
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
    expect(Object.keys(log)).toEqual(['constants', 'events'])
    expect(log.constants).toMatchObject({ logFormatVersion: 1, logCaptureMode: 'Default' })
    expect(names(log, 1)).toEqual(['REQUEST_ALIVE:1', 'URL_REQUEST_START_JOB:1', 'URL_REQUEST_START_JOB:2', 'HTTP_TRANSACTION_SEND_REQUEST:1',
      'HTTP_TRANSACTION_SEND_REQUEST_HEADERS:0', 'HTTP_TRANSACTION_SEND_REQUEST:2', 'HTTP_TRANSACTION_READ_HEADERS:1',
      'HTTP_TRANSACTION_READ_RESPONSE_HEADERS:0', 'HTTP_TRANSACTION_READ_HEADERS:2', 'REQUEST_ALIVE:2'])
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
    const text = netLogText({}, events, 80)
    expect(JSON.parse(text)).toEqual({ constants: {}, events: [events[1]] })
    expect(JSON.parse(netLogText({}, events)).events).toHaveLength(2)
    expect(JSON.parse(netLogText({}, events, 1)).events).toEqual([])
  })
})
