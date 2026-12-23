/// <reference path="./dns-packet.d.ts" />
// What `dns` asks `orivon.net.resolve`, for a resolver the app gave no server: the browser asks the public DNS where the
// person has their names asked, and answers each record's data as DNS carries it. Those records are put back into a DNS
// message, so the reader of a server's answer (dns-records.ts) shapes them too, and no type is read twice. A browser
// without the call leaves every resolver as one with no server (dns-resolver.ts).

import dnsPacket from 'dns-packet'
import type { Packet } from 'dns-packet'
import { Buffer } from 'buffer'
import type { DnsRecord, DnsRecordType } from '../../contracts/dns.js'
import { isOrivonError } from '../node-errors.js'
import { getOrivon, orivonIfAny } from '../orivon-global.js'
import { queryError, resolverCode } from './dns-errors.js'

let offered: boolean | undefined

/** Whether this browser resolves record types, asked once. */
export function browserResolves (): boolean {
  if (offered === undefined) {
    const orivon = orivonIfAny()
    if (orivon === undefined) return false
    offered = typeof orivon.net?.resolve === 'function'
  }
  return offered
}

/** The number DNS gives each record type a resolver call asks for; `ANY` is 255. */
const TYPE_NUMBERS: Readonly<Record<string, number>> = {
  A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, TLSA: 52, ANY: 255, CAA: 257
}

/** What `resolveAny` asks for, TLSA first: the reader places those entries by their position in the message. */
export const ANY_TYPES = ['TLSA', 'A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SRV', 'PTR', 'NAPTR', 'SOA', 'CAA'] as const

/** The records of `type` the name has, in the order the server gave them; abandoned when `signal` aborts. */
export async function browserRecords (type: string, hostname: string, signal: AbortSignal): Promise<readonly DnsRecord[]> {
  return await getOrivon().net.resolve({ hostname, type: type as DnsRecordType, signal })
}

/** A name in DNS's text form (`\.`, `\\`, `\DDD`) as the length-prefixed labels a message holds. */
function encodedName (text: string): number[] {
  const out: number[] = []
  let label: number[] = []
  const end = (): void => { if (label.length > 0) { out.push(label.length, ...label); label = [] } }
  for (let index = 0; index < text.length; index++) {
    const character = text[index] as string
    if (character === '.') { end(); continue }
    if (character !== '\\') { label.push(...new TextEncoder().encode(character)); continue }
    const digits = text.slice(index + 1, index + 4)
    if (/^\d{3}$/.test(digits)) { label.push(Number(digits)); index += 3 } else { label.push(...new TextEncoder().encode(text[index + 1] ?? '')); index += 1 }
  }
  end()
  out.push(0)
  return out
}

const word = (value: number): number[] => [(value >>> 8) & 255, value & 255]
const long = (value: number): number[] => [...word(value >>> 16), ...word(value & 65535)]

/** The response a server would have sent for the question `type` of `name` with these records, decoded. */
export function answerPacket (type: string, name: string, records: readonly DnsRecord[]): Packet {
  // A response, recursion desired and available, one question.
  const bytes = [0, 0, 0x81, 0x80, ...word(1), ...word(records.length), 0, 0, 0, 0]
  bytes.push(...encodedName(name), ...word(TYPE_NUMBERS[type] as number), ...word(1))
  for (const record of records) bytes.push(...encodedName(record.name), ...word(record.type), ...word(1), ...long(record.ttl), ...word(record.data.length), ...record.data)
  return dnsPacket.decode(Buffer.from(bytes))
}

/**
 * What a call the browser failed is to the caller of `resolve<Type>`: a code of Node's resolver, `ECANCELLED` for one
 * abandoned, and `EACCES` naming the permission for one the site's permissions refuse.
 */
export function browserFailure (error: unknown, binding: string, hostname: string): unknown {
  if (!isOrivonError(error)) return error
  if (error.code === 'closed') return queryError('ECANCELLED', binding, hostname)
  if (error.code === 'invalid') return queryError('EBADNAME', binding, hostname)
  if (error.code !== 'denied') return queryError(resolverCode(error), binding, hostname, error.code)
  const refused = queryError('EACCES', binding, hostname, 'denied')
  refused.message = `${refused.message} - Orivon refused to ask DNS for ${hostname} (${error.message}). It needs ${hostname} in the hosts of ` +
    'net.tcp.connect, net.udp.send or net.https.connect; the name of an address (PTR) needs a "*" pattern.'
  return refused
}
