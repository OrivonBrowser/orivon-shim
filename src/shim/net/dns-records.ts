// What a decoded DNS answer is to the caller of `resolve<Type>`: the one place that turns a message `dns-packet` read
// into the array Node's resolver (c-ares) hands back, record type by record type.
//
// c-ares reads an answer loosely, and so does this: a record counts when its class is `IN` and its type is the one asked
// for, whatever name it is owned by (a server that answers for another name is believed, as c-ares believes it), and
// the order of the answer section is the order of the result. A CNAME in the answer is not an address, but it is not
// nothing either: an answer of only CNAMEs is an empty array for `A` and `AAAA`, where an answer with no record of the
// type at all is `ENODATA`. `NoDataError` is how a shaper says that second case; the client words it as `ENODATA`.
// What the resolver puts in `ttl` for an address is the smaller of the record's time to live and every CNAME's in the
// answer. The record types that carry no time to live in Node's answer (`PTR`) ignore `options.ttl`.

import type { Packet } from 'dns-packet'

/** The answer holds nothing of the type asked: Node's resolver reports `ENODATA`. */
export class NoDataError extends Error {
  constructor () {
    super('no records of the type in the answer')
    this.name = 'NoDataError'
  }
}

export interface ShapeOptions { ttl: boolean }

type Records = Packet['answers']

/** Records of the `IN` class and `type`, in the order the answer gives them. */
function ofType (answers: Records, type: string): Records {
  return answers.filter((record) => record.type === type && record.class === 'IN')
}

/** `A` and `AAAA`: the addresses, each with the smaller of its own time to live and every CNAME's. */
function addresses (packet: Packet, type: 'A' | 'AAAA', options: ShapeOptions): unknown[] {
  const found = ofType(packet.answers, type)
  const aliases = ofType(packet.answers, 'CNAME')
  if (found.length === 0 && aliases.length === 0) throw new NoDataError()
  const aliasTtl = Math.min(...aliases.map((record) => record.ttl))
  return found.map((record) => options.ttl ? { address: record.data as string, ttl: Math.min(record.ttl, aliasTtl) } : record.data as string)
}

/** The name `dns-packet` gives the root (`.`) is the empty string in Node's answer. */
function plainName (name: string): string {
  return name === '.' ? '' : name
}

/** `PTR`: the names the records point to. Node's answer has no time to live for them. */
function pointers (packet: Packet): unknown[] {
  const found = ofType(packet.answers, 'PTR')
  if (found.length === 0) throw new NoDataError()
  return found.map((record) => plainName(record.data as string))
}

/**
 * The answer `resolve<rrtype>` gives for a decoded response: `rrtype` is the record type in its text form (`'A'`,
 * `'MX'`). Throws `NoDataError` for an answer with nothing of the type, and an `Error('not shaped yet')` for a type
 * that has no shaper.
 */
export function shapeAnswers (rrtype: string, packet: Packet, options: ShapeOptions): unknown[] {
  switch (rrtype) {
    case 'A': return addresses(packet, 'A', options)
    case 'AAAA': return addresses(packet, 'AAAA', options)
    case 'PTR': return pointers(packet)
    default: throw new Error('not shaped yet')
  }
}
