// Which two sockets may hold one port, as on Linux: the two address families only meet through `::` without V6ONLY.

import { describe, expect, it } from 'vitest'
import { FamilyNet } from '../kernel/sockets/family.js'
import { anyAddress, loopbackAddress } from '../kernel/sockets/address.js'

const take = (net: FamilyNet, family: 4 | 6, any: boolean, onlyV6 = false): (() => void) =>
  net.hold({ protocol: 'tcp', local: { address: any ? anyAddress(family) : loopbackAddress(family), port: 8022 }, owner: {}, reusePort: false, onlyV6 })

describe('holding a port', () => {
  it('lets ::1 and 127.0.0.1, or a V6ONLY :: and 0.0.0.0, share a number', () => {
    const net = new FamilyNet(undefined)
    take(net, 6, false, true)
    expect(() => take(net, 4, false)).not.toThrow()
    const other = new FamilyNet(undefined)
    take(other, 6, true, true)
    expect(() => take(other, 4, true)).not.toThrow()
  })

  it('refuses 0.0.0.0 beside a `::` that takes IPv4 too, and a second socket of one family', () => {
    const net = new FamilyNet(undefined)
    take(net, 6, true)
    expect(() => take(net, 4, true)).toThrow()
    expect(() => take(net, 6, false)).toThrow()
  })
})
