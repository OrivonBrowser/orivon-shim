// decodeMessage() gives what `dns-packet` gives for a whole message, and refuses one whose counts or lengths it does not hold.

import dnsPacket from 'dns-packet'
import type { EncodableAnswer } from 'dns-packet'
import { describe, expect, it } from 'vitest'
import { decodeMessage } from '../dns-wire.js'

const RECORDS: EncodableAnswer[] = [
  { name: 'x.test', type: 'A', ttl: 1, data: '1.2.3.4' },
  { name: 'x.test', type: 'AAAA', data: '::1' },
  { name: 'x.test', type: 'TXT', data: ['a', '', 'bc'] },
  { name: 'x.test', type: 'MX', data: { preference: 1, exchange: 'm.x.test' } },
  { name: 'x.test', type: 'SOA', data: { mname: 'n.test', rname: 'r.test', serial: 1, refresh: 2, retry: 3, expire: 4, minimum: 5 } },
  { name: 'x.test', type: 'SRV', data: { priority: 1, weight: 2, port: 3, target: 's.test' } },
  { name: 'x.test', type: 'CAA', data: { flags: 0, tag: 'issue', value: 'ca.test' } },
  { name: 'x.test', type: 'CNAME', data: 'y.test' },
  { name: '.', type: 'OPT', udpPayloadSize: 1232, options: [] }
]

const message = (): Buffer => dnsPacket.encode({ type: 'response', id: 7, questions: [{ name: 'x.test', type: 'A' }], answers: RECORDS.slice(0, 8), additionals: RECORDS.slice(8) }) as unknown as Buffer

describe('decodeMessage', () => {
  it('reads a whole message as dns-packet does, bytes after it or not', () => {
    const whole = message()
    expect(decodeMessage(whole)).toEqual(dnsPacket.decode(whole))
    expect(decodeMessage(Buffer.concat([whole, Buffer.alloc(3)]))).toEqual(dnsPacket.decode(whole))
  })

  it('refuses a message cut short anywhere', () => {
    const whole = message()
    for (let length = 0; length < whole.length; length++) expect(() => decodeMessage(whole.subarray(0, length))).toThrow()
  })

  it('refuses counts that cannot fit in the message', () => {
    const header = Buffer.from([0, 0, 0x80, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 0])
    expect(() => decodeMessage(header)).toThrow()
  })

  it('refuses a record whose length runs past the end, at once', () => {
    const cut = Buffer.from(dnsPacket.encode({ type: 'response', id: 7, answers: [{ name: '.', type: 'TXT', data: 'abc' }] }))
    cut.writeUInt16BE(0xffff, cut.length - 6)
    expect(() => decodeMessage(cut)).toThrow()
  })
})

describe('the work one answer may take as a whole', () => {
  /** A message of one record whose data is `links` name pointers, each to the one before it, then `records` named by the last. */
  const chained = (links: number, records: number): Buffer => {
    const pointer = (to: number): Buffer => Buffer.from([0xc0 | (to >> 8), to & 0xff])
    const record = (name: Buffer, data: Buffer): Buffer => Buffer.concat([name, Buffer.from([0xff, 0, 0, 1, 0, 0, 0, 0, data.length >> 8, data.length & 0xff]), data])
    // The first record's data starts after the header, its own root name and its fixed fields.
    const start = 12 + 1 + 10
    const data = Buffer.concat([Buffer.from([0]), ...Array.from({ length: links }, (_, at) => pointer(at === 0 ? start : start + 1 + (at - 1) * 2))])
    const rest = Array.from({ length: records }, () => record(pointer(start + 1 + (links - 1) * 2), Buffer.alloc(1)))
    return Buffer.concat([Buffer.from([0, 7, 0x80, 0, 0, 0, 0, records + 1, 0, 0, 0, 0]), record(Buffer.from([0]), data), ...rest])
  }

  it('reads a few pointers to pointers', () => {
    expect(decodeMessage(chained(4, 3)).answers).toHaveLength(4)
  })

  it('refuses names that lead through far more pointers than the message is long', () => {
    expect(() => decodeMessage(chained(120, 100))).toThrow('not a DNS message')
  })
})
