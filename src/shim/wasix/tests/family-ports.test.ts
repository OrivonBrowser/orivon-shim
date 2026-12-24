import { describe, expect, it } from 'vitest'
import { PathError } from '../../wasi/fds.js'
import { parseAddress } from '../../wasi-p2/addresses.js'
import { Budget } from '../kernel/budget.js'
import { FamilyNet, type Held } from '../kernel/sockets/family.js'

const held = (address: string, onlyV6 = false): Held => ({ protocol: 'tcp', local: { address: parseAddress(address)!, port: 7000 }, owner: {}, reusePort: false, onlyV6 })
const family = (): FamilyNet => new FamilyNet(undefined, new Budget())

describe('the ports a family holds', () => {
  it('lets an IPv6-only :: share a port with 0.0.0.0, in either order', () => {
    const one = family()
    one.hold(held('0.0.0.0'))
    expect(() => one.hold(held('::', true))).not.toThrow()
    const two = family()
    two.hold(held('::', true))
    expect(() => two.hold(held('0.0.0.0'))).not.toThrow()
  })

  it('refuses a dual-stack :: on a port IPv4 holds', () => {
    const net = family()
    net.hold(held('0.0.0.0'))
    expect(() => net.hold(held('::'))).toThrow(PathError)
  })
})
