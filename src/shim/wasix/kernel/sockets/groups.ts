// The multicast groups one UDP socket has joined, with the errnos Linux gives for each change and, for source-specific
// membership, which senders it hears. A group is held once for each card, as Linux keys it.

import type { IpAddress } from '../../../wasi-p2/addresses.js'
import { formatAddress } from '../../../wasi-p2/addresses.js'
import { bytesOfAddress, sameAddress, unmapped } from './address.js'
import { fail } from './errnos.js'

/** Linux's `net.ipv4.igmp_max_memberships`. */
const MOST_GROUPS = 20

export function isMulticast (address: IpAddress): boolean {
  const real = unmapped(address)
  const first = bytesOfAddress(real)[0] as number
  return real.tag === 'ipv4' ? (first & 0xf0) === 0xe0 : first === 0xff
}

export interface Membership {
  readonly group: IpAddress
  /** 1 is `lo`, 2 the card that reaches others. */
  readonly card: number
  /** The address the browser is told to join on; absent is every real card. */
  readonly on: string | undefined
  /** `include`: only these senders; `exclude`: all but these. */
  mode: 'include' | 'exclude'
  sources: IpAddress[]
}

export class Groups {
  readonly #held: Membership[] = []

  get size (): number { return this.#held.length }
  list (): readonly Membership[] { return this.#held }

  #find (group: IpAddress, card: number): Membership | undefined {
    return this.#held.find((m) => m.card === card && sameAddress(m.group, group))
  }

  /** A new membership, or `undefined` where only its sources changed. */
  join (group: IpAddress, card: number, on: string | undefined, source?: IpAddress): Membership | undefined {
    const found = this.#find(group, card)
    if (found !== undefined) {
      if (source === undefined) fail('ADDRINUSE')
      // Linux turns a membership of every source with none blocked into one of the sources named.
      if (found.mode === 'exclude') {
        if (found.sources.length > 0) fail('INVAL')
        found.mode = 'include'
      }
      if (found.sources.some((s) => sameAddress(s, source))) fail('ADDRNOTAVAIL')
      found.sources.push(source)
      return undefined
    }
    if (this.#held.length >= MOST_GROUPS) fail('NOBUFS')
    const made: Membership = { group, card, on, mode: source === undefined ? 'exclude' : 'include', sources: source === undefined ? [] : [source] }
    this.#held.push(made)
    return made
  }

  /** The membership that ended, or `undefined` where it goes on with fewer sources. */
  leave (group: IpAddress, card: number, source?: IpAddress): Membership | undefined {
    const found = this.#find(group, card) ?? fail('ADDRNOTAVAIL')
    if (source !== undefined) {
      if (found.mode !== 'include') fail('INVAL')
      const at = found.sources.findIndex((s) => sameAddress(s, source))
      if (at === -1) fail('ADDRNOTAVAIL')
      found.sources.splice(at, 1)
      if (found.sources.length > 0) return undefined
    }
    this.#held.splice(this.#held.indexOf(found), 1)
    return found
  }

  block (group: IpAddress, card: number, source: IpAddress, on: boolean): void {
    const found = this.#find(group, card)
    if (found === undefined || found.mode !== 'exclude') return fail('INVAL')
    const at = found.sources.findIndex((s) => sameAddress(s, source))
    if (on) {
      if (at !== -1) fail('ADDRNOTAVAIL')
      found.sources.push(source)
    } else {
      if (at === -1) fail('ADDRNOTAVAIL')
      found.sources.splice(at, 1)
    }
  }

  forget (membership: Membership): void {
    const at = this.#held.indexOf(membership)
    if (at !== -1) this.#held.splice(at, 1)
  }

  /** Whether it joined the group on that card; on any where it is not known which. */
  has (group: IpAddress, card: number | undefined): boolean {
    return this.#held.some((m) => sameAddress(m.group, group) && (card === undefined || m.card === card))
  }

  /** Whether a datagram from `source` sent to `group` by `card` is this socket's by one of its memberships; neither is known of one from outside, nor always the card. */
  hears (source: IpAddress, group?: IpAddress, card?: number): boolean {
    return this.#held.some((m) => (group === undefined || sameAddress(m.group, group)) && (card === undefined || m.card === card) &&
      (m.mode === 'include') === m.sources.some((s) => sameAddress(unmapped(s), unmapped(source))))
  }
}

export const groupKey = (group: IpAddress, on: string | undefined): string => `${formatAddress(group)}%${on ?? ''}`
