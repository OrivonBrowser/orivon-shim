// shapeAnswers for A, AAAA and PTR, on messages built with dns-packet and read back as the client reads them. The
// expectations are what Node 24.11.1's resolver (c-ares 1.34) answered for the same messages from a server in the
// test process; dns-resolver.test.ts holds the shim beside that resolver end to end.

import dnsPacket from 'dns-packet'
import type { EncodableAnswer } from 'dns-packet'
import { describe, expect, it } from 'vitest'
import { NoDataError, shapeAnswers } from '../dns-records.js'

/** A response holding `answers`, as a client receives it. */
function response (type: string, name: string, answers: EncodableAnswer[]): ReturnType<typeof dnsPacket.decode> {
  return dnsPacket.decode(dnsPacket.encode({ type: 'response', id: 1, questions: [{ type, name }], answers }))
}

const a = (name: string, data: string, ttl: number): EncodableAnswer => ({ type: 'A', name, ttl, data })

describe('shapeAnswers: A', () => {
  it('gives the addresses as strings in the order of the answer, and with { ttl: true } as objects holding the record\'s time to live', () => {
    const packet = response('A', 'many.test', [a('many.test', '10.0.0.1', 60), a('many.test', '10.0.0.2', 120)])
    expect(shapeAnswers('A', packet, { ttl: false })).toEqual(['10.0.0.1', '10.0.0.2'])
    expect(shapeAnswers('A', packet, { ttl: true })).toEqual([{ address: '10.0.0.1', ttl: 60 }, { address: '10.0.0.2', ttl: 120 }])
  })

  it('takes the smaller of a record\'s time to live and every CNAME\'s, wherever the CNAME stands in the answer', () => {
    const chain = response('A', 'c1.test', [
      { type: 'CNAME', name: 'c1.test', ttl: 30, data: 'c2.test' },
      { type: 'CNAME', name: 'c2.test', ttl: 40, data: 'tgt.test' },
      a('tgt.test', '10.0.0.9', 90),
      a('tgt.test', '10.0.0.10', 10)
    ])
    expect(shapeAnswers('A', chain, { ttl: true })).toEqual([{ address: '10.0.0.9', ttl: 30 }, { address: '10.0.0.10', ttl: 10 }])
    const reversed = response('A', 'rev.test', [a('tgt.test', '10.0.0.9', 90), { type: 'CNAME', name: 'rev.test', ttl: 30, data: 'tgt.test' }])
    expect(shapeAnswers('A', reversed, { ttl: true })).toEqual([{ address: '10.0.0.9', ttl: 30 }])
  })

  it('believes an address owned by another name, keeps a duplicate, and keeps the largest times to live whole', () => {
    expect(shapeAnswers('A', response('A', 'mismatch.test', [a('other.test', '10.0.0.9', 90)]), { ttl: false })).toEqual(['10.0.0.9'])
    expect(shapeAnswers('A', response('A', 'dup.test', [a('dup.test', '10.0.0.9', 90), a('dup.test', '10.0.0.9', 90)]), { ttl: false })).toEqual(['10.0.0.9', '10.0.0.9'])
    const big = response('A', 'big.test', [a('big.test', '10.0.0.9', 4294967295), a('big.test', '10.0.0.8', 2147483648), a('big.test', '10.0.0.7', 0)])
    expect((shapeAnswers('A', big, { ttl: true }) as unknown[]).map((record) => (record as { ttl: number }).ttl)).toEqual([4294967295, 2147483648, 0])
  })

  it('skips the records of another class and of other types', () => {
    const packet = response('A', 'mixed.test', [
      { type: 'A', name: 'mixed.test', class: 'CH', ttl: 5, data: '1.2.3.4' },
      { type: 'A', name: 'mixed.test', ttl: 5, data: '1.2.3.5' },
      { type: 'AAAA', name: 'mixed.test', ttl: 5, data: '::1' },
      { type: 'TXT', name: 'mixed.test', ttl: 5, data: 'x' }
    ])
    expect(shapeAnswers('A', packet, { ttl: false })).toEqual(['1.2.3.5'])
  })

  it('is an empty array for an answer of CNAMEs alone, and NoDataError for an answer with no record of the type or none at all', () => {
    expect(shapeAnswers('A', response('A', 'cname-only.test', [{ type: 'CNAME', name: 'cname-only.test', ttl: 5, data: 't.test' }]), { ttl: true })).toEqual([])
    expect(() => shapeAnswers('A', response('A', 'aaaa-only.test', [{ type: 'AAAA', name: 'aaaa-only.test', ttl: 5, data: '::1' }]), { ttl: false })).toThrow(NoDataError)
    expect(() => shapeAnswers('A', response('A', 'empty.test', []), { ttl: false })).toThrow(NoDataError)
  })
})

describe('shapeAnswers: AAAA', () => {
  it('gives the addresses in their shortest form, with the time to live the record holds', () => {
    const packet = response('AAAA', 'many.test', [
      { type: 'AAAA', name: 'many.test', ttl: 77, data: '2001:db8::1' },
      { type: 'AAAA', name: 'many.test', ttl: 78, data: '2001:db8::0:0:2' }
    ])
    expect(shapeAnswers('AAAA', packet, { ttl: false })).toEqual(['2001:db8::1', '2001:db8::2'])
    expect(shapeAnswers('AAAA', packet, { ttl: true })).toEqual([{ address: '2001:db8::1', ttl: 77 }, { address: '2001:db8::2', ttl: 78 }])
  })

  it('follows a CNAME to its addresses, and is NoDataError for an answer of IPv4 addresses', () => {
    const chain = response('AAAA', 'cname-aaaa.test', [
      { type: 'CNAME', name: 'cname-aaaa.test', ttl: 5, data: 't.test' },
      { type: 'AAAA', name: 't.test', ttl: 9, data: '::1' }
    ])
    expect(shapeAnswers('AAAA', chain, { ttl: true })).toEqual([{ address: '::1', ttl: 5 }])
    expect(() => shapeAnswers('AAAA', response('AAAA', 'a-only.test', [a('a-only.test', '1.2.3.4', 5)]), { ttl: false })).toThrow(NoDataError)
  })
})

describe('shapeAnswers: PTR', () => {
  const ptr = (name: string, data: string, extra: Partial<EncodableAnswer> = {}): EncodableAnswer => ({ type: 'PTR', name, ttl: 5, data, ...extra })

  it('gives the names the records point to, ignoring { ttl: true } as Node does', () => {
    const packet = response('PTR', '1.0.0.10.in-addr.arpa', [ptr('1.0.0.10.in-addr.arpa', 'host.test'), ptr('1.0.0.10.in-addr.arpa', 'other.test')])
    expect(shapeAnswers('PTR', packet, { ttl: false })).toEqual(['host.test', 'other.test'])
    expect(shapeAnswers('PTR', packet, { ttl: true })).toEqual(['host.test', 'other.test'])
  })

  it('believes a record owned by another name, keeps the target\'s case, and gives the root as the empty string', () => {
    expect(shapeAnswers('PTR', response('PTR', 'mism.test', [ptr('other.test', 'host.test')]), { ttl: false })).toEqual(['host.test'])
    expect(shapeAnswers('PTR', response('PTR', 'dotname.test', [ptr('dotname.test', 'A.B.test')]), { ttl: false })).toEqual(['A.B.test'])
    expect(shapeAnswers('PTR', response('PTR', 'root.test', [ptr('root.test', '.')]), { ttl: false })).toEqual([''])
  })

  it('is NoDataError for an answer of other types, of CNAMEs alone, or of another class', () => {
    expect(() => shapeAnswers('PTR', response('PTR', 'a-only.test', [a('a-only.test', '1.2.3.4', 5)]), { ttl: false })).toThrow(NoDataError)
    expect(() => shapeAnswers('PTR', response('PTR', 'cname-only.test', [{ type: 'CNAME', name: 'cname-only.test', ttl: 5, data: 't.test' }]), { ttl: false })).toThrow(NoDataError)
    expect(() => shapeAnswers('PTR', response('PTR', 'ptrch.test', [ptr('ptrch.test', 'a.test', { class: 'CH' })]), { ttl: false })).toThrow(NoDataError)
  })
})

describe('shapeAnswers: a type resolve does not take', () => {
  it('throws a RangeError naming it, for a message that is otherwise accepted', () => {
    const packet = response('DS', 'x.test', [a('x.test', '1.2.3.4', 5)])
    expect(() => shapeAnswers('DS', packet, { ttl: false })).toThrow(RangeError)
    expect(() => shapeAnswers('DS', packet, { ttl: false })).toThrow('DS')
  })
})
