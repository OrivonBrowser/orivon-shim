// A name only the browser's own name resolution answers (a `.eth` name, the case that decides this file) reaches an
// app through Node's ordinary `dns` calls. While no server is set, `lookup`, `resolve4`, `resolve6` and `resolve`
// (`A`, `AAAA`) ask `orivon.net.lookup` for the hostname as written and answer what it answers; no name check of the
// shim refuses a name for its top-level label; and once the app sets a server, `resolve4` and the other query calls go
// to it, so the browser is not asked. What the shim's name checks refuse is dns-resolve.test.ts's; the names c-ares
// accepts and refuses were measured on Node 24.11.1 (an `.eth` name reaches its server, a name with an empty label or a
// space is `EBADNAME`).

import nodeDns from 'node:dns'
import type { EncodableAnswer } from 'dns-packet'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { LookupAddress } from '../../../contracts/handles.js'
import { startDnsServer } from '../../tests/support/dns-test-server.js'
import type { TestDnsServer } from '../../tests/support/dns-test-server.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import { connectViaRealTcp } from '../../tests/support/real-tcp-connect.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const V4: LookupAddress = { address: '203.0.113.50', family: 'IPv4' }
const V6: LookupAddress = { address: '2001:db8::50', family: 'IPv6' }
const V4_SECOND: LookupAddress = { address: '203.0.113.51', family: 'IPv4' }

/** What the browser's name resolution knows: names no DNS server of the root zone holds. */
const BROWSER_NAMES: Readonly<Record<string, readonly LookupAddress[]>> = {
  'vitalik.eth': [V6, V4, V4_SECOND],
  'name.eth': [V6, V4],
  'sub.name.eth': [V4],
  'my-name.eth': [V4],
  'xn--n3h.eth': [V4],
  'a.eth': [V4],
  '1234.eth': [V4],
  [`${'a'.repeat(63)}.eth`]: [V4],
  'name.crypto': [V4],
  'x.y.z.bit': [V4],
  eth: [V4]
}

/** An `orivon` whose `net.lookup` answers from `BROWSER_NAMES` and says what it was asked. `net` also binds real loopback sockets, for the cases that set a server. */
function installBrowser (): { asked: string[] } {
  const asked: string[] = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      lookup: async (options: { hostname: string }) => {
        asked.push(options.hostname)
        const answer = BROWSER_NAMES[options.hostname]
        if (answer === undefined) throw Object.assign(new Error('no such name'), { name: 'OrivonError', code: 'unreachable', platformCode: 'ENOTFOUND' })
        return answer
      },
      udpBind: bindViaRealUdp(),
      connect: connectViaRealTcp()
    },
    app: { grants: async () => [] }
  } as unknown as Orivon
  return { asked }
}

const servers: TestDnsServer[] = []

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

async function load (): Promise<typeof import('../dns.js')> {
  return await import('../dns.js')
}

/** The two arguments a callback form ends with, or its error. */
async function viaCallback (call: (callback: (...args: unknown[]) => void) => void): Promise<unknown[]> {
  return await new Promise((resolve, reject) => {
    call((error: unknown, ...values: unknown[]) => { if (error === null || error === undefined) resolve(values); else reject(error as Error) })
  })
}

const addressesOf = (kind: LookupAddress['family'], answer: readonly LookupAddress[]): string[] => answer.filter((entry) => entry.family === kind).map((entry) => entry.address)

describe('while no server is set, a name the browser resolves answers through Node\'s functions', () => {
  it.each(['vitalik.eth', 'name.eth'])('dns.lookup(%s) asks the browser for that hostname and answers what it answers, in its order', async (name) => {
    const { asked } = installBrowser()
    const dns = await load()
    const answer = BROWSER_NAMES[name] as readonly LookupAddress[]
    const first = answer[0] as LookupAddress
    expect(await viaCallback((cb) => { dns.lookup(name, cb) })).toEqual([first.address, first.family === 'IPv6' ? 6 : 4])
    expect(await viaCallback((cb) => { dns.lookup(name, { all: true }, cb) })).toEqual([answer.map((entry) => ({ address: entry.address, family: entry.family === 'IPv6' ? 6 : 4 }))])
    expect(await dns.promises.lookup(name, { all: true })).toEqual(answer.map((entry) => ({ address: entry.address, family: entry.family === 'IPv6' ? 6 : 4 })))
    expect(asked).toEqual([name, name, name])
  })

  it('dns.resolve4(vitalik.eth), in the callback form and the promise form, asks the browser for that hostname and answers its IPv4 addresses', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const expected = addressesOf('IPv4', BROWSER_NAMES['vitalik.eth'] as readonly LookupAddress[])
    expect(expected).toEqual(['203.0.113.50', '203.0.113.51'])
    expect(await viaCallback((cb) => { dns.resolve4('vitalik.eth', cb) })).toEqual([expected])
    expect(await dns.promises.resolve4('vitalik.eth')).toEqual(expected)
    expect(asked).toEqual(['vitalik.eth', 'vitalik.eth'])
  })

  it('dns.promises.resolve6(name.eth) asks the browser for that hostname and answers its IPv6 addresses, and so does the callback form', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    expect(await dns.promises.resolve6('name.eth')).toEqual(['2001:db8::50'])
    expect(await viaCallback((cb) => { dns.resolve6('name.eth', cb) })).toEqual([['2001:db8::50']])
    expect(await dns.promises.resolve6('name.eth', { ttl: true })).toEqual([{ address: '2001:db8::50', ttl: 0 }])
    expect(asked).toEqual(['name.eth', 'name.eth', 'name.eth'])
  })

  it('dns/promises exports the same calls, so its resolve4, resolve6 and lookup answer the same', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const dnsPromises = await import('../dns-promises.js')
    expect(dnsPromises.resolve4).toBe(dns.promises.resolve4)
    expect(await dnsPromises.resolve4('vitalik.eth')).toEqual(['203.0.113.50', '203.0.113.51'])
    expect(await dnsPromises.resolve6('name.eth')).toEqual(['2001:db8::50'])
    expect(await dnsPromises.resolve('name.eth', 'AAAA')).toEqual(['2001:db8::50'])
    expect(await dnsPromises.lookup('name.eth')).toEqual({ address: '2001:db8::50', family: 6 })
    expect(asked).toEqual(['vitalik.eth', 'name.eth', 'name.eth', 'name.eth'])
  })

  it('resolve(name), resolve(name, "A") and resolve(name, "AAAA") are the A and AAAA answers, in both forms', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    expect(await viaCallback((cb) => { dns.resolve('vitalik.eth', cb) })).toEqual([['203.0.113.50', '203.0.113.51']])
    expect(await viaCallback((cb) => { dns.resolve('vitalik.eth', 'A', cb) })).toEqual([['203.0.113.50', '203.0.113.51']])
    expect(await viaCallback((cb) => { dns.resolve('vitalik.eth', 'AAAA', cb) })).toEqual([['2001:db8::50']])
    expect(await dns.promises.resolve('vitalik.eth')).toEqual(['203.0.113.50', '203.0.113.51'])
    expect(await dns.promises.resolve('vitalik.eth', 'AAAA')).toEqual(['2001:db8::50'])
    expect(asked).toEqual(new Array<string>(5).fill('vitalik.eth'))
  })

  it('a Resolver no server was set on, in the callback form and the promise form, answers the same', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const callbackResolver = new dns.Resolver() as unknown as Record<string, (...args: unknown[]) => void>
    const promiseResolver = new dns.promises.Resolver() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    expect((callbackResolver as unknown as { getServers: () => string[] }).getServers()).toEqual([])
    expect(await viaCallback((cb) => { callbackResolver.resolve4!('vitalik.eth', cb) })).toEqual([['203.0.113.50', '203.0.113.51']])
    expect(await viaCallback((cb) => { callbackResolver.resolve6!('name.eth', cb) })).toEqual([['2001:db8::50']])
    expect(await viaCallback((cb) => { callbackResolver.resolve!('name.eth', 'AAAA', cb) })).toEqual([['2001:db8::50']])
    expect(await promiseResolver.resolve4!('vitalik.eth')).toEqual(['203.0.113.50', '203.0.113.51'])
    expect(await promiseResolver.resolve6!('name.eth')).toEqual(['2001:db8::50'])
    expect(await promiseResolver.resolve!('name.eth')).toEqual(['203.0.113.50'])
    expect(asked).toEqual(['vitalik.eth', 'name.eth', 'name.eth', 'vitalik.eth', 'name.eth', 'name.eth'])
  })

  it('a name the browser does not resolve fails as a name that does not exist, with the hostname as it was written', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    await expect(dns.promises.resolve4('missing.eth')).rejects.toMatchObject({ code: 'ENOTFOUND', syscall: 'queryA', hostname: 'missing.eth', message: 'queryA ENOTFOUND missing.eth' })
    await expect(dns.promises.lookup('missing.eth')).rejects.toMatchObject({ code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'missing.eth' })
    expect(asked).toEqual(['missing.eth', 'missing.eth'])
  })
})

describe('the name checks refuse nothing for its top-level label', () => {
  const NAMES = Object.keys(BROWSER_NAMES)

  it('names that c-ares sends to a server (Node 24.11.1 fails them ECONNREFUSED, never EBADNAME) reach the browser unchanged, for resolve4, resolve6 and lookup', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const refused = new nodeDns.Resolver({ timeout: 300, tries: 1 })
    refused.setServers(['127.0.0.1:9'])
    for (const name of NAMES) {
      const fromNode = await new Promise<string>((resolve) => { refused.resolve4(name, (error) => { resolve(String(error?.code)) }) })
      expect(fromNode, `Node's resolver on ${name}`).not.toBe('EBADNAME')
      const v4 = await dns.promises.resolve4(name).then(() => 'ok', (error: { code: string }) => error.code)
      const v6 = await dns.promises.resolve6(name).then(() => 'ok', (error: { code: string }) => error.code)
      expect(v4, `resolve4 of ${name}`).toBe('ok')
      expect(['ok', 'ENODATA'], `resolve6 of ${name}`).toContain(v6)
      await dns.promises.lookup(name)
    }
    expect(asked).toEqual(NAMES.flatMap((name) => [name, name, name]))
  })

  it('the names c-ares does refuse (an empty label, a space) are still refused before the browser is asked, as before', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    for (const name of ['name..eth', 'name .eth', '.eth']) {
      const fromNode = await new Promise<string>((resolve) => { nodeDns.resolve4(name, (error) => { resolve(String(error?.code)) }) })
      expect(fromNode, `Node's resolver on ${name}`).toBe('EBADNAME')
      await expect(dns.promises.resolve4(name)).rejects.toMatchObject({ code: 'EBADNAME' })
    }
    expect(asked).toEqual([])
  })

  it('a name written with the trailing dot reaches the browser without it, so the same name answers', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    expect(await dns.promises.resolve4('name.eth.')).toEqual(['203.0.113.50'])
    expect(asked).toEqual(['name.eth'])
  })
})

describe('once the app sets a server, the query goes to it and the browser is not asked', () => {
  const answer = (name: string): EncodableAnswer => ({ type: 'A', name, ttl: 60, data: '198.51.100.7' })

  async function serve (): Promise<TestDnsServer> {
    const server = await startDnsServer((question) => question.type === 'A' ? { answers: [answer(question.name)] } : { rcode: 3 })
    servers.push(server)
    return server
  }

  const seen = (server: TestDnsServer): string[] => server.asked.map((question) => `${question.protocol} ${question.type} ${question.name}`)

  it('resolve4 of a Resolver sends the question for the name as written, answers the server\'s record with its time to live, and never asks the browser', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const server = await serve()
    const resolver = new dns.Resolver({ timeout: 1000, tries: 1 }) as unknown as Record<string, (...args: unknown[]) => void>
    resolver.setServers!([`127.0.0.1:${String(server.port)}`])
    expect(await viaCallback((cb) => { resolver.resolve4!('vitalik.eth', cb) })).toEqual([['198.51.100.7']])
    expect(await viaCallback((cb) => { resolver.resolve4!('vitalik.eth', { ttl: true }, cb) })).toEqual([[{ address: '198.51.100.7', ttl: 60 }]])
    expect(seen(server)).toEqual(['udp A vitalik.eth', 'udp A vitalik.eth'])
    expect(asked).toEqual([])
  })

  it('a server that does not know the name makes the call fail as it does, where the browser would have answered', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const server = await serve()
    const resolver = new dns.promises.Resolver({ timeout: 1000, tries: 1 }) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    ;(resolver as unknown as { setServers: (list: string[]) => void }).setServers([`127.0.0.1:${String(server.port)}`])
    await expect(resolver.resolve6!('name.eth')).rejects.toMatchObject({ code: 'ENOTFOUND', syscall: 'queryAaaa', hostname: 'name.eth' })
    expect(seen(server)).toEqual(['udp AAAA name.eth'])
    expect(asked).toEqual([])
  })

  it('dns.setServers changes the default resolver of both forms, and dns.lookup keeps asking the browser, as Node\'s lookup ignores the servers', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const server = await serve()
    dns.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await viaCallback((cb) => { dns.resolve4('vitalik.eth', cb) })).toEqual([['198.51.100.7']])
    expect(await dns.promises.resolve4('vitalik.eth')).toEqual(['198.51.100.7'])
    expect(await dns.promises.resolve('vitalik.eth')).toEqual(['198.51.100.7'])
    expect(asked).toEqual([])
    expect(await dns.promises.lookup('vitalik.eth')).toEqual({ address: '2001:db8::50', family: 6 })
    expect(asked).toEqual(['vitalik.eth'])
    expect(seen(server)).toEqual(['udp A vitalik.eth', 'udp A vitalik.eth', 'udp A vitalik.eth'])
  })

  it('dns.promises.setServers changes the promise form alone: the callback form keeps the browser\'s resolution', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const server = await serve()
    dns.promises.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await dns.promises.resolve4('vitalik.eth')).toEqual(['198.51.100.7'])
    expect(asked).toEqual([])
    expect(await viaCallback((cb) => { dns.resolve4('vitalik.eth', cb) })).toEqual([['203.0.113.50', '203.0.113.51']])
    expect(asked).toEqual(['vitalik.eth'])
  })

  it('an emptied list is no server: the browser answers again', async () => {
    const { asked } = installBrowser()
    const dns = await load()
    const server = await serve()
    dns.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await dns.promises.resolve4('name.eth')).toEqual(['198.51.100.7'])
    dns.setServers([])
    expect(await dns.promises.resolve4('name.eth')).toEqual(['203.0.113.50'])
    expect(asked).toEqual(['name.eth'])
  })
})
