import { describe, expect, it } from 'vitest'
import { FamilyNet } from '../kernel/sockets/family.js'
import { anyAddress, type Endpoint } from '../kernel/sockets/address.js'

const at = (family: 4 | 6, port: number): Endpoint => ({ address: anyAddress(family), port })
const holding = (family: 4 | 6, onlyV6 = false): Parameters<FamilyNet['hold']>[0] =>
  ({ protocol: 'tcp', local: at(family, 8080), owner: {}, reusePort: false, onlyV6 })

describe('a server that listens on both families', () => {
  it('holds one port for 0.0.0.0 and for an IPv6-only ::, in either order', () => {
    const first = new FamilyNet(undefined)
    first.hold(holding(4))
    expect(() => first.hold(holding(6, true))).not.toThrow()
    const second = new FamilyNet(undefined)
    second.hold(holding(6, true))
    const v4 = holding(4)
    expect(() => second.hold(v4)).not.toThrow()
  })

  it('refuses the port where :: speaks IPv4 too', () => {
    const net = new FamilyNet(undefined)
    net.hold(holding(4))
    expect(() => net.hold(holding(6))).toThrow()
  })
})
