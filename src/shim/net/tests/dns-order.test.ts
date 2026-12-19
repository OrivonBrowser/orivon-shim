// The result order of dns.lookup: the default Node 24 has (`verbatim`), what setDefaultResultOrder accepts and how it
// refuses the rest, and how `lookup` arranges its answers by the default, by its own `order` and by the older
// `verbatim` flag. What Node throws is read from Node's own `dns` beside the shim's, so the wording is Node's.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { LookupAddress } from '../../../contracts/handles.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** The resolver's answer, v6 before v4 in the middle so every order has something to move. */
const MIXED: readonly LookupAddress[] = [
  { address: '2001:db8::1', family: 'IPv6' },
  { address: '203.0.113.1', family: 'IPv4' },
  { address: '2001:db8::2', family: 'IPv6' },
  { address: '203.0.113.2', family: 'IPv4' }
]

function installFakeOrivon (answer: readonly LookupAddress[] = MIXED): void {
  ;(globalThis as GlobalWithOrivon).orivon = { net: { lookup: async () => answer } } as unknown as Orivon
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** What a call throws, as the three fields a program reads, or `undefined` when it returns. */
function thrownBy (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

const addressesOf = (results: ReadonlyArray<{ address: string }>): string[] => results.map((result) => result.address)

describe('the default result order', () => {
  it('is verbatim, as in Node 24, in every module that reads it', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    const dnsPromises = await import('../dns-promises.js')
    expect(nodeDns.getDefaultResultOrder()).toBe('verbatim')
    expect(dns.getDefaultResultOrder()).toBe('verbatim')
    expect(dns.default.getDefaultResultOrder()).toBe('verbatim')
    expect(dns.promises.getDefaultResultOrder()).toBe('verbatim')
    expect(dnsPromises.getDefaultResultOrder()).toBe('verbatim')
  })

  it('is one setting for dns, dns.promises and dns/promises, as in Node', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    const dnsPromises = await import('../dns-promises.js')
    expect(dns.promises.getDefaultResultOrder).toBe(dns.getDefaultResultOrder)
    expect(dns.promises.setDefaultResultOrder).toBe(dns.setDefaultResultOrder)
    expect(nodeDns.promises.setDefaultResultOrder).toBe(nodeDns.setDefaultResultOrder)
    dnsPromises.setDefaultResultOrder('ipv6first')
    expect(dns.getDefaultResultOrder()).toBe('ipv6first')
    expect(dns.default.getDefaultResultOrder()).toBe('ipv6first')
    dns.setDefaultResultOrder('ipv4first')
    expect(dnsPromises.getDefaultResultOrder()).toBe('ipv4first')
  })

  it.each(['verbatim', 'ipv4first', 'ipv6first'] as const)('takes %s and answers it', async (order) => {
    installFakeOrivon()
    const { setDefaultResultOrder, getDefaultResultOrder } = await import('../dns.js')
    expect(setDefaultResultOrder(order)).toBeUndefined()
    expect(getDefaultResultOrder()).toBe(order)
  })

  it.each([undefined, null, 1, '', 'x', 'IPv4first', 'verbatim ', {}, [], true])('refuses %j as Node does, with Node\'s words', async (value) => {
    installFakeOrivon()
    const { setDefaultResultOrder, getDefaultResultOrder } = await import('../dns.js')
    const nodeError = thrownBy(() => { nodeDns.setDefaultResultOrder(value as never) })
    expect(nodeError?.code).toBe('ERR_INVALID_ARG_VALUE')
    expect(thrownBy(() => { setDefaultResultOrder(value as never) })).toEqual(nodeError)
    expect(getDefaultResultOrder()).toBe('verbatim')
  })

  it('is measured the way it reads: members of Node 24 with the same arity', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    expect([dns.getDefaultResultOrder.length, dns.setDefaultResultOrder.length])
      .toEqual([nodeDns.getDefaultResultOrder.length, nodeDns.setDefaultResultOrder.length])
    expect([dns.getDefaultResultOrder.name, dns.setDefaultResultOrder.name])
      .toEqual([nodeDns.getDefaultResultOrder.name, nodeDns.setDefaultResultOrder.name])
  })
})

describe('dns.lookup arranges its answers by the order', () => {
  async function allOf (options: Record<string, unknown>, before?: (dns: typeof import('../dns.js')) => void): Promise<string[]> {
    installFakeOrivon()
    const dns = await import('../dns.js')
    before?.(dns)
    const results = await new Promise<Array<{ address: string }>>((resolve, reject) => {
      dns.lookup('many.example', { all: true, ...options } as never, ((error: Error | null, addresses: Array<{ address: string }>) => { if (error !== null) reject(error); else resolve(addresses) }) as never)
    })
    return addressesOf(results)
  }

  const VERBATIM = ['2001:db8::1', '203.0.113.1', '2001:db8::2', '203.0.113.2']
  const V4_FIRST = ['203.0.113.1', '203.0.113.2', '2001:db8::1', '2001:db8::2']
  const V6_FIRST = ['2001:db8::1', '2001:db8::2', '203.0.113.1', '203.0.113.2']

  it('keeps the resolver\'s order by default', async () => {
    expect(await allOf({})).toEqual(VERBATIM)
  })

  it.each([
    ['verbatim', VERBATIM],
    ['ipv4first', V4_FIRST],
    ['ipv6first', V6_FIRST]
  ] as const)('puts the answers in the %s order when the call asks for it, each family keeping the resolver\'s order', async (order, expected) => {
    expect(await allOf({ order })).toEqual(expected)
  })

  it.each([
    ['verbatim', VERBATIM],
    ['ipv4first', V4_FIRST],
    ['ipv6first', V6_FIRST]
  ] as const)('uses the default %s when the call names no order, and the call\'s own order over it', async (defaultOrder, expected) => {
    expect(await allOf({}, (dns) => { dns.setDefaultResultOrder(defaultOrder) })).toEqual(expected)
    expect(await allOf({ order: 'verbatim' }, (dns) => { dns.setDefaultResultOrder(defaultOrder) })).toEqual(VERBATIM)
    expect(await allOf({ order: 'ipv4first' }, (dns) => { dns.setDefaultResultOrder(defaultOrder) })).toEqual(V4_FIRST)
    expect(await allOf({ order: 'ipv6first' }, (dns) => { dns.setDefaultResultOrder(defaultOrder) })).toEqual(V6_FIRST)
  })

  it('reads the older verbatim flag: true is verbatim, false is ipv4first, whatever the default says', async () => {
    expect(await allOf({ verbatim: true }, (dns) => { dns.setDefaultResultOrder('ipv6first') })).toEqual(VERBATIM)
    expect(await allOf({ verbatim: false }, (dns) => { dns.setDefaultResultOrder('ipv6first') })).toEqual(V4_FIRST)
    expect(await allOf({ verbatim: false })).toEqual(V4_FIRST)
  })

  it('lets `order` win over `verbatim`, and ignores either when it is null or undefined', async () => {
    expect(await allOf({ verbatim: true, order: 'ipv6first' })).toEqual(V6_FIRST)
    expect(await allOf({ verbatim: false, order: 'verbatim' })).toEqual(VERBATIM)
    expect(await allOf({ order: null, verbatim: null }, (dns) => { dns.setDefaultResultOrder('ipv6first') })).toEqual(V6_FIRST)
    expect(await allOf({ order: undefined, verbatim: undefined }, (dns) => { dns.setDefaultResultOrder('ipv4first') })).toEqual(V4_FIRST)
  })

  it('picks the first of the ordered answers when the call asks for one address', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    const first = async (options: Record<string, unknown>): Promise<string> => {
      const result = await dns.promises.lookup('many.example', options as never) as { address: string }
      return result.address
    }
    expect(await first({})).toBe('2001:db8::1')
    expect(await first({ order: 'ipv4first' })).toBe('203.0.113.1')
    dns.setDefaultResultOrder('ipv4first')
    expect(await first({})).toBe('203.0.113.1')
    expect(await first({ order: 'ipv6first' })).toBe('2001:db8::1')
  })

  it('narrows to the family asked for before it orders, and the order cannot bring back the other family', async () => {
    expect(await allOf({ family: 4, order: 'ipv6first' })).toEqual(['203.0.113.1', '203.0.113.2'])
    expect(await allOf({ family: 6, order: 'ipv4first' })).toEqual(['2001:db8::1', '2001:db8::2'])
  })

  it('reads the default for dns.promises.lookup too, and a change of it takes effect on the next call', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    const dnsPromises = await import('../dns-promises.js')
    expect(addressesOf(await dnsPromises.lookup('many.example', { all: true }) as Array<{ address: string }>)).toEqual(VERBATIM)
    dnsPromises.setDefaultResultOrder('ipv4first')
    expect(addressesOf(await dns.promises.lookup('many.example', { all: true }) as Array<{ address: string }>)).toEqual(V4_FIRST)
  })

  it('answers an IP literal and localhost as it did, whatever the order', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    dns.setDefaultResultOrder('ipv6first')
    expect(await dns.promises.lookup('203.0.113.9', { all: true })).toEqual([{ address: '203.0.113.9', family: 4 }])
    expect(await dns.promises.lookup('localhost')).toEqual({ address: '127.0.0.1', family: 4 })
  })
})

describe('the options of lookup that choose the order are checked as Node checks them', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['an unknown order', { order: 'x' }],
    ['a number for the order', { order: 1 }],
    ['an empty order', { order: '' }],
    ['a differently written order', { order: 'IPv4first' }],
    ['a string for verbatim', { verbatim: 'x' }],
    ['a number for verbatim', { verbatim: 1 }],
    ['both bad: verbatim is checked first', { verbatim: 'x', order: 'y' }]
  ]

  it.each(cases)('%s throws at the call: Node\'s error, for the callback form and the promise form', async (_label, options) => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    const expected = thrownBy(() => { nodeDns.lookup('many.example', options, () => {}) })
    expect(expected?.code).toMatch(/^ERR_INVALID_ARG_(VALUE|TYPE)$/)
    expect(thrownBy(() => { dns.lookup('many.example', options as never, (() => {}) as never) })).toEqual(expected)
    expect(thrownBy(() => { void dns.promises.lookup('many.example', options as never) })).toEqual(expected)
    expect(thrownBy(() => { void nodeDnsPromises.lookup('many.example', options) })).toEqual(expected)
  })

  it('checks them before it answers an IP literal, as Node does', async () => {
    installFakeOrivon()
    const dns = await import('../dns.js')
    expect(thrownBy(() => { dns.lookup('203.0.113.1', { order: 'x' } as never, (() => {}) as never) })?.code).toBe('ERR_INVALID_ARG_VALUE')
  })

  it('asks the browser nothing when the order is refused', async () => {
    const calls: string[] = []
    ;(globalThis as GlobalWithOrivon).orivon = { net: { lookup: async (opts: { hostname: string }) => { calls.push(opts.hostname); return MIXED } } } as unknown as Orivon
    const dns = await import('../dns.js')
    expect(thrownBy(() => { dns.lookup('many.example', { order: 'x' } as never, (() => {}) as never) })).toBeDefined()
    expect(calls).toEqual([])
  })
})
