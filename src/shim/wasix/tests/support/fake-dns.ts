// A table of DNS records answered as `orivon.net.resolve` would: the zone `records.test`, a name that does not exist,
// one too big for a datagram, one the resolver fails on and one that is never answered.

import type { DnsRecord } from '../../kernel/browser-members.js'

export const TYPE = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, CAA: 257 } as const

// What a record's data is made of on the wire.

export const word = (value: number): number[] => [value >> 8, value & 0xff]
export const long = (value: number): number[] => [...word(value >>> 16), ...word(value & 0xffff)]
export const text = (value: string): number[] => [...new TextEncoder().encode(value)]
export const counted = (value: string): number[] => [value.length, ...text(value)]
export const name = (value: string): number[] => [...value.split('.').filter((l) => l !== '').flatMap(counted), 0]

const RECORDS: Readonly<Record<string, Readonly<Record<number, number[][]>>>> = {
  'records.test': {
    [TYPE.A]: [[192, 0, 2, 1]],
    [TYPE.NS]: [name('ns1.records.test')],
    [TYPE.SOA]: [[...name('ns1.records.test'), ...name('host.records.test'), ...long(2026), ...long(3600), ...long(600), ...long(86400), ...long(60)]],
    [TYPE.MX]: [[...word(10), ...name('mail.records.test')], [...word(20), ...name('backup.records.test')]],
    [TYPE.TXT]: [counted('v=spf1 -all')],
    [TYPE.NAPTR]: [[...word(100), ...word(10), ...counted('S'), ...counted('SIP+D2U'), ...counted(''), ...name('_sip._udp.records.test')]],
    [TYPE.CAA]: [[0, ...counted('issue'), ...text('ca.records.test')]]
  },
  '_sip._udp.records.test': { [TYPE.SRV]: [[...word(1), ...word(5), ...word(5060), ...name('sip.records.test')]] },
  '1.2.0.192.in-addr.arpa': { [TYPE.PTR]: [name('records.test')] },
  'big.records.test': { [TYPE.TXT]: Array.from({ length: 20 }, (_, i) => counted(`${String(i).padStart(2, '0')} ${'x'.repeat(96)}`)) }
}

/** The records of a question as `orivon.net.resolve` answers them; a name the table does not hold does not exist. */
export function recordsOf (asked: string, type: number): DnsRecord[] | undefined {
  const lower = asked.toLowerCase().replace(/\.$/, '')
  return RECORDS[lower]?.[type]?.map((data) => ({ name: lower, type, ttl: 60, data: Uint8Array.from(data) })) ?? (RECORDS[lower] === undefined ? undefined : [])
}

export async function fakeResolve ({ hostname, type }: { hostname: string, type: number }): Promise<readonly DnsRecord[]> {
  if (hostname.startsWith('slow.')) return await new Promise<never>(() => {})
  if (hostname.startsWith('down.')) throw Object.assign(new Error('the resolver does not answer'), { code: 'unreachable', platformCode: 'ESERVFAIL' })
  const records = recordsOf(hostname, type)
  if (records === undefined) throw Object.assign(new Error('no such name'), { code: 'unreachable', platformCode: 'ENOTFOUND' })
  return records
}
