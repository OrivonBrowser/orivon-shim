// A bind to one address of the computer is open on every one of them, which the developer is told.

import { describe, expect, it, vi } from 'vitest'
import { FamilyNet } from '../kernel/sockets/family.js'

describe('tellOfWiderReach', () => {
  it('speaks once for each port bound to one address, and not for the loopback or for every address', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const net = new FamilyNet(undefined)
    net.tellOfWiderReach({ tag: 'ipv4', val: [127, 0, 0, 1] }, 80, '127.0.0.1')
    net.tellOfWiderReach({ tag: 'ipv4', val: [0, 0, 0, 0] }, 81, '0.0.0.0')
    // The address asked for is the one got: nothing is wider.
    net.tellOfWiderReach({ tag: 'ipv4', val: [192, 168, 1, 2] }, 83, '192.168.1.2')
    expect(warn).not.toHaveBeenCalled()
    net.tellOfWiderReach({ tag: 'ipv4', val: [192, 168, 1, 2] }, 82, '0.0.0.0')
    net.tellOfWiderReach({ tag: 'ipv4', val: [192, 168, 1, 2] }, 82, '0.0.0.0')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
