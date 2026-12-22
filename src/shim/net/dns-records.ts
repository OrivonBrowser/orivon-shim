/// <reference path="./dns-packet.d.ts" />
// What a decoded DNS answer is to the caller of `resolve<Type>`: the one place that turns a message `dns-packet` read
// into what Node's resolver (c-ares) hands back, record type by record type.
//
// c-ares reads a message whole before it looks at any record: one record it cannot accept (a class other than IN, CH
// or HS, the flush bit of a multicast answer, an empty TXT, an empty CAA value, an empty TLSA certificate, a text
// field with a byte outside printable ASCII where the type allows only that) makes every call `EBADRESP`, whatever
// type was asked and in whatever section of the message the record stands. `BadResponseError` is how the shaper says
// so. An answer section with nothing in it is `ENODATA` for every type (`NoDataError`).
//
// Past that, c-ares reads an answer loosely, and so does this: a record counts when its class is `IN` and its type
// is the one asked for (TXT and CAA also take `CH`, TLSA takes any class, and SOA inside ANY does), whatever name it
// is owned by (a server that answers for another name is believed, as c-ares believes it), and the order of the answer
// section is the order of the result. What a call does with an answer that
// holds nothing of its type differs by type, and is the table at `shapeAnswers`. Node's answer shapes are not uniform
// either: `resolveMx`, `resolveSrv` and `resolveCaa` put a `type` on each entry, `resolveSoa` and `resolveNaptr` put
// a `type` that is `undefined`, `resolveTlsa` has no `type` anywhere, and its array has a hole for every record of
// the answer section that came before a TLSA record, as Node's does.
//
// Text c-ares reads as bytes becomes a string of one character per byte (Node's one-byte strings): TXT strings and a
// CAA value are the UTF-8 bytes of what was written, read back as Latin-1. A name is written as c-ares writes it: the
// root is the empty string, a byte below 0x20 or above 0x7e is `\DDD`, and `"`, `$`, `(`, `)`, `;`, `@` and `\` get
// a backslash. `dns-packet` has decoded the bytes before this sees them, so a byte sequence that is not UTF-8 reaches
// here as U+FFFD, and a dot inside a label cannot be told from a separator: both come out as c-ares would write them
// for the names that occur in practice, which hold neither. The time to live is in the answer of `A` and `AAAA` (when
// the caller asks for it), and in no other; for those it is the smaller of the record's and every CNAME's in the
// answer.

import type { Answer, CaaData, MxData, NaptrData, Packet, SoaData, SrvData, TlsaData } from 'dns-packet'

/** The answer holds nothing of the type asked: Node's resolver reports `ENODATA`. */
export class NoDataError extends Error {
  constructor () {
    super('no records of the type in the answer')
    this.name = 'NoDataError'
  }
}

/** The message holds a record Node's resolver does not accept, or lacks the one it needs: it reports `EBADRESP`. */
export class BadResponseError extends Error {
  readonly code = 'EBADRESP'

  constructor (reason: string) {
    super(reason)
    this.name = 'BadResponseError'
  }
}

export interface ShapeOptions { ttl: boolean }

type Records = Packet['answers']

/** The data of a `HINFO` record, which `dns-packet` decodes and its type file leaves out. */
interface HinfoData { cpu: string, os: string }

/** The classes of records a call reads: most read `IN` only; TXT and CAA read `IN` and `CH`; TLSA, and SOA inside ANY, read any class. */
type Classes = readonly string[] | 'any'
const IN_ONLY: Classes = ['IN']
const IN_OR_CHAOS: Classes = ['IN', 'CH']

/** Records of `type` in the classes read, in the order the answer gives them. */
function ofType (answers: Records, type: string, classes: Classes = IN_ONLY): Records {
  return answers.filter((record) => record.type === type && (classes === 'any' || classes.includes(record.class)))
}

/** One character per byte: the string Node's resolver builds from the bytes of a record. */
function latin1 (bytes: Uint8Array): string {
  let text = ''
  for (let start = 0; start < bytes.length; start += 4096) {
    text += String.fromCharCode(...bytes.subarray(start, start + 4096))
  }
  return text
}

/** A string `dns-packet` decoded from UTF-8, as the bytes it came from read one to a character. */
function bytesAsText (text: string): string {
  return latin1(new TextEncoder().encode(text))
}

const NAME_BACKSLASHED = new Set(['"', '$', '(', ')', ';', '@', '\\'])

/** A name as c-ares writes it: the root as the empty string, the bytes it cannot show as `\DDD`. */
function nodeName (name: string): string {
  if (name === '.') return ''
  let text = ''
  for (const byte of new TextEncoder().encode(name)) {
    const character = String.fromCharCode(byte)
    if (byte < 0x20 || byte > 0x7e) text += '\\' + String(byte).padStart(3, '0')
    else text += NAME_BACKSLASHED.has(character) ? '\\' + character : character
  }
  return text
}

/** Whether every character is printable ASCII, the only text c-ares takes in the fields that are not raw bytes. */
function isPrintable (text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

/** The `A` or `AAAA` records, each with the smaller of its time to live and every CNAME's in the answer. */
function addressRecords (answers: Records, type: 'A' | 'AAAA'): Array<{ address: string, ttl: number }> {
  const aliasTtl = Math.min(...ofType(answers, 'CNAME').map((record) => record.ttl))
  return ofType(answers, type).map((record) => ({ address: record.data as string, ttl: Math.min(record.ttl, aliasTtl) }))
}

/** `A` and `AAAA`: the addresses, each with its time to live when asked for. */
function addresses (packet: Packet, type: 'A' | 'AAAA', options: ShapeOptions): unknown[] {
  const found = addressRecords(packet.answers, type)
  if (found.length === 0 && ofType(packet.answers, 'CNAME').length === 0) throw new NoDataError()
  return found.map((record) => options.ttl ? record : record.address)
}

/** `PTR`: the names the records point to. Node's answer has no time to live for them. */
function pointers (packet: Packet): unknown[] {
  const found = ofType(packet.answers, 'PTR')
  if (found.length === 0) throw new NoDataError()
  return found.map((record) => nodeName(record.data as string))
}

/**
 * `CNAME`: one name, whatever the chain. It is the target of the first CNAME record of the answer; an answer with
 * addresses and no CNAME gives the name that was asked, as c-ares's own reading of a host does; any other answer is
 * `ENODATA`.
 */
function canonicalName (packet: Packet): unknown[] {
  const [alias] = ofType(packet.answers, 'CNAME')
  if (alias !== undefined) return [nodeName(alias.data as string)]
  if (ofType(packet.answers, 'A').length > 0) return [nodeName(packet.questions[0]?.name ?? '')]
  throw new NoDataError()
}

function mailExchange (record: Answer): unknown {
  const data = record.data as MxData
  return { exchange: nodeName(data.exchange), priority: data.preference, type: 'MX' }
}

function nameServer (record: Answer, asAny: boolean): unknown {
  const name = nodeName(record.data as string)
  return asAny ? { value: name, type: 'NS' } : name
}

function service (record: Answer): unknown {
  const data = record.data as SrvData
  return { name: nodeName(data.target), port: data.port, priority: data.priority, weight: data.weight, type: 'SRV' }
}

function textRecord (record: Answer, asAny: boolean): unknown {
  const strings = (record.data as Uint8Array[]).map(latin1)
  return asAny ? { entries: strings, type: 'TXT' } : strings
}

/** `SOA`: serial and minimum are unsigned, the three intervals between are 32-bit signed, as Node's are. */
function startOfAuthority (record: Answer, asAny: boolean): unknown {
  const data = record.data as SoaData
  return {
    nsname: nodeName(data.mname),
    hostmaster: nodeName(data.rname),
    serial: data.serial,
    refresh: data.refresh | 0,
    retry: data.retry | 0,
    expire: data.expire | 0,
    minttl: data.minimum,
    type: asAny ? 'SOA' : undefined
  }
}

function namingAuthority (record: Answer, asAny: boolean): unknown {
  const data = record.data as NaptrData
  return {
    flags: data.flags,
    service: data.services,
    regexp: data.regexp,
    replacement: nodeName(data.replacement),
    order: data.order,
    preference: data.preference,
    type: asAny ? 'NAPTR' : undefined
  }
}

/** `CAA`: the tag names the member that holds the value, so a tag that is `type` or `critical` replaces those, as in Node. */
function authorization (record: Answer): unknown {
  const data = record.data as CaaData
  const entry: Record<string, unknown> = { critical: data.flags, type: 'CAA' }
  entry[data.tag] = bytesAsText(data.value)
  return entry
}

function certificateAssociation (record: Answer): unknown {
  const data = record.data as TlsaData
  return { certUsage: data.usage, selector: data.selector, match: data.matchingType, data: new Uint8Array(data.certificate).buffer }
}

/** The entries `make` builds from the records of `type` in the classes read, in the order of the answer. */
function entries (packet: Packet, type: string, make: (record: Answer) => unknown, classes: Classes = IN_ONLY): unknown[] {
  return ofType(packet.answers, type, classes).map(make)
}

/** `TLSA`: an entry stands at the position of its record in the whole answer section, so earlier records leave holes. */
function certificateAssociations (packet: Packet, into: unknown[]): unknown[] {
  const offset = into.length
  packet.answers.forEach((record, index) => {
    if (record.type === 'TLSA') into[offset + index] = certificateAssociation(record)
  })
  return into
}

/**
 * `ANY`: what each type's own call would answer, joined in the order Node joins them: the first CNAME when the
 * answer has one and the `A` records when it has none, then `AAAA`, `MX`, `NS`, `TXT`, `SRV`, `PTR`, `NAPTR`, the
 * first `SOA`, `TLSA` and `CAA`. Each entry has its `type`; the TLSA ones, which Node leaves without, stand apart.
 */
function everything (packet: Packet): unknown[] {
  const found: unknown[] = []
  const [alias] = ofType(packet.answers, 'CNAME')
  if (alias !== undefined) found.push({ value: nodeName(alias.data as string), type: 'CNAME' })
  else found.push(...addressRecords(packet.answers, 'A').map((record) => ({ address: record.address, ttl: record.ttl, type: 'A' })))
  found.push(...addressRecords(packet.answers, 'AAAA').map((record) => ({ address: record.address, ttl: record.ttl, type: 'AAAA' })))
  found.push(...entries(packet, 'MX', mailExchange))
  found.push(...entries(packet, 'NS', (record) => nameServer(record, true)))
  found.push(...entries(packet, 'TXT', (record) => textRecord(record, true), IN_OR_CHAOS))
  found.push(...entries(packet, 'SRV', service))
  found.push(...ofType(packet.answers, 'PTR').map((record) => ({ value: nodeName(record.data as string), type: 'PTR' })))
  found.push(...entries(packet, 'NAPTR', (record) => namingAuthority(record, true)))
  found.push(...entries(packet, 'SOA', (record) => startOfAuthority(record, true), 'any').slice(0, 1))
  certificateAssociations(packet, found)
  found.push(...entries(packet, 'CAA', authorization, IN_OR_CHAOS))
  return found
}

const ACCEPTED_CLASSES = new Set(['IN', 'CH', 'HS'])

/** Throws `BadResponseError` for the first record of any section that c-ares would not accept. */
function checkRecords (packet: Packet): void {
  for (const record of [...packet.answers, ...packet.authorities, ...packet.additionals]) {
    if (record.type === 'OPT') continue
    if (record.flush || !ACCEPTED_CLASSES.has(record.class)) throw new BadResponseError(`a record of class ${record.class}${record.flush ? ' with the flush bit' : ''}`)
    switch (record.type) {
      case 'TXT':
        if ((record.data as Uint8Array[]).length === 0) throw new BadResponseError('a TXT record with no string')
        break
      case 'CAA': {
        const data = record.data as CaaData
        if (data.tag === '' || !isPrintable(data.tag)) throw new BadResponseError('a CAA record whose tag is empty or not printable')
        if (data.value === '') throw new BadResponseError('a CAA record with no value')
        break
      }
      case 'TLSA':
        if ((record.data as TlsaData).certificate.length === 0) throw new BadResponseError('a TLSA record with no certificate data')
        break
      case 'NAPTR': {
        const data = record.data as NaptrData
        if (![data.flags, data.services, data.regexp].every(isPrintable)) throw new BadResponseError('a NAPTR record with a field that is not printable')
        break
      }
      case 'HINFO': {
        const data = record.data as HinfoData
        if (!isPrintable(data.cpu) || !isPrintable(data.os)) throw new BadResponseError('a HINFO record with a field that is not printable')
        break
      }
    }
  }
}

/**
 * The answer `resolve<rrtype>` gives for a decoded response: `rrtype` is the record type in its text form (`'A'`,
 * `'MX'`, `'ANY'`). An array for every type but `SOA`, whose answer is its first record as one object.
 *
 * Throws `BadResponseError` for a message with a record Node does not accept, and `NoDataError` for an answer section
 * with nothing in it. For an answer of other records, `A`, `AAAA`, `CNAME`, `NS` and `PTR` throw `NoDataError` (but
 * an answer of CNAMEs alone is an empty array for `A` and `AAAA`), `SOA` throws `BadResponseError`, and every other
 * type gives an empty array. A type `resolve` does not take throws a `RangeError`.
 */
export function shapeAnswers (rrtype: string, packet: Packet, options: ShapeOptions): unknown {
  checkRecords(packet)
  if (packet.answers.length === 0) throw new NoDataError()
  switch (rrtype) {
    case 'A': return addresses(packet, 'A', options)
    case 'AAAA': return addresses(packet, 'AAAA', options)
    case 'ANY': return everything(packet)
    case 'CAA': return entries(packet, 'CAA', authorization, IN_OR_CHAOS)
    case 'CNAME': return canonicalName(packet)
    case 'MX': return entries(packet, 'MX', mailExchange)
    case 'NAPTR': return entries(packet, 'NAPTR', (record) => namingAuthority(record, false))
    case 'NS': {
      const found = entries(packet, 'NS', (record) => nameServer(record, false))
      if (found.length === 0) throw new NoDataError()
      return found
    }
    case 'PTR': return pointers(packet)
    case 'SOA': {
      const [first] = entries(packet, 'SOA', (record) => startOfAuthority(record, false))
      if (first === undefined) throw new BadResponseError('no SOA record in the answer')
      return first
    }
    case 'SRV': return entries(packet, 'SRV', service)
    case 'TLSA': return certificateAssociations(packet, [])
    case 'TXT': return entries(packet, 'TXT', (record) => textRecord(record, false), IN_OR_CHAOS)
    default: throw new RangeError(`no shaper for the record type ${rrtype}`)
  }
}
