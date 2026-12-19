// setServers and getServers of a Resolver and of the module, against Node's own: the strings it accepts, the errors for
// the ones it refuses, and the text getServers gives back. Where Node cannot be the reference (its own call aborts the
// process for `1.2.3.4:0`) the case says so.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import { describe, expect, it } from 'vitest'
import { Resolver, getServers, setServers } from '../dns.js'
import dns, { promises } from '../dns.js'

/** What a call gives back, or what it throws, in a form two resolvers can be compared by. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { name, code, message, constructor: (error as object).constructor.name }
  }
}

const ACCEPTED: unknown[][] = [
  [[]], [['1.2.3.4']], [['1.2.3.4:5353']], [['1.2.3.4:53']], [['::1']], [['[::1]']], [['[::1]:5353']], [['[::1]:53']],
  [['::1:5353']], [['fe80::1%eth0']], [['1.2.3.4:99999']], [['1.2.3.4:65535']], [['1.2.3.4:65536']], [['[::1]:']],
  [['[::1]:abc']], [['[1.2.3.4]:53']], [['1.2.3.4', '1.2.3.4']], [['0.0.0.0']], [['1.2.3.4:053']], [['[::1]:0']],
  [['[::1]:99999']], [['::ffff:1.2.3.4']], [['[::ffff:1.2.3.4]:5353']], [['[::1]x:53']], [['2001:DB8::A']],
  [['2001:db8:0:0:0:0:0:1']], [['2001:db8:0:0:1:0:0:1']], [['0:0:0:0:0:0:0:0']], [['1:0:0:2:0:0:0:3']],
  [['::0:0:0:0:0:0:1']], [['::ffff:0:0']], [['9.9.9.9', '1.2.3.4:5353', '9.9.9.9', '1.2.3.4', '1.2.3.4:5353', '[::1]:5353']],
  [['8.8.8.8', '::1', '[2001:db8::1]:5353']]
]

const REFUSED: unknown[][] = [
  [['1.2.3.4:']], [['1.2.3.4:abc']], [['example.com']], [['']], [['[::1']], [[':53']], [[' 1.2.3.4']], [['1.2.3.4 ']],
  [['1.2.3.4:5353x']], [[1234]], [[null]], [[{}]], [[['1.2.3.4']]], ['x'], [undefined], [null], [5], [{}],
  [['8.8.8.8', 'bad']], [['1.2.3.4:-1']], [['1.2.3.4:1e3']], [['1.2.3.4:+53']], [['1.2.3.4:5353:5353']], [['01.2.3.4']]
]

describe.each([['Resolver#setServers', (list: unknown) => { const resolver = new Resolver(); resolver.setServers(list); return resolver.getServers() }, (list: unknown) => { const resolver = new nodeDns.Resolver(); resolver.setServers(list as string[]); return resolver.getServers() }],
  ['dns.promises.Resolver#setServers', (list: unknown) => { const resolver = new promises.Resolver(); resolver.setServers(list); return resolver.getServers() }, (list: unknown) => { const resolver = new nodeDnsPromises.Resolver(); resolver.setServers(list as string[]); return resolver.getServers() }]] as const)('%s', (_name, shim, node) => {
  it.each(ACCEPTED)('takes %j and lists what Node lists', (list) => {
    expect(outcome(() => shim(list))).toEqual(outcome(() => node(list)))
  })

  it.each(REFUSED)('refuses %j as Node refuses it', (list) => {
    const expected = outcome(() => node(list)) as { code?: string }
    expect(expected.code).toMatch(/^ERR_/)
    expect(outcome(() => shim(list))).toEqual(expected)
  })
})

describe('setServers', () => {
  it('reads port 0 as the default port, where Node\'s own call aborts the process', () => {
    const resolver = new Resolver()
    resolver.setServers(['1.2.3.4:0', '[::1]:0'])
    expect(resolver.getServers()).toEqual(['1.2.3.4', '::1'])
  })

  it('keeps the old list when the new one holds a string that is no server', () => {
    const resolver = new Resolver()
    resolver.setServers(['1.1.1.1'])
    expect(() => { resolver.setServers(['9.9.9.9', 'bad']) }).toThrow('Invalid IP address: bad')
    expect(resolver.getServers()).toEqual(['1.1.1.1'])
  })

  it('gives getServers a list the caller may change without changing the resolver\'s', () => {
    const resolver = new Resolver()
    resolver.setServers(['9.9.9.9', '1.1.1.1'])
    const listed = resolver.getServers()
    listed.push('x')
    expect(resolver.getServers()).toEqual(['9.9.9.9', '1.1.1.1'])
  })

  it('starts with no server, which Node\'s resolver does not (it reads the system\'s list)', () => {
    expect(new Resolver().getServers()).toEqual([])
    expect(getServers()).toEqual([])
  })
})

describe('the module\'s setServers and getServers', () => {
  it('make a new default resolver, which dns.getServers and dns.promises.getServers both read', () => {
    setServers(['1.2.3.4:5353'])
    try {
      expect(getServers()).toEqual(['1.2.3.4:5353'])
      expect(promises.getServers()).toEqual(['1.2.3.4:5353'])
      expect(dns.getServers()).toEqual(['1.2.3.4:5353'])
    } finally {
      setServers([])
    }
  })

  it('on dns.promises changes the promise form alone, as in Node', () => {
    setServers(['1.1.1.1'])
    try {
      promises.setServers(['9.9.9.9'])
      expect(getServers()).toEqual(['1.1.1.1'])
      expect(promises.getServers()).toEqual(['9.9.9.9'])
    } finally {
      setServers([])
    }
  })

  it('check the list as a resolver does, and leave the default resolver as it was when they refuse', () => {
    setServers(['1.1.1.1'])
    try {
      expect(() => { setServers(['bad']) }).toThrow('Invalid IP address: bad')
      expect(getServers()).toEqual(['1.1.1.1'])
    } finally {
      setServers([])
    }
  })

  it('are named and measured as Node\'s', () => {
    expect([setServers.name, setServers.length]).toEqual([nodeDns.setServers.name, nodeDns.setServers.length])
    expect([promises.setServers.name, promises.setServers.length]).toEqual([nodeDnsPromises.setServers.name, nodeDnsPromises.setServers.length])
    expect([getServers.name, getServers.length]).toEqual([nodeDns.getServers.name, nodeDns.getServers.length])
    expect([promises.getServers.name, promises.getServers.length]).toEqual([nodeDnsPromises.getServers.name, nodeDnsPromises.getServers.length])
  })
})
