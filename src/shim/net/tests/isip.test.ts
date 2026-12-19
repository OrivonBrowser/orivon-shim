import { isIP as nodeIsIP, isIPv4 as nodeIsIPv4, isIPv6 as nodeIsIPv6 } from 'node:net'
import { describe, expect, it } from 'vitest'
import { isIP, isIPv4, isIPv6 } from '../isip.js'
import { IPV4_ACCEPTED, IPV4_REFUSED, IPV6_ACCEPTED, IPV6_REFUSED } from './support/ip-corpus.js'
import { random } from './support/outcome.js'

describe('isIP', () => {
  it('recognises IPv4 literals', () => {
    expect(isIP('67.215.246.10')).toBe(4)
    expect(isIP('127.0.0.1')).toBe(4)
    expect(isIP('0.0.0.0')).toBe(4)
    expect(isIP('255.255.255.255')).toBe(4)
  })

  it('recognises IPv6 literals', () => {
    expect(isIP('::1')).toBe(6)
    expect(isIP('::')).toBe(6)
    expect(isIP('2001:db8::1')).toBe(6)
    expect(isIP('fe80::1')).toBe(6)
  })

  it('returns 0 for a hostname -- exactly the DHT bootstrap case', () => {
    expect(isIP('router.bittorrent.com')).toBe(0)
    expect(isIP('dht.transmissionbt.com')).toBe(0)
  })

  it('rejects an out-of-range octet', () => {
    expect(isIP('999.1.1.1')).toBe(0)
    expect(isIP('1.2.3.256')).toBe(0)
  })

  it('rejects garbage', () => {
    expect(isIP('')).toBe(0)
    expect(isIP('not an address')).toBe(0)
  })

  it('isIPv4/isIPv6 agree with isIP', () => {
    expect(isIPv4('10.0.0.1')).toBe(true)
    expect(isIPv6('10.0.0.1')).toBe(false)
    expect(isIPv6('::1')).toBe(true)
    expect(isIPv4('::1')).toBe(false)
  })
})

describe('isIP, isIPv4 and isIPv6 against the texts of Node\'s own tests', () => {
  it('say what Node says of every IPv4 text', () => {
    for (const text of IPV4_ACCEPTED) expect([text, isIPv4(text), isIP(text)]).toEqual([text, true, 4])
    for (const text of IPV4_REFUSED) expect([text, isIPv4(text)]).toEqual([text, false])
  })

  it('say what Node says of every IPv6 text', () => {
    for (const text of IPV6_ACCEPTED) expect([text, isIPv6(text), isIP(text)]).toEqual([text, true, 6])
    for (const text of IPV6_REFUSED) expect([text, isIPv6(text)]).toEqual([text, false])
  })

  it('accept the IPv6 forms with a dotted tail in all eight places, and a zone after any address', () => {
    expect(isIP('1:2:3:4:5:6:1.2.3.4')).toBe(6)
    expect(isIP('ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255')).toBe(6)
    expect(isIP('fe80::2008%eth0')).toBe(6)
    expect(isIP('fe80::2008%eth0.0')).toBe(6)
    expect(isIP('2001:db8::1%en0')).toBe(6)
    expect(isIP('fe80::2008%eth0@1')).toBe(0)
  })

  it('refuse an IPv4 part with a leading zero, as Node does', () => {
    expect(isIP('01.1.1.1')).toBe(0)
    expect(isIP('1.2.3.04')).toBe(0)
    expect(isIP('0000000192.168.0.200')).toBe(0)
    expect(isIP('0.0.0.0')).toBe(4)
  })

  it('read a value that is not a string as the text it converts to', () => {
    const odd: unknown[] = [undefined, null, '', 123, true, {}, { toString: () => '::2001:252:1:255.255.255.255' }, { toString: () => '127.0.0.1' }, { toString: () => 'bla' }, ['::1'], ['127.0.0.1'], 0n]
    for (const value of odd) {
      expect([isIP(value as string), isIPv4(value as string), isIPv6(value as string)])
        .toEqual([nodeIsIP(value as string), nodeIsIPv4(value as string), nodeIsIPv6(value as string)])
    }
    expect(isIP({ toString: () => '::2001:252:1:255.255.255.255' } as unknown as string)).toBe(6)
    expect(isIPv4({ toString: () => '127.0.0.1' } as unknown as string)).toBe(true)
    expect(() => isIP(Symbol('x') as unknown as string)).toThrow(TypeError)
    expect(() => nodeIsIP(Symbol('x') as unknown as string)).toThrow(TypeError)
  })
})

describe('isIP against real Node on generated texts', () => {
  /** Texts built from the parts of an address, so most are close to one and some are one. */
  function texts (count: number): string[] {
    const next = random(20240601)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const group = (): string => pick(['0', '00', '000', '0000', '1', 'a', 'A', 'ff', 'FFFF', 'fffff', 'dead', 'beef', '0db8', '2001', '12345', 'g', ''])
    const octet = (): string => pick(['0', '1', '9', '10', '99', '100', '199', '200', '249', '250', '255', '256', '300', '01', '001', '1000', ''])
    const groups = (most: number): string => Array.from({ length: Math.floor(next() * most) }, group).join(':')
    const dotted = (): string => [octet(), octet(), octet(), octet()].join('.')
    const out: string[] = []
    while (out.length < count) {
      const kind = Math.floor(next() * 5)
      if (kind === 0) out.push(dotted())
      else if (kind === 1) out.push(`${group()}:${groups(9)}`)
      else if (kind === 2) out.push(`${groups(7)}::${groups(7)}`)
      else if (kind === 3) out.push(`${groups(7)}:${dotted()}`)
      else out.push(`${pick(['::', 'fe80::', '1::', '::1'])}${group()}${pick(['', '%eth0', '%1', '%', '%a b', '%eth0@1', '.', ':'])}`)
    }
    return out
  }

  it('gives the answer Node gives for 20000 texts', () => {
    const different: string[] = []
    for (const text of texts(20000)) {
      const mine = [isIP(text), isIPv4(text), isIPv6(text)]
      const node = [nodeIsIP(text), nodeIsIPv4(text), nodeIsIPv6(text)]
      if (mine.join() !== node.join()) different.push(`${JSON.stringify(text)}: shim ${mine.join()}, Node ${node.join()}`)
    }
    expect(different.slice(0, 20)).toEqual([])
  })
})
