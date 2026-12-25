// `net.request` and `net.resolveHost`, beside what Electron 44 answered when recorded (`facts/requests.cjs`): the same
// server, the same calls, the events in the order they came.

import * as dns from 'node:dns'
import * as stream from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import FACTS from '../../../scripts/data/electron-facts.json'
import type { ElectronModule } from '../runtime.js'
import { resolveHost, type Lookup } from '../resolve-host.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const recorded = FACTS.facts.requests.net

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

async function server (): Promise<Served> {
  const made = await serve((request, response, seen) => {
    if (request.url === '/redirect') { response.writeHead(302, { location: '/echo' }); response.end(); return }
    if (request.url === '/auth' && request.headers.authorization === undefined) { response.writeHead(401, { 'www-authenticate': 'Basic realm="r"' }); response.end('no'); return }
    response.writeHead(200, ['X-A', '1', 'x-a', '2', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2', 'Content-Type', 'text/plain', 'Age', '1', 'Age', '2'])
    response.end(JSON.stringify({ headers: request.headers, body: seen.body, method: request.method }))
  })
  servers.push(made)
  return made
}

function page (granted: readonly Served[]): ElectronModule {
  const { electron, global } = realPage({ location: new URL('http://site.test/') as unknown as Location })
  const { layer } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https, buffer: { Buffer }, stream, dns }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return electron
}

interface Ran { events: string[], status?: number, headers?: Record<string, unknown>, data: any }

/** `of`: the events Electron told of this request, all of which are waited for; 300 ms more then show one too many. */
async function run (electron: ElectronModule, options: unknown, write: (sent: any) => void, of: readonly string[] = []): Promise<Ran> {
  return await new Promise((resolve) => {
    const ran: Ran = { events: [], data: '' }
    const sent = electron.net.request(options)
    let data = ''
    let closed = false
    let ended = false
    // 'response' and 'end' may follow 'close', as late as the server is.
    const settle = (): void => {
      if (!closed) return
      if (ran.events.length < of.length) { setTimeout(settle, 10); return }
      setTimeout(() => { ran.data = data === '' || data === 'no' ? data : JSON.parse(data); resolve(ran) }, 300)
    }
    for (const name of ['redirect', 'finish', 'abort', 'close']) {
      sent.on(name, (...args: unknown[]) => {
        ran.events.push(name === 'redirect' ? `redirect ${String(args[0])} ${String(args[1])}` : name)
        if (name === 'close') { closed = true; settle() }
      })
    }
    sent.on('error', (error: Error) => { ran.events.push(`error ${error.message}`) })
    sent.on('response', (response: any) => {
      ran.events.push('response')
      ran.status = response.statusCode
      ran.headers = response.headers
      response.on('data', (chunk: Buffer) => { data += chunk.toString() })
      response.on('end', () => { if (!ended) { ended = true; ran.events.push('end') } })
    })
    write(sent)
  })
}

const headersOf = (ran: Ran): Record<string, unknown> => Object.fromEntries(Object.entries(ran.headers ?? {}).filter(([name]) => ['age', 'content-type', 'x-a', 'set-cookie'].includes(name)))
const expected = (fact: any): Record<string, unknown> => Object.fromEntries(Object.entries(fact.headers as Record<string, unknown>).filter(([name]) => ['age', 'content-type', 'x-a', 'set-cookie'].includes(name)))

describe('net.request, as Electron answers', () => {
  it('a GET: the events, the status and the joined headers', async () => {
    const other = await server()
    const ran = await run(page([other]), `${other.origin}/echo`, (sent) => sent.end(), recorded.plain.events)
    expect(ran.events).toEqual(recorded.plain.events)
    expect(ran.status).toBe(200)
    expect(headersOf(ran)).toEqual(expected(recorded.plain))
  })

  it('a POST written in two parts arrives whole, with the headers set', async () => {
    const other = await server()
    const ran = await run(page([other]), { method: 'POST', url: `${other.origin}/echo`, headers: { 'X-B': 'b' } }, (sent) => { sent.write('one'); sent.end('two') })
    expect([ran.data.body, ran.data.method, ran.data.headers['x-b'], ran.data.headers['content-length']]).toEqual(['onetwo', 'POST', 'b', '6'])
  })

  it('redirects: followed, refused and, without followRedirect, cancelled', async () => {
    const other = await server()
    const electron = page([other])
    const follow = await run(electron, `${other.origin}/redirect`, (sent) => sent.end(), recorded.follow.events)
    expect(follow.events).toEqual(recorded.follow.events)
    const refused = await run(electron, { url: `${other.origin}/redirect`, redirect: 'error' }, (sent) => sent.end(), recorded.error.events)
    expect(refused.events).toEqual(recorded.error.events)
    const manual = await run(electron, { url: `${other.origin}/redirect`, redirect: 'manual' }, (sent) => sent.end(), recorded.manualNotFollowed.events)
    expect(manual.events).toEqual(recorded.manualNotFollowed.events)
    const followed = await run(electron, { url: `${other.origin}/redirect`, redirect: 'manual' }, (sent) => { sent.on('redirect', () => sent.followRedirect()); sent.end() })
    expect(followed.status).toBe(200)
  })

  it('abort after end: finish, abort, close and no response', async () => {
    const other = await server()
    const ran = await run(page([other]), `${other.origin}/echo`, (sent) => { sent.end(); sent.abort() })
    expect(ran.events).toEqual(recorded.aborted.events)
  })

  it('a login is basic authentication asked of the app, and a callback with no name lets the 401 through', async () => {
    const other = await server()
    const electron = page([other])
    const given = await run(electron, `${other.origin}/auth`, (sent) => { sent.on('login', (info: { realm: string }, callback: (user: string, password: string) => void) => { callback(info.realm, 'p') }); sent.end() })
    expect([given.status, given.data.headers.authorization]).toEqual([200, `Basic ${Buffer.from('r:p').toString('base64')}`])
    const none = await run(electron, `${other.origin}/auth`, (sent) => { sent.on('login', (_info: unknown, callback: () => void) => { callback() }); sent.end() })
    expect(none.status).toBe(401)
  })

  it('cookies of the session go only when asked for', async () => {
    const other = await server()
    const electron = page([other])
    await electron.session.defaultSession.cookies.set({ url: other.origin, name: 'C', value: '1' })
    const without = await run(electron, `${other.origin}/echo`, (sent) => sent.end())
    const withThem = await run(electron, { url: `${other.origin}/echo`, useSessionCookies: true }, (sent) => sent.end())
    expect([without.data.headers.cookie, withThem.data.headers.cookie]).toEqual([undefined, 'C=1'])
  })

  it('a host the site was not granted fails with Chromium\'s name for it', async () => {
    const ran = await run(page([]), 'http://127.0.0.1:1/', (sent) => sent.end())
    expect(ran.events.at(-1)).toBe('error net::ERR_ACCESS_DENIED')
  })

  it('refuses another scheme as Electron does', () => {
    expect(() => page([]).net.request('ftp://x/')).toThrow(recorded.badRequest.badProtocol.threw)
  })
})

describe('net.resolveHost', () => {
  it('answers endpoints, and a name that does not resolve rejects as recorded', async () => {
    const electron = page([])
    await expect(electron.net.resolveHost('127.0.0.1')).resolves.toEqual(recorded.resolveHost.literal)
    await expect(electron.session.defaultSession.resolveHost('127.0.0.1')).resolves.toEqual(recorded.resolveHost.literal)
    // Which names do not resolve is the computer's resolver to say, so the failure comes from a `dns` that has none.
    const none = { lookup: (_host: string, _options: unknown, done: (error: Error) => void) => { done(new Error('ENOTFOUND')) } }
    await expect(resolveHost(none as unknown as Lookup, 'no.such.host.invalid')).rejects.toThrow(recorded.resolveHost.missing.rejected)
  })
})
