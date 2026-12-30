// This computer's own addresses, as `port_addr_list` writes them: an array of `__wasi_addr_cidr_t` as the C library's
// headers lay it out (28 bytes each: the tag, the address at 2, the prefix after it, at 6 or at 26). Wasmer writes
// an IPv6 prefix elsewhere, where a C program does not read it. orivon.net gives no card names and no prefix lengths,
// so loopback has its own prefix and any other address stands alone (32 or 128).

import { isLoopback, isUnspecified, type IpAddress, parseAddress } from '../../../wasi-p2/addresses.js'
import type { GuestMemory } from '../../../wasi/memory.js'
import type { LookupAddress } from '../../../../contracts/handles.js'
import { lacksIPv6, ownAddresses } from '../browser-members.js'
import { STAND_IN, Tag, bytesOfAddress, isHere, loopbackAddress, sameAddress, unmapped } from './address.js'
import { E, failWith, socketErrno } from './errnos.js'
import type { FamilyNet } from './family.js'

export const CIDR_SIZE = 28
/** Far past what a computer holds; bounds what one call writes. */
const MOST_ADDRESSES = 256

export interface LocalAddress { readonly address: IpAddress, readonly prefix: number }

/** Whether this computer has `::1`: without a network to ask, the family's own programs still have it. */
export const hasIPv6 = async ({ net }: FamilyNet): Promise<boolean> => net === undefined || !await lacksIPv6(net)

const loopbacks = (): LocalAddress[] => [{ address: loopbackAddress(4), prefix: 8 }, { address: loopbackAddress(6), prefix: 128 }]

/** Whether the browser says that the computer is on no network. */
export const isOffline = (): boolean => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false

/** Whether the site may ask for this computer's addresses, and there is none but the loopback's. */
export async function tellsNoCard ({ net }: FamilyNet): Promise<boolean> {
  return await ownAddresses(net).then((told) => told?.length === 0, () => false)
}

/**
 * Loopback, then what the page reports; loopback alone where the site may not ask. A browser that is asked and tells none hides them (a
 * tunnel, a proxy, a computer whose only cards are a VPN's), and a program that finds no address but loopback takes itself for offline:
 * while the computer is online it is shown one stand-in.
 */
export async function localAddresses (net: FamilyNet): Promise<LocalAddress[]> {
  let reported: readonly LookupAddress[] = []
  let hidden = false
  try {
    const told = await ownAddresses(net.net)
    hidden = told?.length === 0 && !isOffline()
    reported = told ?? []
  } catch (error) {
    if (socketErrno(error) !== E.ACCES) failWith(socketErrno(error))
  }
  const out = loopbacks()
  if (hidden) out.push({ address: STAND_IN, prefix: 32 })
  for (const { address: text } of reported) {
    // A zone index names a card.
    const address = parseAddress(text.split('%')[0] as string)
    if (address === undefined || out.length >= MOST_ADDRESSES || out.some((known) => sameAddress(known.address, address))) continue
    out.push({ address, prefix: isLoopback(address) ? (address.tag === 'ipv4' ? 8 : 128) : address.tag === 'ipv4' ? 32 : 128 })
  }
  return out
}

/** `localAddresses` as a program is shown them: without `::1` where the computer has no IPv6. */
export async function listedAddresses (net: FamilyNet): Promise<LocalAddress[]> {
  const all = await localAddresses(net)
  return await hasIPv6(net) ? all : all.filter(({ address }) => !sameAddress(address, loopbackAddress(6)))
}

/** Whether a socket may be bound to it: loopback, any, or one of this computer's own. */
export async function isOwn (net: FamilyNet, named: IpAddress): Promise<boolean> {
  const address = unmapped(named)
  if (isLoopback(address) || isUnspecified(address)) return true
  return (await localAddresses(net)).some((own) => sameAddress(own.address, address))
}

/** Whether `address` is another computer's, which the loopback device reaches nowhere. */
export async function isElsewhere (net: FamilyNet, address: IpAddress): Promise<boolean> {
  return !isHere(address) && !await isOwn(net, address)
}

export function writeCidr (memory: GuestMemory, ptr: number, { address, prefix }: LocalAddress): void {
  const out = memory.bytes(ptr, CIDR_SIZE)
  out.fill(0)
  out[0] = address.tag === 'ipv4' ? Tag.INET4 : Tag.INET6
  out.set(bytesOfAddress(address), 2)
  out[address.tag === 'ipv4' ? 6 : 26] = prefix
}
