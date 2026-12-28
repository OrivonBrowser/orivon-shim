// The routes a netlink dump tells. A card to other computers has a default route for each version it has an address of,
// as on a Linux computer that is online; loopback has none.

import { describe, expect, it } from 'vitest'
import { routes } from '../kernel/sockets/netlink.js'
import type { Card } from '../kernel/sockets/netif.js'
import { AF } from '../kernel/sockets/linux-numbers.js'

const card = (name: 'lo' | 'eth0', addresses: Card['addresses']): Card => ({ name, index: name === 'lo' ? 1 : 2, flags: 0, type: 1, mtu: 1500, addresses })
/** Family and destination length of each route: the first two bytes of `struct rtmsg`. */
const told = (found: Uint8Array[]): Array<[number, number]> => found.map((body) => [body[0] as number, body[1] as number])

describe('netlink routes', () => {
  it('a private IPv4 address beside a global IPv6 one has a default route of each version', () => {
    const found = routes(card('eth0', [
      { address: { tag: 'ipv4', val: [192, 168, 1, 5] }, prefix: 32 },
      { address: { tag: 'ipv6', val: [0x2001, 0xdb8, 0, 0, 0, 0, 0, 5] }, prefix: 128 }
    ]))
    expect(told(found)).toEqual([[AF.INET, 32], [AF.INET6, 128], [AF.INET, 0], [AF.INET6, 0]])
  })

  it('a card with IPv4 alone has no IPv6 default route', () => {
    expect(told(routes(card('eth0', [{ address: { tag: 'ipv4', val: [10, 0, 0, 2] }, prefix: 32 }])))).toEqual([[AF.INET, 32], [AF.INET, 0]])
  })

  it('loopback has its own networks alone', () => {
    expect(told(routes(card('lo', [{ address: { tag: 'ipv4', val: [127, 0, 0, 1] }, prefix: 8 }])))).toEqual([[AF.INET, 8]])
  })
})
