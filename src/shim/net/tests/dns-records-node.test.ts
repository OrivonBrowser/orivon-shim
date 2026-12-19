// shapeAnswers beside Node's own resolver, record type by record type. A DNS server in this process (a UDP socket from
// node:dgram answering with dns-packet) holds messages by name; Node's `dns.Resolver`, pointed at it, asks every
// `resolve<Type>` call for each; the message the server sent, read back by dns-packet as the shim's client reads it,
// goes through shapeAnswers; and the two answers (or the two error codes) must be deep-equal, down to which array
// holes and which `undefined` members Node leaves. A failing case prints both. The last test draws hundreds of
// messages from a seeded generator, so a rule the named cases miss shows up as a difference.

import { createSocket, type Socket } from 'node:dgram'
import { Resolver } from 'node:dns'
import { inspect } from 'node:util'
import dnsPacket from 'dns-packet'
import type { EncodableAnswer } from 'dns-packet'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BadResponseError, NoDataError, shapeAnswers } from '../dns-records.js'

/** The three sections of a response. */
interface Message { answers: EncodableAnswer[], authorities?: EncodableAnswer[], additionals?: EncodableAnswer[] }

/** Messages are built afresh for every query: dns-packet rewrites the data of a record it encodes. */
type Zone = Map<string, () => Message>

/** One call of Node's resolver, and the record type the shim shapes it as. */
interface Call { call: 'resolve4' | 'resolve6' | 'resolveCname' | 'resolveMx' | 'resolveNs' | 'resolvePtr' | 'resolveSoa' | 'resolveSrv' | 'resolveTxt' | 'resolveCaa' | 'resolveNaptr' | 'resolveTlsa' | 'resolveAny', rrtype: string, ttl: boolean }

const CALLS: Call[] = [
  { call: 'resolve4', rrtype: 'A', ttl: false },
  { call: 'resolve4', rrtype: 'A', ttl: true },
  { call: 'resolve6', rrtype: 'AAAA', ttl: false },
  { call: 'resolve6', rrtype: 'AAAA', ttl: true },
  { call: 'resolveCname', rrtype: 'CNAME', ttl: false },
  { call: 'resolveMx', rrtype: 'MX', ttl: false },
  { call: 'resolveNs', rrtype: 'NS', ttl: false },
  { call: 'resolvePtr', rrtype: 'PTR', ttl: false },
  { call: 'resolveSoa', rrtype: 'SOA', ttl: false },
  { call: 'resolveSrv', rrtype: 'SRV', ttl: false },
  { call: 'resolveTxt', rrtype: 'TXT', ttl: false },
  { call: 'resolveCaa', rrtype: 'CAA', ttl: false },
  { call: 'resolveNaptr', rrtype: 'NAPTR', ttl: false },
  { call: 'resolveTlsa', rrtype: 'TLSA', ttl: false },
  { call: 'resolveAny', rrtype: 'ANY', ttl: false }
]

type Outcome = { value: unknown } | { code: string }

let socket: Socket
let resolver: Resolver
let zone: Zone = new Map()
let lastWire: Buffer = Buffer.alloc(0)

beforeAll(async () => {
  socket = createSocket('udp4')
  socket.on('message', (message, remote) => {
    const query = dnsPacket.decode(message)
    const found = zone.get(query.questions[0]?.name.toLowerCase() ?? '')?.() ?? { answers: [] }
    lastWire = dnsPacket.encode({
      type: 'response',
      id: query.id,
      flags: dnsPacket.RECURSION_DESIRED | dnsPacket.RECURSION_AVAILABLE,
      questions: query.questions,
      answers: found.answers,
      authorities: found.authorities ?? [],
      additionals: found.additionals ?? []
    })
    socket.send(lastWire, remote.port, remote.address)
  })
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
  resolver = new Resolver({ timeout: 3000, tries: 1 })
  resolver.setServers([`127.0.0.1:${socket.address().port}`])
})

afterAll(async () => {
  await new Promise<void>((resolve) => socket.close(() => resolve()))
})

/** What Node's resolver answers for `name` and the call. */
async function askNode (name: string, { call, ttl }: Call): Promise<Outcome> {
  return await new Promise((resolve) => {
    const done = (error: NodeJS.ErrnoException | null, value: unknown): void => { resolve(error === null ? { value } : { code: error.code ?? error.message }) }
    if (call === 'resolve4' || call === 'resolve6') resolver[call](name, { ttl }, done)
    else resolver[call](name, done)
  })
}

/** What the shim shapes the message the server sent last into. */
function askShim ({ rrtype, ttl }: Call): Outcome {
  try {
    return { value: shapeAnswers(rrtype, dnsPacket.decode(lastWire), { ttl }) }
  } catch (error) {
    if (error instanceof NoDataError) return { code: 'ENODATA' }
    if (error instanceof BadResponseError) return { code: 'EBADRESP' }
    throw error
  }
}

/** The differences between Node and the shim for every call on `name`, each as a line to read. */
async function differences (name: string, only?: readonly string[]): Promise<string[]> {
  const found: string[] = []
  for (const call of CALLS) {
    if (only !== undefined && !only.includes(call.rrtype)) continue
    const node = await askNode(name, call)
    const shim = askShim(call)
    try {
      expect(shim).toStrictEqual(node)
    } catch {
      found.push(`${name} ${call.call}${call.ttl ? ' (ttl)' : ''}: Node ${show(node)} / shim ${show(shim)}`)
    }
  }
  return found
}

function show (outcome: Outcome): string {
  return 'code' in outcome ? outcome.code : inspect(outcome.value, { depth: 6, breakLength: Infinity })
}

/** Registers `message` under `name` and checks every call on it. */
async function agree (name: string, message: () => Message, only?: readonly string[]): Promise<void> {
  zone.set(name.toLowerCase(), message)
  expect(await differences(name, only)).toEqual([])
}

const rec = (type: string, name: string, data: unknown, extra: Partial<EncodableAnswer> = {}): EncodableAnswer => ({ type, name, ttl: 60, data, ...extra })
const mx = (name: string, preference: number, exchange: string, extra: Partial<EncodableAnswer> = {}): EncodableAnswer => rec('MX', name, { preference, exchange }, extra)
const caa = (name: string, flags: number, tag: string, value: string): EncodableAnswer => rec('CAA', name, { flags, tag, value })
const tlsa = (name: string, hex: string, usage = 3): EncodableAnswer => rec('TLSA', name, { usage, selector: 1, matchingType: 1, certificate: Buffer.from(hex, 'hex') })
const soa = (name: string, fields: Partial<Record<'mname' | 'rname' | 'serial' | 'refresh' | 'retry' | 'expire' | 'minimum', string | number>> = {}): EncodableAnswer =>
  rec('SOA', name, { mname: 'ns1.test', rname: 'hostmaster.test', serial: 2024010101, refresh: 3600, retry: 600, expire: 86400, minimum: 300, ...fields })
const naptr = (name: string, fields: Record<string, string | number> = {}): EncodableAnswer =>
  rec('NAPTR', name, { order: 100, preference: 10, flags: 'S', services: 'SIP+D2U', regexp: '', replacement: '_sip._udp.test', ...fields })
const srv = (name: string, priority: number, weight: number, port: number, target: string): EncodableAnswer => rec('SRV', name, { priority, weight, port, target })
const txt = (name: string, strings: Array<string | Buffer>, extra: Partial<EncodableAnswer> = {}): EncodableAnswer => rec('TXT', name, [...strings], extra)

describe('shapeAnswers beside Node: one record type at a time', () => {
  it('MX, NS, CNAME and PTR: names as written, the order of the answer, the root as the empty string', async () => {
    await agree('mx.test', () => ({ answers: [mx('mx.test', 10, 'mail.test'), mx('mx.test', 5, 'MAIL2.Test'), mx('mx.test', 65535, '.')] }))
    await agree('ns.test', () => ({ answers: [rec('NS', 'ns.test', 'ns1.test'), rec('NS', 'ns.test', 'NS2.Test'), rec('NS', 'ns.test', '.')] }))
    await agree('cname.test', () => ({ answers: [rec('CNAME', 'cname.test', 'target.test')] }))
    await agree('cname-root.test', () => ({ answers: [rec('CNAME', 'cname-root.test', '.')] }))
    await agree('ptr.test', () => ({ answers: [rec('PTR', 'ptr.test', 'host.test'), rec('PTR', 'ptr.test', '.')] }))
  })

  it('CNAME gives the target of the first CNAME record, or the name asked when the answer has addresses and no CNAME', async () => {
    await agree('chain.test', () => ({ answers: [rec('CNAME', 'chain.test', 'x.test'), rec('CNAME', 'x.test', 'y.test'), rec('A', 'y.test', '1.1.1.1')] }))
    await agree('chain-reversed.test', () => ({ answers: [rec('CNAME', 'x.test', 'y.test'), rec('CNAME', 'chain-reversed.test', 'x.test')] }))
    await agree('two-aliases.test', () => ({ answers: [rec('CNAME', 'two-aliases.test', 'x.test'), rec('CNAME', 'two-aliases.test', 'w.test')] }))
    await agree('a-only.test', () => ({ answers: [rec('A', 'other.test', '1.1.1.1')] }))
    await agree('Mixed-Case.Test', () => ({ answers: [rec('A', 'Mixed-Case.Test', '1.1.1.1')] }))
    await agree('aaaa-only.test', () => ({ answers: [rec('AAAA', 'aaaa-only.test', '::1')] }))
    await agree('mx-only.test', () => ({ answers: [mx('mx-only.test', 1, 'm.test')] }))
  })

  it('SOA is one object, the first of the answer, with 32-bit signed intervals and a type that is undefined', async () => {
    await agree('soa.test', () => ({ answers: [soa('soa.test')] }))
    await agree('soa-two.test', () => ({ answers: [soa('soa-two.test', { mname: 'first.test' }), soa('soa-two.test', { mname: 'second.test' })] }))
    await agree('soa-big.test', () => ({ answers: [soa('soa-big.test', { serial: 4294967295, refresh: 4294967295, retry: 2147483648, expire: 2147483647, minimum: 4294967295 })] }))
    await agree('soa-root.test', () => ({ answers: [soa('soa-root.test', { mname: '.', rname: '.', serial: 0, refresh: 0, retry: 0, expire: 0, minimum: 0 })] }))
  })

  it('SRV and NAPTR: the members and their order, a type on each SRV and none on a NAPTR, the root as the empty string', async () => {
    await agree('srv.test', () => ({ answers: [srv('srv.test', 1, 2, 8080, 'tgt.test'), srv('srv.test', 65535, 65535, 65535, '.'), srv('srv.test', 0, 0, 0, 'Tgt2.Test')] }))
    await agree('naptr.test', () => ({ answers: [naptr('naptr.test'), naptr('naptr.test', { order: 65535, preference: 65535, flags: '', services: '', regexp: '', replacement: '.' }), naptr('naptr.test', { flags: 'A', services: 'a', regexp: '!^.*$!sip:x@y!i', replacement: 'x.test' })] }))
  })

  it('TXT: each record is an array of strings, one character to a byte, empty strings kept', async () => {
    await agree('txt.test', () => ({ answers: [txt('txt.test', ['a', 'b']), txt('txt.test', ['single']), txt('txt.test', ['']), txt('txt.test', ['', 'x', ''])] }))
    await agree('txt-bytes.test', () => ({ answers: [txt('txt-bytes.test', [Buffer.from([0xff, 0xfe, 0x41])]), txt('txt-bytes.test', [Buffer.from([0, 255, 10])]), txt('txt-bytes.test', ['héllo wörld €'])] }))
    await agree('txt-long.test', () => ({ answers: [txt('txt-long.test', ['x'.repeat(255), 'y'.repeat(10)])] }))
  })

  it('CAA: the flags byte is `critical`, the tag names the member that holds the value, the value is read byte by byte', async () => {
    await agree('caa.test', () => ({ answers: [caa('caa.test', 0, 'issue', 'ca.test; account=1'), caa('caa.test', 128, 'iodef', 'mailto:a@b.test'), caa('caa.test', 1, 'contactemail', 'a@b.test'), caa('caa.test', 255, 'ISSUE', 'upper'), caa('caa.test', 0, 'is sue', ';')] }))
    await agree('caa-bytes.test', () => ({ answers: [caa('caa-bytes.test', 0, 'issue', 'é'), caa('caa-bytes.test', 0, 'issue', 'p\u0001q\nr\u007f')] }))
    await agree('caa-tag-type.test', () => ({ answers: [caa('caa-tag-type.test', 7, 'type', 'x'), caa('caa-tag-type.test', 7, 'critical', 'y'), caa('caa-tag-type.test', 7, '__proto__', 'z'), caa('caa-tag-type.test', 7, 'constructor', 'w'), caa('caa-tag-type.test', 7, '1', 'num')] }))
  })

  it('TLSA: the members Node names, a standalone ArrayBuffer of the certificate data, a hole for each record before a TLSA one', async () => {
    await agree('tlsa.test', () => ({ answers: [tlsa('tlsa.test', '0123456789abcdef'), tlsa('tlsa.test', '00', 255)] }))
    await agree('tlsa-holes.test', () => ({ answers: [rec('A', 'tlsa-holes.test', '1.1.1.1'), tlsa('tlsa-holes.test', 'aa'), rec('CNAME', 'tlsa-holes.test', 'x.test'), tlsa('tlsa-holes.test', 'bb')] }))
    const big = 'ab'.repeat(300)
    await agree('tlsa-big.test', () => ({ answers: [rec('TXT', 'tlsa-big.test', ['t']), tlsa('tlsa-big.test', big)] }))
  })

  it('the time to live is in the answers of A and AAAA only, the smaller of the record\'s and every CNAME\'s', async () => {
    await agree('ttl.test', () => ({ answers: [rec('A', 'ttl.test', '1.1.1.1', { ttl: 100 }), rec('AAAA', 'ttl.test', '::1', { ttl: 50 }), mx('ttl.test', 1, 'm.test', { ttl: 5 }), rec('NS', 'ttl.test', 'n.test', { ttl: 5 })] }))
    await agree('ttl-alias.test', () => ({ answers: [rec('CNAME', 'ttl-alias.test', 'x.test', { ttl: 9 }), rec('CNAME', 'x.test', 'y.test', { ttl: 4 }), rec('AAAA', 'y.test', '::1', { ttl: 30 }), rec('AAAA', 'y.test', '::2', { ttl: 2 })] }))
  })
})

describe('shapeAnswers beside Node: ANY', () => {
  it('joins every type\'s answer in Node\'s order, whatever the order of the message, with a type on each entry but the TLSA ones', async () => {
    await agree('any-everything.test', () => ({
      answers: [
        rec('A', 'any-everything.test', '1.2.3.4', { ttl: 10 }), rec('AAAA', 'any-everything.test', '::1', { ttl: 11 }), mx('any-everything.test', 5, 'mx.test'),
        txt('any-everything.test', ['t']), rec('NS', 'any-everything.test', 'ns.test'), rec('CNAME', 'any-everything.test', 'c.test', { ttl: 7 }),
        soa('any-everything.test'), rec('PTR', 'any-everything.test', 'p.test'), srv('any-everything.test', 1, 2, 3, 's.test'), naptr('any-everything.test'),
        caa('any-everything.test', 0, 'issue', 'ca.test'), tlsa('any-everything.test', 'abcd'), rec('HINFO', 'any-everything.test', { cpu: 'x', os: 'y' })
      ]
    }), ['ANY'])
    await agree('any-order.test', () => ({ answers: [txt('any-order.test', ['t']), rec('A', 'any-order.test', '1.1.1.1', { ttl: 3 }), mx('any-order.test', 1, 'a.test'), rec('A', 'any-order.test', '2.2.2.2', { ttl: 4 }), mx('any-order.test', 0, 'b.test')] }), ['ANY'])
  })

  it('gives the CNAME instead of the A records, and the addresses of AAAA with the CNAME\'s time to live', async () => {
    await agree('any-cname-a.test', () => ({ answers: [rec('CNAME', 'any-cname-a.test', 'x.test', { ttl: 9 }), rec('A', 'x.test', '1.1.1.1', { ttl: 100 })] }), ['ANY'])
    await agree('any-cname-aaaa.test', () => ({ answers: [rec('CNAME', 'any-cname-aaaa.test', 'x.test', { ttl: 9 }), rec('AAAA', 'x.test', '::1', { ttl: 30 })] }), ['ANY'])
    await agree('any-cname-chain.test', () => ({ answers: [rec('CNAME', 'any-cname-chain.test', 'x.test', { ttl: 9 }), rec('CNAME', 'x.test', 'y.test', { ttl: 4 })] }), ['ANY'])
  })

  it('leaves a hole in front of a TLSA entry for each record of the message before it, counted from the entries before', async () => {
    await agree('any-tlsa.test', () => ({ answers: [rec('CNAME', 'any-tlsa.test', 'x.test'), txt('any-tlsa.test', ['a']), tlsa('any-tlsa.test', 'aa'), caa('any-tlsa.test', 0, 'issue', 'c')] }), ['ANY'])
    await agree('any-tlsa-first.test', () => ({ answers: [tlsa('any-tlsa-first.test', 'aa'), mx('any-tlsa-first.test', 1, 'm.test'), tlsa('any-tlsa-first.test', 'bb')] }), ['ANY'])
  })

  it('is an empty array for a message of records it has no entry for, and a rejected message for an empty answer section', async () => {
    await agree('any-hinfo.test', () => ({ answers: [rec('HINFO', 'any-hinfo.test', { cpu: 'RFC8482', os: '' })] }), ['ANY'])
    await agree('any-class.test', () => ({ answers: [mx('any-class.test', 1, 'm.test', { class: 'CH' }), rec('A', 'any-class.test', '1.1.1.1', { class: 'HS' })] }), ['ANY'])
    await agree('any-empty.test', () => ({ answers: [] }), ['ANY'])
  })
})

describe('shapeAnswers beside Node: what a call does with an answer that has nothing of its type', () => {
  it('is ENODATA for an answer section with nothing in it, whatever the authority section holds', async () => {
    await agree('empty.test', () => ({ answers: [] }))
    await agree('empty-soa.test', () => ({ answers: [], authorities: [soa('empty-soa.test')] }))
  })

  it('is an empty array for MX, SRV, TXT, CAA, NAPTR and TLSA, ENODATA for A, AAAA, CNAME, NS and PTR, and EBADRESP for SOA', async () => {
    await agree('other-types.test', () => ({ answers: [rec('DNAME', 'other-types.test', 'd.test'), rec('HINFO', 'other-types.test', { cpu: 'a', os: 'b' })] }))
    await agree('cname-only.test', () => ({ answers: [rec('CNAME', 'cname-only.test', 't.test', { ttl: 5 })] }))
    await agree('wrong-class.test', () => ({ answers: [mx('wrong-class.test', 1, 'm.test', { class: 'CH' }), rec('A', 'wrong-class.test', '1.1.1.1', { class: 'HS' })] }))
  })

  it('believes a record owned by another name', async () => {
    await agree('owner.test', () => ({ answers: [mx('else.test', 1, 'm.test'), rec('NS', 'else.test', 'n.test'), rec('PTR', 'else.test', 'p.test'), rec('A', 'else.test', '1.1.1.1')] }))
  })
})

describe('shapeAnswers beside Node: a message it does not accept', () => {
  const good = (name: string): EncodableAnswer => rec('A', name, '1.1.1.1')

  it('is EBADRESP for a record the resolver cannot read, whatever the call and wherever the record stands in the message', async () => {
    const bad: Array<[string, EncodableAnswer]> = [
      ['empty-txt', rec('TXT', 'q.test', [])],
      ['empty-caa-value', caa('q.test', 0, 'issue', '')],
      ['empty-caa-tag', caa('q.test', 0, '', 'x')],
      ['caa-tag-non-ascii', caa('q.test', 0, 'ñ', 'x')],
      ['caa-tag-control', caa('q.test', 0, 'a\u0001b', 'x')],
      ['empty-tlsa', tlsa('q.test', '')],
      ['naptr-flags-non-ascii', naptr('q.test', { flags: 'é' })],
      ['naptr-services-control', naptr('q.test', { services: 'a\nb' })],
      ['naptr-regexp-delete', naptr('q.test', { regexp: 'a\u007fb' })],
      ['hinfo-non-ascii', rec('HINFO', 'q.test', { cpu: 'é', os: 'x' })],
      ['hinfo-control', rec('HINFO', 'q.test', { cpu: 'x', os: '\u0001' })],
      ['flush-bit', rec('A', 'q.test', '1.1.1.1', { flush: true })],
      ['class-any', rec('A', 'q.test', '1.1.1.1', { class: 'ANY' })],
      ['class-cs', rec('A', 'q.test', '1.1.1.1', { class: 'CS' })],
      ['empty-txt-in-another-class', rec('TXT', 'q.test', [], { class: 'CH' })]
    ]
    for (const [label, record] of bad) {
      for (const where of ['answers', 'authorities', 'additionals'] as const) {
        const message = (): Message => ({ answers: [good('q.test')], [where]: [{ ...record, data: structuredCloneRecord(record.data) }] })
        zone.set('q.test', message)
        expect(await differences('q.test'), `${label} in ${where}`).toEqual([])
      }
    }
  })

  it('reads the records of an additional or authority section it accepts as nothing', async () => {
    await agree('sections.test', () => ({ answers: [good('sections.test')], authorities: [soa('sections.test'), mx('sections.test', 1, 'm.test')], additionals: [rec('A', 'sections.test', '2.2.2.2'), txt('sections.test', ['t'])] }))
  })

  it('accepts the EDNS record a resolver\'s answer carries', async () => {
    await agree('edns.test', () => ({ answers: [good('edns.test')], additionals: [{ type: 'OPT', name: '.', udpPayloadSize: 1232, options: [] } as unknown as EncodableAnswer] }))
  })
})

describe('shapeAnswers beside Node: names', () => {
  it('writes the bytes of a name c-ares cannot show as \\DDD, and backslashes the characters it reserves', async () => {
    const labels = ['a"b', 'a$b', 'a(b', 'a)b', 'a;b', 'a@b', 'a\\b', 'a b', 'a\u0001b', 'a\u001fb', 'a\u007fb', 'aéb', 'a€b', 'a_b', "a'b", 'a/b', 'A-B']
    await agree('names.test', () => ({
      answers: [
        ...labels.map((label) => rec('NS', 'names.test', `${label}.test`)),
        ...labels.map((label) => rec('CNAME', 'names.test', `${label}.test`)),
        ...labels.map((label) => mx('names.test', 1, `${label}.test`)),
        ...labels.map((label) => rec('PTR', 'names.test', `${label}.test`))
      ]
    }))
  })
})

/** A record's data made again, so a message can be built twice from one description. */
function structuredCloneRecord (data: unknown): unknown {
  if (Array.isArray(data)) return data.map(structuredCloneRecord)
  if (Buffer.isBuffer(data)) return Buffer.from(data)
  if (data !== null && typeof data === 'object') return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, structuredCloneRecord(value)]))
  return data
}

/** A small seeded generator, so the same messages are drawn on every run. */
function generator (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

describe('shapeAnswers beside Node: messages drawn at random', () => {
  it('agrees with Node on every call for 250 messages of up to six records of every type, in any order, class and owner, and sections of their own', async () => {
    const random = generator(20241219)
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T
    const owners = ['q.test', 'q.test', 'q.test', 'x.test', 'other.test']
    const targets = ['t.test', 'T2.Test', '.', 'x.test', 'q.test', 'a"b.test', 'é.test', 'a b.test']
    const text = (): Buffer => Buffer.from(Array.from({ length: Math.floor(random() * 6) }, () => pick([0x61, 0x42, 0x20, 0xff, 0x00, 0xc3, 0xa9, 0x7f])))
    const certificate = (): Buffer => Buffer.from(Array.from({ length: random() < 0.04 ? 0 : 1 + Math.floor(random() * 4) }, () => Math.floor(random() * 256)))
    const mostly = <T>(good: readonly T[], bad: readonly T[]): T => random() < 0.04 ? pick(bad) : pick(good)
    const printable = (): string => mostly(['', 'a', 'S', 'SIP+D2U', '!^.*$!x!', 'a b'], ['é', 'a\u0001'])
    const classes = ['IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'IN', 'CH', 'HS']
    const makers: Array<(owner: string) => EncodableAnswer> = [
      (owner) => rec('A', owner, pick(['1.1.1.1', '10.0.0.2', '255.255.255.255'])),
      (owner) => rec('AAAA', owner, pick(['::1', '2001:db8::1', '2001:db8::0:0:2', 'fe80::1:2'])),
      (owner) => rec('CNAME', owner, pick(targets)),
      (owner) => mx(owner, Math.floor(random() * 65536), pick(targets)),
      (owner) => rec('NS', owner, pick(targets)),
      (owner) => rec('PTR', owner, pick(targets)),
      (owner) => soa(owner, { mname: pick(targets), rname: pick(targets), serial: Math.floor(random() * 4294967296), refresh: Math.floor(random() * 4294967296), retry: pick([0, 1, 2147483648, 4294967295]), expire: Math.floor(random() * 4294967296), minimum: Math.floor(random() * 4294967296) }),
      (owner) => srv(owner, Math.floor(random() * 65536), Math.floor(random() * 65536), Math.floor(random() * 65536), pick(targets)),
      (owner) => txt(owner, Array.from({ length: random() < 0.04 ? 0 : 1 + Math.floor(random() * 3) }, text)),
      (owner) => caa(owner, Math.floor(random() * 256), mostly(['issue', 'issuewild', 'iodef', 'Issue', 'type', 'critical', 'a b'], ['', 'é']), mostly(['ca.test', ';', 'é', 'x\u0001'], [''])),
      (owner) => naptr(owner, { order: Math.floor(random() * 65536), preference: Math.floor(random() * 65536), flags: printable(), services: printable(), regexp: printable(), replacement: pick(targets) }),
      (owner) => rec('TLSA', owner, { usage: Math.floor(random() * 256), selector: Math.floor(random() * 256), matchingType: Math.floor(random() * 256), certificate: certificate() }),
      (owner) => rec('HINFO', owner, { cpu: mostly(['x86', ''], ['é']), os: mostly(['linux', ''], ['a\u0001']) })
    ]
    const found: string[] = []
    for (let index = 0; index < 250; index++) {
      const name = `random-${index}.test`
      const record = (): EncodableAnswer => {
        const owner = pick(owners)
        return { ...pick(makers)(owner === 'q.test' ? name : owner), class: pick(classes), ttl: Math.floor(random() * 5) }
      }
      const answers = Array.from({ length: 1 + Math.floor(random() * 6) }, record)
      const authorities = random() < 0.15 ? [record()] : []
      const additionals = random() < 0.15 ? [record()] : []
      const again = (records: EncodableAnswer[]): EncodableAnswer[] => records.map((each) => ({ ...each, data: structuredCloneRecord(each.data) }))
      zone.set(name, () => ({ answers: again(answers), authorities: again(authorities), additionals: again(additionals) }))
      found.push(...await differences(name))
    }
    expect(found).toEqual([])
  }, 120_000)
})
