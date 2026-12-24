// With no server set, `resolve<Type>`, `reverse`, `lookupService` and a new `Resolver` ask `orivon.net.resolve`. The
// same zone is served to Node's own `dns.Resolver` by a DNS server in the test process and to the shim by a stand-in
// for `resolve` that answers each record's data as DNS carries it, and the two answers are compared. The errors are the
// codes Node's resolver gives for each thing the browser rejects with, a name the browser serves itself falls back to
// its lookup, and `cancel` abandons the question. A browser without `resolve` is what the other dns tests run in.

import nodeDns from 'node:dns'
import dnsPacket from 'dns-packet'
import type { EncodableAnswer } from 'dns-packet'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { DnsRecord, ResolveOptions } from '../../../contracts/dns.js'
import { startDnsServer } from '../../tests/support/dns-test-server.js'
import type { TestDnsServer } from '../../tests/support/dns-test-server.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const NAME = 'zone.test'
const REVERSE = '7.113.0.203.in-addr.arpa'
const answer = (type: string, data: unknown, extra: Record<string, unknown> = {}): EncodableAnswer => ({ name: NAME, type, class: 'IN', ttl: 120, data, ...extra })

const RECORDS: readonly EncodableAnswer[] = [
  answer('TLSA', { usage: 3, selector: 1, matchingType: 1, certificate: Buffer.from('abcd', 'hex') }),
  answer('A', '203.0.113.7'),
  answer('A', '203.0.113.8', { ttl: 60 }),
  answer('AAAA', '2001:db8::7'),
  answer('MX', { preference: 10, exchange: 'mail.zone.test' }),
  answer('NS', 'ns1.zone.test'),
  answer('TXT', ['v=spf1', 'café']),
  answer('SRV', { priority: 1, weight: 2, port: 443, target: 'host.zone.test' }),
  answer('PTR', 'ptr.zone.test'),
  answer('NAPTR', { order: 1, preference: 2, flags: 'S', services: 'SIP+D2U', regexp: '', replacement: 'sip.zone.test' }),
  answer('SOA', { mname: 'ns1.zone.test', rname: 'admin.zone.test', serial: 7, refresh: 4294967295, retry: 2, expire: 3, minimum: 4 }),
  answer('CAA', { flags: 0, tag: 'issue', value: 'ca.example' })
]

const ZONE: Readonly<Record<string, readonly EncodableAnswer[]>> = {
  [NAME]: RECORDS,
  [REVERSE]: [{ name: REVERSE, type: 'PTR', class: 'IN', ttl: 5, data: 'seven.zone.test' }],
  'alias.test': [{ name: 'alias.test', type: 'CNAME', class: 'IN', ttl: 30, data: NAME }]
}

/** What a server answers: the records of the type, after the alias of a name that is one. */
function recordsFor (name: string, type: string): EncodableAnswer[] | undefined {
  const own = ZONE[name]
  if (own === undefined) return undefined
  const alias = own.find((record) => record.type === 'CNAME')
  if (alias !== undefined && type !== 'CNAME' && type !== 'ANY') return [alias, ...(recordsFor(alias.data as string, type) ?? [])]
  return own.filter((record) => type === 'ANY' || record.type === type)
}

/** A record as `orivon.net.resolve` gives it, its data cut out of a message `dns-packet` wrote (which compresses no name). */
function asBrowserRecord (record: EncodableAnswer): DnsRecord {
  const message = dnsPacket.encode({ type: 'response', answers: [record] })
  let at = 12
  while (message[at] !== 0) at += (message[at] as number) + 1
  const type = message.readUInt16BE(at + 1)
  const length = message.readUInt16BE(at + 9)
  return { name: record.name, type, ttl: record.ttl as number, data: new Uint8Array(message.subarray(at + 11, at + 11 + length)) }
}

const failure = (code: string, platformCode?: string): Error =>
  Object.assign(new Error(`browser: ${code}`), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })

interface Browser { asked: ResolveOptions[], lookups: string[] }

function installBrowser (resolve?: (options: ResolveOptions) => Promise<readonly DnsRecord[]>): Browser {
  const seen: Browser = { asked: [], lookups: [] }
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      resolve: async (options: ResolveOptions) => {
        seen.asked.push(options)
        if (resolve !== undefined) return await resolve(options)
        const found = recordsFor(options.hostname, options.type as string)
        if (found === undefined) throw failure('unreachable', 'ENOTFOUND')
        return found.map(asBrowserRecord)
      },
      lookup: async (options: { hostname: string }) => {
        seen.lookups.push(options.hostname)
        if (options.hostname !== 'name.eth') throw failure('unreachable', 'ENOTFOUND')
        return [{ address: '203.0.113.99', family: 'IPv4' }]
      }
    },
    app: { grants: async () => [] }
  } as unknown as Orivon
  return seen
}

let server: TestDnsServer
let node: nodeDns.promises.Resolver

beforeAll(async () => {
  server = await startDnsServer((question) => {
    const found = recordsFor(question.name, question.type)
    return found === undefined ? { rcode: 3 } : { answers: found }
  })
  node = new nodeDns.promises.Resolver()
  node.setServers([`127.0.0.1:${String(server.port)}`])
})
afterAll(async () => { await server.close() })
afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const load = async (): Promise<typeof import('../dns.js')> => await import('../dns.js')

const outcome = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    return { value: await run() }
  } catch (error) {
    const { code, syscall, hostname, message } = error as NodeJS.ErrnoException & { hostname?: string }
    return { code, syscall, hostname, message }
  }
}

describe('a resolver with no server asks the browser, and answers what Node answers for the same records', () => {
  it.each([
    'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt'
  ] as const)('%s', async (method) => {
    installBrowser()
    const dns = await load()
    for (const name of [NAME, 'alias.test']) {
      // A server's answer to ANY for an alias is its own affair; the shim answers the alias alone.
      expect(await outcome(async () => await dns.promises[method](name))).toEqual(await outcome(async () => await node[method](name)))
    }
  })

  it('gives the record\'s time to live for { ttl: true }', async () => {
    installBrowser()
    const dns = await load()
    expect(await dns.promises.resolve4(NAME, { ttl: true })).toEqual([{ address: '203.0.113.7', ttl: 120 }, { address: '203.0.113.8', ttl: 60 }])
  })

  it('answers reverse and lookupService from the PTR record', async () => {
    const browser = installBrowser()
    const dns = await load()
    expect(await dns.promises.reverse('203.0.113.7')).toEqual(await node.reverse('203.0.113.7'))
    expect(await dns.promises.lookupService('203.0.113.7', 443)).toEqual({ hostname: 'seven.zone.test', service: 'https' })
    expect(browser.asked.map(({ hostname, type }) => [hostname, type])).toEqual([[REVERSE, 'PTR'], [REVERSE, 'PTR']])
  })

  it('serves the callback form, the module\'s functions and a new Resolver, and getServers stays empty', async () => {
    installBrowser()
    const dns = await load()
    const viaCallback = await new Promise((resolve, reject) => { dns.resolveMx(NAME, (error: unknown, found: unknown) => { if (error === null) resolve(found); else reject(error as Error) }) })
    const made = new dns.promises.Resolver() as unknown as { resolveMx: (name: string) => Promise<unknown>, getServers: () => string[] }
    expect(await made.resolveMx(NAME)).toEqual(viaCallback)
    expect(made.getServers()).toEqual([])
    expect(dns.default.getServers()).toEqual([])
  })

  it('fails with Node\'s code for each thing the browser rejects with', async () => {
    const cases: ReadonlyArray<readonly [Error | 'empty', string]> = [
      [failure('unreachable', 'ENOTFOUND'), 'ENOTFOUND'],
      [failure('unreachable', 'ESERVFAIL'), 'ESERVFAIL'],
      [failure('unreachable', 'EREFUSED'), 'EREFUSED'],
      [failure('unreachable', 'ETIMEOUT'), 'ETIMEOUT'],
      [failure('timeout'), 'ETIMEOUT'],
      [failure('invalid'), 'EBADNAME'],
      ['empty', 'ENODATA']
    ]
    for (const [rejected, code] of cases) {
      installBrowser(async () => { if (rejected === 'empty') return []; throw rejected })
      vi.resetModules()
      const dns = await load()
      await expect(dns.promises.resolveMx(NAME)).rejects.toMatchObject({ code, syscall: 'queryMx', hostname: NAME })
      await expect(dns.promises.resolveAny(NAME)).rejects.toMatchObject({ code, syscall: 'queryAny' })
    }
  })

  it('reports a refusal of the permissions as EACCES with orivonCode denied', async () => {
    installBrowser(async () => { throw failure('denied') })
    const dns = await load()
    await expect(dns.promises.resolveTxt(NAME)).rejects.toMatchObject({ code: 'EACCES', orivonCode: 'denied', message: expect.stringContaining(`${NAME} in the hosts of`) })
  })

  it.each(['ENOTFOUND', 'denied'])('leaves an address the browser\'s DNS answers %s to its lookup, so a name it serves itself answers', async (how) => {
    const browser = installBrowser(async () => { throw how === 'denied' ? failure('denied') : failure('unreachable', how) })
    const dns = await load()
    expect(await dns.promises.resolve4('name.eth')).toEqual(['203.0.113.99'])
    expect(browser.lookups).toEqual(['name.eth'])
  })

  it('abandons the question on cancel(), and answers ECANCELLED', async () => {
    let signal: AbortSignal | undefined
    installBrowser(async (options) => await new Promise((_resolve, reject) => {
      signal = options.signal
      signal?.addEventListener('abort', () => { reject(failure('closed')) })
    }))
    const dns = await load()
    const resolver = new dns.promises.Resolver() as unknown as { resolveMx: (name: string) => Promise<unknown>, cancel: () => void }
    const pending = resolver.resolveMx(NAME)
    await vi.waitFor(() => { expect(signal).toBeDefined() })
    resolver.cancel()
    await expect(pending).rejects.toMatchObject({ code: 'ECANCELLED', syscall: 'queryMx' })
    expect(signal?.aborted).toBe(true)
  })

  it('is not asked once the app gave a list: an empty one is the app\'s own', async () => {
    const browser = installBrowser()
    const dns = await load()
    dns.setServers([])
    await expect(dns.promises.resolveMx(NAME)).rejects.toMatchObject({ code: 'UNKNOWN_ARES_ERROR' })
    expect(browser.asked).toEqual([])
  })
})
