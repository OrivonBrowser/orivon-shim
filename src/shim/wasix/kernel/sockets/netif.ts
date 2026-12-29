// The cards the host's address list names: orivon.net gives addresses and no card names, so loopback's are "lo" (1) and
// every other one "eth0" (2), as the C library's getifaddrs says too.

import { isLoopback } from '../../../wasi-p2/addresses.js'
import type { FamilyNet } from './family.js'
import { type LocalAddress, listedAddresses } from './local-addresses.js'

export const IFF = { UP: 0x1, BROADCAST: 0x2, LOOPBACK: 0x8, RUNNING: 0x40, MULTICAST: 0x1000 } as const
export const ARPHRD = { ETHER: 1, LOOPBACK: 772 } as const

export interface Card {
  readonly name: 'lo' | 'eth0'
  readonly index: 1 | 2
  readonly flags: number
  readonly type: number
  readonly mtu: number
  readonly addresses: readonly LocalAddress[]
}

export async function cards (net: FamilyNet): Promise<Card[]> {
  const all = await listedAddresses(net)
  const lo = all.filter((a) => isLoopback(a.address))
  const rest = all.filter((a) => !isLoopback(a.address))
  const out: Card[] = [{ name: 'lo', index: 1, flags: IFF.UP | IFF.LOOPBACK | IFF.RUNNING, type: ARPHRD.LOOPBACK, mtu: 65536, addresses: lo }]
  if (rest.length > 0) out.push({ name: 'eth0', index: 2, flags: IFF.UP | IFF.BROADCAST | IFF.RUNNING | IFF.MULTICAST, type: ARPHRD.ETHER, mtu: 1500, addresses: rest })
  return out
}
