// What `setsockopt` reads for a membership: `struct ip_mreq` and `ip_mreqn`, `ip_mreq_source`, `ipv6_mreq`, and the
// protocol-independent `group_req` and `group_source_req`, whose `sockaddr_storage`s start at 4 and 132.

import type { IpAddress } from '../../../wasi-p2/addresses.js'
import { addressFromBytes } from './address.js'
import { fail } from './errnos.js'
import { AF } from './linux-numbers.js'
import type { Change } from './udp-groups.js'

type What = Change['what']

const word = (bytes: Uint8Array, at: number): number => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true)

/** `struct ip_mreq` (8 bytes: group, card address), or `ip_mreqn`, which adds the card's index at 8. */
export function mreq (what: What, bytes: Uint8Array): Change {
  if (bytes.length < 8) fail('INVAL')
  return {
    what, group: addressFromBytes(4, bytes), on: addressFromBytes(4, bytes.subarray(4)),
    index: bytes.length >= 12 ? word(bytes, 8) : undefined
  }
}

/** `struct ip_mreq_source`: group, card address, source. */
export function mreqSource (what: What, bytes: Uint8Array): Change {
  if (bytes.length < 12) fail('INVAL')
  return { what, group: addressFromBytes(4, bytes), on: addressFromBytes(4, bytes.subarray(4)), source: addressFromBytes(4, bytes.subarray(8)) }
}

/** `struct ipv6_mreq`: group, then the card's index. */
export function mreq6 (what: What, bytes: Uint8Array): Change {
  if (bytes.length < 20) fail('INVAL')
  return { what, group: addressFromBytes(6, bytes), index: word(bytes, 16) }
}

function stored (bytes: Uint8Array, at: number): IpAddress {
  const family = bytes[at] as number
  if (family === AF.INET) return addressFromBytes(4, bytes.subarray(at + 4))
  if (family === AF.INET6) return addressFromBytes(6, bytes.subarray(at + 8))
  return fail('ADDRNOTAVAIL')
}

export function groupReq (what: What, bytes: Uint8Array, sourced: boolean): Change {
  if (bytes.length < (sourced ? 260 : 132)) fail('INVAL')
  return { what, index: word(bytes, 0), group: stored(bytes, 4), ...(sourced ? { source: stored(bytes, 132) } : {}) }
}
