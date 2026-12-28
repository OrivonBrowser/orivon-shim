// The DNS client end to end: a DNS server in this process (a UDP socket, and a TCP listener on the same port) answers
// from a handler, Node's own `dns.Resolver` is pointed at it, and so is the shim's, through a fake broker that hands the
// shim real loopback sockets. Each case runs both and compares what each gives back and what the server saw each of
// them ask, so the answers, the errors (`code`, `syscall`, `hostname`, message, own properties) and the order of the
// servers tried are Node 24.11.1's. The cases of the first describe blocks ask A, AAAA and PTR; the last block of calls
// asks every other record type, with the answers a server gives it (`RECORDS`), through both forms of the client. What
// dns-records.ts makes of any one message, message by message, is dns-records-node.test.ts's.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import dnsPacket from 'dns-packet'
import type { EncodableAnswer } from 'dns-packet'
import { createSocket } from 'node:dgram'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { UdpSocket } from '../../../contracts/handles.js'
import { startDnsServer } from '../../tests/support/dns-test-server.js'
import { asLinuxErrno } from '../../tests/support/linux-errno.js'
import type { Handler, TestDnsServer } from '../../tests/support/dns-test-server.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import { connectViaRealTcp } from '../../tests/support/real-tcp-connect.js'
import dns, { Resolver, promises } from '../dns.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Loose = Record<string, (...args: unknown[]) => unknown>

/** Every UDP socket the shim bound, and whether it was closed. */
let sockets: Array<{ closed: boolean }> = []
const servers: TestDnsServer[] = []

function installBroker (options: { udpBind?: (options: { port: number, scope: string }) => Promise<UdpSocket> } = {}): void {
  const bind = bindViaRealUdp()
  sockets = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      udpBind: options.udpBind ?? (async (opts: { port: number, scope: string }) => {
        const handle = await bind(opts as { port: number, scope: 'local' | 'network' })
        const record = { closed: false }
        sockets.push(record)
        const close = handle.close.bind(handle)
        return Object.assign(handle, { close: async () => { record.closed = true; await close() } })
      }),
      connect: connectViaRealTcp(),
      lookup: async () => []
    },
    app: { grants: async () => [] }
  } as unknown as Orivon
}

beforeEach(() => { installBroker() })

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

async function serve (handler: Handler, options: { tcp?: boolean, tcpFirstChunk?: number | undefined } = {}): Promise<TestDnsServer> {
  const server = await startDnsServer(handler, options)
  servers.push(server)
  return server
}

/** The properties of an error that an app can read, in a form two errors can be compared by. */
function fields (error: unknown): unknown {
  const failed = error as Error & Record<string, unknown>
  // A query error lists its own properties in Node's order and that is compared; the argument errors of the shim's shared
  // helper (arg-errors.ts) list the same properties in another order, which no app reads.
  const own = Object.getOwnPropertyNames(failed)
  return { name: failed.name, message: failed.message, code: failed.code, errno: failed.errno, syscall: failed.syscall, hostname: failed.hostname, own: failed.syscall === undefined ? own.sort() : own }
}

type Outcome = { value: unknown } | { error: unknown } | { thrown: unknown }

/** An outcome of the host's Node with its errno as Node on Linux numbers it, the numbering the shim answers in (`EINVAL` is -22 there and -4071 on Windows). */
function numberedAsLinux (outcome: Outcome): Outcome {
  for (const key of ['error', 'thrown'] as const) {
    if (!(key in outcome)) continue
    const failed = (outcome as Record<typeof key, unknown>)[key]
    if (typeof failed !== 'object' || failed === null) return outcome
    const { code, errno } = failed as { code?: unknown, errno?: unknown }
    return { [key]: { ...failed, errno: asLinuxErrno(code, errno) } } as Outcome
  }
  return outcome
}

/** One call of the callback form: what it hands the callback, what it throws, and how many arguments the callback got. */
async function viaCallback (resolver: unknown, method: string, ...args: unknown[]): Promise<Outcome> {
  return await new Promise((resolve) => {
    try {
      ;(resolver as Loose)[method]!(...args, (error: unknown, ...values: unknown[]) => {
        resolve(error === null || error === undefined ? { value: values.length === 1 ? values[0] : values } : { error: fields(error), ...{ argc: values.length } })
      })
    } catch (thrown) {
      resolve({ thrown: fields(thrown) })
    }
  })
}

/** One call of the promise form: what it resolves to, what it rejects with, what it throws before it returns a promise. */
async function viaPromise (resolver: unknown, method: string, ...args: unknown[]): Promise<Outcome> {
  let pending: unknown
  try {
    pending = (resolver as Loose)[method]!(...args)
  } catch (thrown) {
    return { thrown: fields(thrown) }
  }
  try {
    return { value: await pending }
  } catch (error) {
    return { error: fields(error) }
  }
}

/** A call with exactly these arguments (the callback form's own callback included, or missing), for the calls that must throw. */
function exactly (resolver: unknown, method: string, ...args: unknown[]): Outcome {
  try {
    return { value: (resolver as Loose)[method]!(...args) }
  } catch (thrown) {
    return { thrown: fields(thrown) }
  }
}

/** The questions a server saw, without what differs from run to run (the id, the time). */
function seen (server: TestDnsServer): string[] {
  return server.asked.map((asked) => `${asked.protocol} ${asked.type} ${asked.name} rd=${String(asked.flags === dnsPacket.RECURSION_DESIRED)}`)
}

/**
 * Runs `scenario` against Node's resolver and against the shim's, each with its own copy of the servers (`count` of
 * them, each answering from `handler`), and expects the same outcome and the same questions in the same order.
 */
async function sameAsNode (handler: Handler, scenario: (resolver: unknown, kind: 'callback' | 'promise') => Promise<unknown>, options: { count?: number, tcp?: boolean, tcpFirstChunk?: number, timeout?: number, tries?: number, kind?: 'callback' | 'promise', handlers?: Handler[] } = {}): Promise<{ node: unknown, shim: unknown, asked: string[][] }> {
  const count = options.count ?? 1
  const kind = options.kind ?? 'callback'
  const run = async (make: (config: object) => { setServers: (list: string[]) => void }): Promise<{ result: unknown, asked: string[][] }> => {
    const started = await Promise.all(Array.from({ length: count }, async (_unused, index) => await serve(options.handlers?.[index] ?? handler, { tcp: options.tcp === true, tcpFirstChunk: options.tcpFirstChunk })))
    const resolver = make({ timeout: options.timeout ?? 1000, tries: options.tries ?? 1 })
    resolver.setServers(started.map((server) => `127.0.0.1:${String(server.port)}`))
    const result = await scenario(resolver, kind)
    return { result, asked: started.map(seen) }
  }
  const node = await run((config) => kind === 'callback' ? new nodeDns.Resolver(config) : new nodeDnsPromises.Resolver(config))
  const shim = await run((config) => kind === 'callback' ? new Resolver(config) : new promises.Resolver(config))
  expect(shim.result).toEqual(node.result)
  expect(shim.asked).toEqual(node.asked)
  return { node: node.result, shim: shim.result, asked: shim.asked }
}

const a = (name: string, data: string, ttl = 60): { type: string, name: string, ttl: number, data: string } => ({ type: 'A', name, ttl, data })

/** What the handler of most cases answers, by the name asked. */
const NAMES: Handler = (question) => {
  const { name, type } = question
  switch (name) {
    case 'many.test': return { answers: type === 'AAAA' ? [{ type: 'AAAA', name, ttl: 77, data: '2001:db8::1' }, { type: 'AAAA', name, ttl: 78, data: '2001:db8::0:0:2' }] : [a(name, '10.0.0.1', 60), a(name, '10.0.0.2', 120)] }
    case 'cname.test': return { answers: [{ type: 'CNAME', name, ttl: 30, data: 'many.test' }, a('many.test', '10.0.0.9', 90)] }
    case 'empty.test': return {}
    case 'aaaa-only.test': return { answers: [{ type: 'AAAA', name, ttl: 5, data: '::1' }] }
    case '1.0.0.10.in-addr.arpa': return { answers: [{ type: 'PTR', name, ttl: 5, data: 'host.test' }, { type: 'PTR', name, ttl: 6, data: 'Other.TEST' }] }
    case '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa': return { answers: [{ type: 'PTR', name, ttl: 5, data: 'v6.test' }] }
    default: return { rcode: 3 }
  }
}

const rec = (type: string, name: string, data: unknown, extra: Partial<EncodableAnswer> = {}): EncodableAnswer => ({ type, name, ttl: 60, data, ...extra })

/** The records of one name `RECORDS` answers, whatever the type asked: every type, so `resolveAny` has all of them to join. */
function richRecords (name: string): EncodableAnswer[] {
  return [
    rec('A', name, '10.0.0.1', { ttl: 10 }), rec('A', name, '10.0.0.2', { ttl: 20 }), rec('AAAA', name, '2001:db8::1', { ttl: 11 }),
    rec('MX', name, { preference: 10, exchange: 'mail.test' }), rec('MX', name, { preference: 5, exchange: 'MAIL2.Test' }),
    rec('TXT', name, ['v=spf1', ' -all']), rec('TXT', name, ['single']), rec('TXT', name, ['caf\u00e9']),
    rec('NS', name, 'ns1.test'), rec('NS', name, 'NS2.Test'), rec('CNAME', name, 'alias.test', { ttl: 7 }),
    rec('SOA', name, { mname: 'ns1.test', rname: 'hostmaster.test', serial: 2024010101, refresh: 3600, retry: 600, expire: 86400, minimum: 300 }),
    rec('SRV', name, { priority: 1, weight: 2, port: 8080, target: 'tgt.test' }), rec('PTR', name, 'ptr.test'),
    rec('NAPTR', name, { order: 100, preference: 10, flags: 'S', services: 'SIP+D2U', regexp: '', replacement: '_sip._udp.test' }),
    rec('CAA', name, { flags: 128, tag: 'issue', value: 'ca.test; account=1' }), rec('CAA', name, { flags: 0, tag: 'iodef', value: 'mailto:a@b.test' }),
    rec('TLSA', name, { usage: 3, selector: 1, matchingType: 1, certificate: Buffer.from('0123456789abcdef', 'hex') })
  ]
}

/** What the cases that ask every record type are answered with, by the name asked: a name per case, none of them type-aware. */
const RECORDS: Handler = (question) => {
  const { name } = question
  switch (name) {
    case 'rich.test': return { answers: richRecords(name) }
    case 'mx.test': return { answers: [rec('MX', name, { preference: 20, exchange: 'b.test' }), rec('MX', name, { preference: 0, exchange: '.' }), rec('MX', name, { preference: 65535, exchange: 'c.test' })] }
    case 'soa.test': return { answers: [rec('SOA', name, { mname: 'ns1.test', rname: 'hostmaster.test', serial: 4294967295, refresh: 3600, retry: 2147483648, expire: 86400, minimum: 300 }), rec('SOA', name, { mname: 'second.test', rname: 'x.test', serial: 1, refresh: 1, retry: 1, expire: 1, minimum: 1 })] }
    case 'txt.test': return { answers: [rec('TXT', name, ['a', 'b']), rec('TXT', name, ['']), rec('TXT', name, ['', 'x', '']), rec('TXT', name, [Buffer.from([0xff, 0xfe, 0x41])]), rec('TXT', name, ['x'.repeat(255), 'y'])] }
    case 'a-only.test': return { answers: [rec('A', name, '10.0.0.1')] }
    case 'unreadable.test': return { answers: [rec('A', name, '10.0.0.1'), rec('TXT', name, [])] }
    case 'unreadable-class.test': return { answers: [rec('MX', name, { preference: 1, exchange: 'm.test' }, { class: 'CS' })] }
    case 'nothing.test': return {}
    default: return { rcode: 3 }
  }
}

/** The `resolve<Type>` call that asks for each record type, and the name `RECORDS` answers it with. */
const TYPED_CALLS: ReadonlyArray<readonly [method: string, rrtype: string]> = [
  ['resolveAny', 'ANY'], ['resolve4', 'A'], ['resolve6', 'AAAA'], ['resolveCaa', 'CAA'], ['resolveCname', 'CNAME'], ['resolveMx', 'MX'], ['resolveNaptr', 'NAPTR'],
  ['resolveNs', 'NS'], ['resolvePtr', 'PTR'], ['resolveSoa', 'SOA'], ['resolveSrv', 'SRV'], ['resolveTlsa', 'TLSA'], ['resolveTxt', 'TXT']
]

describe.each(['callback', 'promise'] as const)('a resolver (%s form) asking a server', (kind) => {
  const call = async (resolver: unknown, method: string, ...args: unknown[]): Promise<Outcome> => kind === 'callback' ? await viaCallback(resolver, method, ...args) : await viaPromise(resolver, method, ...args)

  it('answers resolve4, resolve6 and resolvePtr as Node does, with and without { ttl: true }', async () => {
    const { shim } = await sameAsNode(NAMES, async (resolver) => [
      await call(resolver, 'resolve4', 'many.test'),
      await call(resolver, 'resolve4', 'many.test', { ttl: true }),
      await call(resolver, 'resolve4', 'cname.test', { ttl: true }),
      await call(resolver, 'resolve6', 'many.test', { ttl: true }),
      await call(resolver, 'resolve6', 'many.test'),
      await call(resolver, 'resolvePtr', '1.0.0.10.in-addr.arpa'),
      await call(resolver, 'resolvePtr', '1.0.0.10.in-addr.arpa', { ttl: true })
    ], { kind })
    expect((shim as Array<{ value: unknown }>)[1]?.value).toEqual([{ address: '10.0.0.1', ttl: 60 }, { address: '10.0.0.2', ttl: 120 }])
  })

  it('answers resolve(name), resolve(name, "A"), "AAAA" and "PTR" through the same calls', async () => {
    await sameAsNode(NAMES, async (resolver) => [
      await call(resolver, 'resolve', 'many.test'),
      await call(resolver, 'resolve', 'many.test', 'A'),
      await call(resolver, 'resolve', 'many.test', 'AAAA'),
      await call(resolver, 'resolve', '1.0.0.10.in-addr.arpa', 'PTR')
    ].slice(kind === 'callback' ? 0 : 0), { kind })
  })

  it('answers reverse for an IPv4 and an IPv6 address, asking the PTR record of its arpa name', async () => {
    const { asked } = await sameAsNode(NAMES, async (resolver) => [
      await call(resolver, 'reverse', '10.0.0.1'),
      await call(resolver, 'reverse', '2001:db8::1'),
      await call(resolver, 'reverse', '10.0.0.2')
    ], { kind })
    expect(asked[0]).toEqual(['udp PTR 1.0.0.10.in-addr.arpa rd=true', 'udp PTR 1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa rd=true', 'udp PTR 2.0.0.10.in-addr.arpa rd=true'])
  })

  it.each([['an answer with nothing of the type', 'empty.test'], ['an answer of another type', 'aaaa-only.test'], ['a name that is not found', 'nx.test']])('fails %s as Node does', async (_label, name) => {
    await sameAsNode(NAMES, async (resolver) => [await call(resolver, 'resolve4', name), await call(resolver, 'resolvePtr', name)], { kind })
  })

  it.each(Array.from({ length: 16 }, (_unused, rcode) => rcode))('reads rcode %i as Node does', async (rcode) => {
    await sameAsNode(() => ({ rcode }), async (resolver) => [await call(resolver, 'resolve4', 'x.test'), await call(resolver, 'resolve6', 'x.test'), await call(resolver, 'resolvePtr', 'x.test')], { kind })
  })

  it('takes the first answer of the first server that answers, whatever its rcode, and asks no other', async () => {
    const { asked } = await sameAsNode(NAMES, async (resolver) => [await call(resolver, 'resolve4', 'many.test')], {
      count: 2, kind, handlers: [() => ({ rcode: 2 }), NAMES]
    })
    expect(asked.map((questions) => questions.length)).toEqual([1, 0])
  })

  it('goes to the next server when one is silent, and fails ETIMEOUT when every one is, trying each as many times as tries says', async () => {
    const silent: Handler = () => 'drop'
    const recovered = await sameAsNode(NAMES, async (resolver) => [await call(resolver, 'resolve4', 'many.test')], { count: 2, kind, handlers: [silent, NAMES], timeout: 250 })
    expect(recovered.asked.map((questions) => questions.length)).toEqual([1, 1])
    const lost = await sameAsNode(silent, async (resolver) => [await call(resolver, 'resolve4', 'many.test')], { count: 2, kind, tries: 2, timeout: 250 })
    expect(lost.asked.map((questions) => questions.length)).toEqual([2, 2])
    expect(JSON.stringify(lost.shim)).toContain('ETIMEOUT')
  })

  it('asks again over TCP, of the same server, when the answer is truncated', async () => {
    const handler: Handler = (question, _query, protocol) => protocol === 'udp'
      ? { flags: dnsPacket.TRUNCATED_RESPONSE, answers: [a(question.name, '10.0.0.1')] }
      : { answers: [a(question.name, '10.0.0.1'), a(question.name, '10.0.0.2'), a(question.name, '10.0.0.3')] }
    const { asked, shim } = await sameAsNode(handler, async (resolver) => [await call(resolver, 'resolve4', 'big.test')], { kind, tcp: true })
    expect(asked[0]).toEqual(['udp A big.test rd=true', 'tcp A big.test rd=true'])
    expect(shim).toEqual([{ value: ['10.0.0.1', '10.0.0.2', '10.0.0.3'] }])
  })

  it('asks a server that stayed silent after the one that answered, for every later query, as c-ares does', async () => {
    const silent: Handler = () => 'drop'
    const { asked } = await sameAsNode(NAMES, async (resolver) => [
      await call(resolver, 'resolve4', 'many.test'), await call(resolver, 'resolve4', 'many.test'), await call(resolver, 'resolve4', 'many.test')
    ], { count: 2, kind, handlers: [silent, NAMES], timeout: 250 })
    expect(asked.map((questions) => questions.length)).toEqual([1, 3])
  })

  it('sends the names as Node sends them: the root for an empty name, no trailing dot, an address as a name, the case kept', async () => {
    const { asked } = await sameAsNode(() => ({ answers: [a('x', '10.0.0.1')] }), async (resolver) => {
      const out: Outcome[] = []
      for (const name of ['localhost', 'LocalHost.', '', '.', '1.2.3.4', 'Mixed.Case.Test', 'a_b.test', 'a-b.test', '*.test', 'a/b.test', 'ABC\\D.test', 'x.TEST.']) out.push(await call(resolver, 'resolve4', name))
      return out
    }, { kind })
    expect(asked[0]).toEqual(['udp A localhost rd=true', 'udp A localhost rd=true', 'udp A . rd=true', 'udp A . rd=true', 'udp A 1.2.3.4 rd=true', 'udp A mixed.case.test rd=true', 'udp A a_b.test rd=true', 'udp A a-b.test rd=true', 'udp A *.test rd=true', 'udp A a/b.test rd=true', 'udp A abcd.test rd=true', 'udp A x.test rd=true'])
  })

  it('sends a name with non-ASCII characters in punycode and lower case, as Node does', async () => {
    const { asked } = await sameAsNode(() => ({ answers: [a('x', '10.0.0.1')] }), async (resolver) => {
      const out: Outcome[] = []
      for (const name of ['\u00c4BC.test', '\u65e5\u672c.test', '\u00df.test', '\uff21\uff22.test', '\u00e9.']) out.push(await call(resolver, 'resolve4', name))
      return out
    }, { kind })
    expect(asked[0]).toEqual(['udp A xn--bc-uia.test rd=true', 'udp A xn--wgv71a.test rd=true', 'udp A xn--zca.test rd=true', 'udp A ab.test rd=true', 'udp A xn--9ca rd=true'])
  })

  it('refuses before asking a name no resolver sends: an empty label, a label past 63 characters, a space, an IPv6 address', async () => {
    const { asked } = await sameAsNode(() => ({ answers: [a('x', '10.0.0.1')] }), async (resolver) => {
      const out: Outcome[] = []
      for (const name of ['a..b', ' a', 'a b', `${'a'.repeat(64)}.test`, '::1', 'a%b.test', 'a!b.test', 'a:b.test', 'a@b.test', 'a\tb.test', 'a#b.test', 'é%.test', 'é#.test', `${'a'.repeat(250)}.test`]) out.push(await call(resolver, 'resolve4', name), await call(resolver, 'resolvePtr', name))
      return out
    }, { kind })
    expect(asked[0]).toEqual([])
  })

  it('fails a resolver given no list as Node fails one whose resolver is not there: ECONNREFUSED for a query, ENOTFOUND for reverse, EBADNAME first for a bad name', async () => {
    const run = async (resolver: unknown): Promise<Outcome[]> => [
      await call(resolver, 'resolveMx', 'x.test'), await call(resolver, 'resolvePtr', 'x.test'), await call(resolver, 'resolveAny', 'x.test'),
      await call(resolver, 'resolveMx', 'a..b'), await call(resolver, 'reverse', '10.0.0.1'), await call(resolver, 'resolveMx', 'localhost')
    ]
    const make = (): nodeDns.Resolver | nodeDnsPromises.Resolver => {
      const options = { tries: 1, timeout: 500 }
      return kind === 'callback' ? new nodeDns.Resolver(options) : new nodeDnsPromises.Resolver(options)
    }
    const refused = make()
    refused.setServers(['127.0.0.1:1'])
    const expected = await run(refused)
    expect(JSON.stringify(expected)).toContain('ECONNREFUSED')
    expect(await run(kind === 'callback' ? new Resolver() : new promises.Resolver())).toEqual(expected)
    const emptied = make()
    emptied.setServers([])
    const shimEmptied = kind === 'callback' ? new Resolver() : new promises.Resolver()
    ;(shimEmptied as { setServers: (list: string[]) => void }).setServers([])
    expect(await run(shimEmptied)).toEqual(await run(emptied))
  })

  it('fails the calls Node fails at the call: the arguments it checks, and an address that is none', async () => {
    const resolver = kind === 'callback' ? new nodeDns.Resolver() : new nodeDnsPromises.Resolver()
    const shim = kind === 'callback' ? new Resolver() : new promises.Resolver()
    const cases: unknown[][] = kind === 'callback'
      ? [['resolve4'], ['resolve4', 5, () => {}], ['resolve4', 'x'], ['resolve4', 'x', 5], ['resolve4', 'x', {}], ['resolveMx', 'x'], ['resolve'], ['resolve', 'x'], ['resolve', 'x', 'FOO', () => {}], ['resolve', 'x', 5, () => {}], ['resolve', 'x', 'a', () => {}], ['resolve', 'x', 'A'], ['reverse', 'x', () => {}], ['reverse', 5, () => {}], ['reverse', '10.0.0.1'], ['reverse', '1.2.3', () => {}], ['reverse', '256.1.1.1', () => {}]]
      : [['resolve4'], ['resolve4', 5], ['resolveMx', 5], ['resolve'], ['resolve', 'x', 'FOO'], ['resolve', 'x', 5], ['resolve', 'x', null], ['reverse', 'x'], ['reverse', 5], ['reverse', '1.2.3'], ['reverse', '256.1.1.1']]
    for (const [method, ...args] of cases) {
      const run = async (target: unknown): Promise<Outcome> => kind === 'callback' ? exactly(target, method as string, ...args) : await viaPromise(target, method as string, ...args)
      const expected = numberedAsLinux(await run(resolver))
      expect(await run(shim), `${method as string}(${JSON.stringify(args)})`).toEqual(expected)
      expect('thrown' in expected || 'error' in expected, `${method as string}(${JSON.stringify(args)}) is a failure`).toBe(true)
    }
  })

  it('answers every record type in the shape Node gives it, the typed calls and resolve(name, rrtype) alike', async () => {
    const { node, shim } = await sameAsNode(RECORDS, async (resolver) => {
      const out: Outcome[] = []
      for (const [method, rrtype] of TYPED_CALLS) out.push(await call(resolver, method, 'rich.test'), await call(resolver, 'resolve', 'rich.test', rrtype))
      out.push(await call(resolver, 'resolveMx', 'mx.test'), await call(resolver, 'resolveSoa', 'soa.test'), await call(resolver, 'resolveTxt', 'txt.test'), await call(resolver, 'resolveAny', 'txt.test'))
      return out
    }, { kind })
    // The comparison inside sameAsNode is the lenient one; this one also tells a hole from `undefined` and a member that is missing from one that is `undefined`.
    expect(shim).toStrictEqual(node)
    const outcomes = shim as Array<{ value: unknown }>
    const atEnd = outcomes.length - 4
    expect(outcomes[atEnd]?.value).toStrictEqual([{ priority: 20, exchange: 'b.test', type: 'MX' }, { priority: 0, exchange: '', type: 'MX' }, { priority: 65535, exchange: 'c.test', type: 'MX' }])
    expect(outcomes[atEnd + 1]?.value).toMatchObject({ serial: 4294967295, retry: -2147483648, type: undefined })
    const texts = outcomes[atEnd + 2]?.value as string[][]
    expect(texts.slice(0, 3)).toStrictEqual([['a', 'b'], [''], ['', 'x', '']])
    expect(texts[4]).toStrictEqual(['x'.repeat(255), 'y'])
  })

  it('gives the time to live of A and AAAA alone: { ttl: true } changes no other type\'s answer', async () => {
    const { shim } = await sameAsNode(RECORDS, async (resolver) => {
      const out: Outcome[] = []
      for (const [method] of TYPED_CALLS) out.push(await call(resolver, method, 'rich.test', { ttl: true }))
      return out
    }, { kind })
    const plain = await sameAsNode(RECORDS, async (resolver) => {
      const out: Outcome[] = []
      for (const [method] of TYPED_CALLS) out.push(await call(resolver, method, 'rich.test'))
      return out
    }, { kind })
    const withTtl = shim as Array<{ value: unknown }>
    const without = plain.shim as Array<{ value: unknown }>
    TYPED_CALLS.forEach(([method], index) => {
      if (method === 'resolve4' || method === 'resolve6') expect(withTtl[index]?.value, method).not.toEqual(without[index]?.value)
      else expect(withTtl[index], method).toStrictEqual(without[index])
    })
  })

  it('fails a response it cannot read EBADRESP, and one with no record of the type as Node does: ENODATA, or an empty answer, or EBADRESP for resolveSoa', async () => {
    const { shim } = await sameAsNode(RECORDS, async (resolver) => {
      const out: Outcome[] = []
      for (const name of ['unreadable.test', 'unreadable-class.test', 'nothing.test', 'a-only.test', 'nx.test']) for (const [method] of TYPED_CALLS) out.push(await call(resolver, method, name))
      return out
    }, { kind })
    const outcomes = shim as Array<{ error?: { code: string }, value?: unknown }>
    const at = (name: number, method: string): { error?: { code: string }, value?: unknown } => outcomes[name * TYPED_CALLS.length + TYPED_CALLS.findIndex(([called]) => called === method)] as { error?: { code: string }, value?: unknown }
    // One record the resolver cannot read fails every call, whatever the type asked.
    for (const [method] of TYPED_CALLS) expect(at(0, method).error?.code, `unreadable.test ${method}`).toBe('EBADRESP')
    expect(at(1, 'resolveMx').error?.code).toBe('EBADRESP')
    expect(at(2, 'resolveMx').error?.code).toBe('ENODATA')
    // A response of another type: an empty array for the types that allow one, ENODATA for A and NS, EBADRESP for SOA.
    expect(at(3, 'resolveMx').value).toStrictEqual([])
    expect(at(3, 'resolveNs').error?.code).toBe('ENODATA')
    expect(at(3, 'resolveSoa').error?.code).toBe('EBADRESP')
  })

  it('lets cancel() fail every query in flight with ECANCELLED, and answers the next as usual', async () => {
    const handler: Handler = (question) => question.name === 'slow.test' ? 'drop' : NAMES(question, undefined as never, 'udp')
    const scenario = async (resolver: unknown): Promise<unknown> => {
      const pending = [call(resolver, 'resolve4', 'slow.test'), call(resolver, 'resolveMx', 'slow.test'), call(resolver, 'reverse', '10.0.0.9')]
      await new Promise((resolve) => setTimeout(resolve, 60))
      ;(resolver as { cancel: () => void }).cancel()
      return [await Promise.all(pending), await call(resolver, 'resolve4', 'many.test')]
    }
    const { shim } = await sameAsNode(handler, scenario, { kind, timeout: 5000 })
    expect(JSON.stringify(shim)).toContain('ECANCELLED')
  })
})

describe('the order a channel asks its servers in', () => {
  it('goes by how many times in a row each server failed, the first of the list on a tie, and a server that answers starts again at none', async () => {
    const modes = { w: { silent: true }, x: { silent: true } }
    const handlerOf = (mode: { silent: boolean }): Handler => (question, query, protocol) => mode.silent ? 'drop' : NAMES(question, query, protocol)
    const { asked } = await sameAsNode(NAMES, async (resolver) => {
      const out: Outcome[] = []
      const query = async (): Promise<void> => { out.push(await viaCallback(resolver, 'resolve4', 'many.test')) }
      modes.w.silent = true
      modes.x.silent = true
      // Both silent: w, then x, each with one failure.
      await query()
      // x answers: w is asked first and fails again (two failures), x answers and is back at none, so it is asked alone after.
      modes.x.silent = false
      await query()
      await query()
      // Both silent: x has fewer failures than w, so it is asked twice (two each), and with the counts level w is first.
      modes.x.silent = true
      await query()
      modes.x.silent = false
      await query()
      await query()
      return out
    }, { count: 2, kind: 'callback', handlers: [handlerOf(modes.w), handlerOf(modes.x)], timeout: 250 })
    expect(asked.map((questions) => questions.length)).toEqual([3, 7])
  })
})

describe('a TCP answer that arrives in pieces', () => {
  const truncated: Handler = (question, _query, protocol) => protocol === 'udp'
    ? { flags: dnsPacket.TRUNCATED_RESPONSE, answers: [a(question.name, '10.0.0.1')] }
    : { answers: [a(question.name, '10.0.0.1'), a(question.name, '10.0.0.2'), a(question.name, '10.0.0.3')] }

  it.each([1, 2, 3, 20])('reads an answer whose first chunk is %i bytes, as Node does', async (first) => {
    const { shim, asked } = await sameAsNode(truncated, async (resolver) => [await viaCallback(resolver, 'resolve4', 'big.test')], { tcp: true, tcpFirstChunk: first })
    expect(shim).toEqual([{ value: ['10.0.0.1', '10.0.0.2', '10.0.0.3'] }])
    expect(asked[0]).toEqual(['udp A big.test rd=true', 'tcp A big.test rd=true'])
  })
})

describe('what the shim does with a socket', () => {
  it('closes the UDP socket it bound when its queries are done, and binds one for a burst of queries once', async () => {
    const server = await serve(NAMES)
    const resolver = new Resolver({ timeout: 250, tries: 1 })
    resolver.setServers([`127.0.0.1:${String(server.port)}`])
    await Promise.all([viaCallback(resolver, 'resolve4', 'many.test'), viaCallback(resolver, 'resolve6', 'many.test'), viaCallback(resolver, 'resolvePtr', '1.0.0.10.in-addr.arpa')])
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(sockets).toHaveLength(1)
    expect(sockets.every((socket) => socket.closed)).toBe(true)
    await viaCallback(resolver, 'resolve4', 'many.test')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(sockets).toHaveLength(2)
    expect(sockets.every((socket) => socket.closed)).toBe(true)
  })

  it('ignores a datagram with another id, and one from another port, and takes the answer that follows', async () => {
    const real = createSocket('udp4')
    const stray = createSocket('udp4')
    await Promise.all([new Promise<void>((resolve) => { real.bind(0, '127.0.0.1', resolve) }), new Promise<void>((resolve) => { stray.bind(0, '127.0.0.1', resolve) })])
    real.on('message', (message, from) => {
      const query = dnsPacket.decode(message)
      const reply = (id: number, address: string): Buffer => dnsPacket.encode({ type: 'response', id, flags: dnsPacket.RECURSION_DESIRED, questions: query.questions, answers: [a('x.test', address)] })
      real.send(reply((query.id + 1) & 0xffff, '9.9.9.9'), from.port, from.address)
      stray.send(reply(query.id, '8.8.8.8'), from.port, from.address)
      real.send(Buffer.from([1, 2, 3]), from.port, from.address)
      setTimeout(() => { real.send(reply(query.id, '10.0.0.1'), from.port, from.address) }, 30)
    })
    try {
      const resolver = new Resolver({ timeout: 2000, tries: 1 })
      resolver.setServers([`127.0.0.1:${String((real.address() as { port: number }).port)}`])
      expect(await viaCallback(resolver, 'resolve4', 'x.test')).toEqual({ value: ['10.0.0.1'] })
    } finally {
      real.close()
      stray.close()
    }
  })

  it('takes a response that repeats no question only for FORMERR', async () => {
    const real = createSocket('udp4')
    await new Promise<void>((resolve) => { real.bind(0, '127.0.0.1', resolve) })
    real.on('message', (message, from) => {
      const query = dnsPacket.decode(message)
      const reply = (questions: typeof query.questions, address: string): Buffer => dnsPacket.encode({ type: 'response', id: query.id, flags: dnsPacket.RECURSION_DESIRED, questions, answers: [a('x.test', address)] })
      real.send(reply([], '9.9.9.9'), from.port, from.address)
      setTimeout(() => { real.send(reply(query.questions, '10.0.0.1'), from.port, from.address) }, 30)
    })
    try {
      const resolver = new Resolver({ timeout: 2000, tries: 1 })
      resolver.setServers([`127.0.0.1:${String((real.address() as { port: number }).port)}`])
      expect(await viaCallback(resolver, 'resolve4', 'x.test')).toEqual({ value: ['10.0.0.1'] })
    } finally {
      real.close()
    }
  })

  it('refuses a name with a slash and a character outside ASCII rather than asking for the part before the slash', async () => {
    const server = await serve(NAMES)
    const resolver = new Resolver({ timeout: 250, tries: 1 })
    resolver.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await viaCallback(resolver, 'resolve4', 'many.test/\u00e9.trusted.test')).toMatchObject({ error: { code: 'EBADNAME' } })
    expect(server.asked).toEqual([])
  })

  it('reads a datagram that is no message as the server\'s bad answer, and tries the next try', async () => {
    const real = createSocket('udp4')
    await new Promise<void>((resolve) => { real.bind(0, '127.0.0.1', resolve) })
    real.on('message', (message, from) => { real.send(Buffer.concat([message.subarray(0, 2), Buffer.from([0x81])]), from.port, from.address) })
    try {
      const resolver = new Resolver({ timeout: 250, tries: 1 })
      resolver.setServers([`127.0.0.1:${String((real.address() as { port: number }).port)}`])
      expect(await viaCallback(resolver, 'resolve4', 'x.test')).toMatchObject({ error: { code: 'EBADRESP', syscall: 'queryA', hostname: 'x.test' } })
    } finally {
      real.close()
    }
  })

  it('fails with the browser\'s refusal, as it came and without a retry, when the site may not bind a UDP socket', async () => {
    let binds = 0
    installBroker({ udpBind: async () => { binds++; throw Object.assign(new Error('no grant'), { name: 'OrivonError', code: 'denied' }) } })
    const resolver = new Resolver({ timeout: 250, tries: 3 })
    resolver.setServers(['127.0.0.1:9', '10.255.255.1'])
    const outcome = await viaCallback(resolver, 'resolve4', 'x.test') as { error: { code: string, message: string } }
    expect(outcome.error.code).toBe('EACCES')
    expect(outcome.error.message).toMatch(/^bind EACCES/)
    expect(binds).toBe(1)
  })
})

describe('a Resolver is built as Node builds it', () => {
  const shapeOf = (Class: { new (...args: never[]): object, name: string, length: number }): unknown => {
    const prototype = Class.prototype as object
    const base = Object.getPrototypeOf(prototype) as object
    const describeMethods = (target: object): unknown => Object.getOwnPropertyNames(target).map((name) => {
      const value = (target as Record<string, unknown>)[name]
      return [name, typeof value, typeof value === 'function' ? (value as { name: string }).name : undefined, typeof value === 'function' ? (value as { length: number }).length : undefined, Object.getOwnPropertyDescriptor(target, name)?.enumerable]
    })
    return { name: Class.name, length: Class.length, own: Object.keys(new (Class as unknown as new () => object)()), prototype: describeMethods(prototype), base: describeMethods(base), baseName: (base.constructor as { name: string }).name === 'ResolverBase' }
  }

  it('has the methods of Node\'s, named and measured as they are, in Node\'s order, on dns and on dns.promises', () => {
    expect(shapeOf(Resolver as never)).toEqual(shapeOf(nodeDns.Resolver as never))
    expect(shapeOf(promises.Resolver as never)).toEqual(shapeOf(nodeDnsPromises.Resolver as never))
  })

  it('is a class: it cannot be called without new, and an instance is one of its class and holds a _handle', () => {
    expect(() => (Resolver as unknown as () => unknown)()).toThrow("Class constructor Resolver cannot be invoked without 'new'")
    expect(new Resolver()).toBeInstanceOf(Resolver)
    expect(new promises.Resolver()).toBeInstanceOf(promises.Resolver)
    expect(new Resolver() instanceof (promises.Resolver as unknown as new () => object)).toBe(false)
  })

  const options: Array<[string, unknown]> = [
    ['timeout -2', { timeout: -2 }], ['timeout 1.5', { timeout: 1.5 }], ['timeout a string', { timeout: '5' }], ['timeout null', { timeout: null }],
    ['timeout 0', { timeout: 0 }], ['timeout past int32', { timeout: 2 ** 31 }], ['tries 0', { tries: 0 }], ['tries 1.5', { tries: 1.5 }], ['tries a string', { tries: 'x' }],
    ['tries null', { tries: null }], ['maxTimeout -1', { maxTimeout: -1 }], ['maxTimeout 1.5', { maxTimeout: 1.5 }], ['maxTimeout past uint32', { maxTimeout: 2 ** 32 }],
    ['a number', 5], ['a string', 'x'], ['null', null], ['undefined', undefined], ['an array', []], ['a function', () => {}], ['every option valid', { timeout: 1000, tries: 2, maxTimeout: 5000 }]
  ]

  it.each(options)('takes the options %s as Node does', (_label, value) => {
    const outcomeOf = (make: () => unknown): unknown => { try { make(); return 'made' } catch (error) { return fields(error) } }
    expect(outcomeOf(() => new Resolver(value))).toEqual(outcomeOf(() => new nodeDns.Resolver(value as never)))
    expect(outcomeOf(() => new promises.Resolver(value))).toEqual(outcomeOf(() => new nodeDnsPromises.Resolver(value as never)))
  })

  const addresses: unknown[][] = [['1.2.3.4'], ['1.2.3.4', '::1'], ['1.2.3.4', undefined], ['bad'], [1], ['1.2.3.4', 1], [], ['::1'], ['1.2.3.4', 'bad'], ['', ''], ['0.0.0.0'], ['1.2.3.4', null], ['::1', '::1'], ['1.2.3.4', '1.2.3.5'], ['::1', '1.2.3.4']]

  it.each(addresses)('checks setLocalAddress(%j) as Node does', (...args) => {
    const outcomeOf = (make: () => unknown): unknown => { try { return { value: make() } } catch (error) { return fields(error) } }
    expect(outcomeOf(() => (new Resolver() as unknown as Loose).setLocalAddress!(...args))).toEqual(outcomeOf(() => (new nodeDns.Resolver() as unknown as Loose).setLocalAddress!(...args)))
  })
})

describe('the default resolver of the module', () => {
  afterEach(() => { dns.setServers([]) })

  // First in this block: the module's resolver has been given no list until a test below sets one.
  it('asks no server before setServers: resolve4 goes to the browser\'s lookup, and every other type fails ECONNREFUSED', async () => {
    expect(dns.getServers()).toEqual([])
    expect(await viaCallback(dns, 'resolveMx', 'x.test')).toMatchObject({ error: { code: 'ECONNREFUSED', syscall: 'queryMx', hostname: 'x.test' } })
    expect(await viaCallback(dns, 'resolve4', 'x.test')).toMatchObject({ error: { code: 'ENOTFOUND', syscall: 'queryA' } })
  })

  it('asks the servers the app set, through dns.resolvePtr, dns.reverse and dns.promises.resolvePtr, and answers an address with the lookup until then', async () => {
    const server = await serve(NAMES)
    dns.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await viaCallback(dns, 'resolvePtr', '1.0.0.10.in-addr.arpa')).toEqual({ value: ['host.test', 'Other.TEST'] })
    expect(await viaCallback(dns, 'reverse', '10.0.0.1')).toEqual({ value: ['host.test', 'Other.TEST'] })
    expect(await viaPromise(promises, 'resolvePtr', '1.0.0.10.in-addr.arpa')).toEqual({ value: ['host.test', 'Other.TEST'] })
    expect(await viaCallback(dns, 'resolve4', 'many.test')).toEqual({ value: ['10.0.0.1', '10.0.0.2'] })
    expect(seen(server)).toEqual(['udp PTR 1.0.0.10.in-addr.arpa rd=true', 'udp PTR 1.0.0.10.in-addr.arpa rd=true', 'udp PTR 1.0.0.10.in-addr.arpa rd=true', 'udp A many.test rd=true'])
  })

  it('is changed by dns.promises.setServers for the promise form alone', async () => {
    const server = await serve(NAMES)
    promises.setServers([`127.0.0.1:${String(server.port)}`])
    expect(await viaPromise(promises, 'resolvePtr', '1.0.0.10.in-addr.arpa')).toEqual({ value: ['host.test', 'Other.TEST'] })
    expect(await viaCallback(dns, 'resolvePtr', '1.0.0.10.in-addr.arpa')).toMatchObject({ error: { code: 'UNKNOWN_ARES_ERROR' } })
  })
})
