// net.BlockList: the cases of Node's test/parallel/test-blocklist.js (v24.11.1), then the same calls on real Node's
// class beside the shim's: the errors of every bad argument, then 400 lists built by the same random calls on both and
// asked the same questions, which is where the IPv4-mapped and prefix rules (`::ffff:1.2.0.0/112`, `/8` of a mapped
// address, a range across the mapped boundary) are held to what Node answers.

import { BlockList as NodeBlockList, SocketAddress as NodeSocketAddress } from 'node:net'
import { inspect as nodeInspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect as pageInspect } from '../../polyfills/util.js'
import { BlockList } from '../block-list.js'
import { SocketAddress } from '../socket-address.js'
import { outcome, random } from './support/outcome.js'

describe('net.BlockList, as Node\'s own test checks it', () => {
  it('refuses a bad address, range or family with the errors Node throws', () => {
    const list = new BlockList()
    for (const value of [1, [], {}, null, 1n, undefined]) {
      expect(() => list.addAddress(value)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
      expect(() => list.addRange(value, '1.1.1.1')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
      expect(() => list.addRange('1.1.1.1', value)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    }
    for (const family of [1, [], {}, null, 1n]) {
      expect(() => list.addAddress('1.1.1.1', family)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
      expect(() => list.addRange('1.1.1.1', '1.1.1.2', family)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    }
    expect(() => list.addAddress('1.1.1.1', 'foo')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => list.addRange('1.1.1.1', '1.1.1.2', 'foo')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
  })

  it('checks addresses against addresses, in both families, with the family case-insensitive', () => {
    const list = new BlockList()
    list.addAddress('1.1.1.1')
    list.addAddress('8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', 'ipv6')
    list.addAddress('::ffff:1.1.1.2', 'ipv6')
    expect(list.check('1.1.1.1')).toBe(true)
    expect(list.check('1.1.1.1', 'ipv6')).toBe(false)
    expect(list.check('8592:757c:efae:4e45:fb5d:d62a:0d00:8e17')).toBe(false)
    expect(list.check('8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', 'ipv6')).toBe(true)
    expect(list.check('::ffff:1.1.1.1', 'ipv6')).toBe(true)
    expect(list.check('::ffff:1.1.1.1', 'IPV6')).toBe(true)
    expect(list.check('1.1.1.2')).toBe(true)
    expect(list.check('1.2.3.4')).toBe(false)
    expect(list.check('::1', 'ipv6')).toBe(false)
  })

  it('takes a SocketAddress wherever it takes an address', () => {
    const list = new BlockList()
    const first = new SocketAddress({ address: '1.1.1.1' })
    const second = new SocketAddress({ address: '8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', family: 'ipv6' })
    list.addAddress(first)
    list.addAddress(second)
    list.addAddress('::ffff:1.1.1.2', 'ipv6')
    list.addRange(new SocketAddress({ address: '10.0.0.1' }), new SocketAddress({ address: '10.0.0.10' }))
    list.addSubnet(new SocketAddress({ address: '172.16.0.0' }), 12)
    expect(list.check(first)).toBe(true)
    expect(list.check(second)).toBe(true)
    expect(list.check(new SocketAddress({ address: '1.1.1.2', port: 80 }))).toBe(true)
    expect(list.check(new SocketAddress({ address: '10.0.0.10', port: 9 }))).toBe(true)
    expect(list.check(new SocketAddress({ address: '172.31.255.255' }))).toBe(true)
    expect(list.check(new SocketAddress({ address: '172.32.0.0' }))).toBe(false)
  })

  it('checks ranges, and subnets that do not end on a byte', () => {
    const list = new BlockList()
    list.addRange('1.1.1.1', '1.1.1.10')
    list.addRange('::1', '::f', 'ipv6')
    list.addSubnet('10.0.0.0', 27)
    list.addSubnet('8592:757c:efaf::', 51, 'ipv6')
    expect(list.check('1.1.1.0')).toBe(false)
    for (let n = 1; n <= 10; n++) expect(list.check(`1.1.1.${String(n)}`)).toBe(true)
    expect(list.check('1.1.1.11')).toBe(false)
    expect(list.check('::0', 'ipv6')).toBe(false)
    for (let n = 1; n <= 15; n++) expect(list.check(`::${n.toString(16)}`, 'ipv6')).toBe(true)
    expect(list.check('::10', 'ipv6')).toBe(false)
    for (let n = 0; n <= 31; n++) expect(list.check(`10.0.0.${String(n)}`)).toBe(true)
    expect(list.check('10.0.0.32')).toBe(false)
    expect(list.check('8592:757c:efaf:1fff:ffff:ffff:ffff:ffff', 'ipv6')).toBe(true)
    expect(list.check('8592:757c:efaf:2fff:ffff:ffff:ffff:ffff', 'ipv6')).toBe(false)
  })

  it('holds an IPv4 rule for the IPv4-mapped form of an address, as Node does (nodejs/node#39074)', () => {
    const list = new BlockList()
    list.addRange('10.0.0.2', '10.0.0.10')
    expect(list.check('10.0.0.2')).toBe(true)
    expect(list.check('::ffff:0a00:0002', 'ipv6')).toBe(true)
    expect(list.check('::ffff:0a00:000a', 'ipv6')).toBe(true)
    expect(list.check('::ffff:c0a8:0003', 'ipv6')).toBe(false)
    expect(list.check('::ffff:ffff:ffff', 'ipv6')).toBe(false)
    expect(list.check('255.255.255.255')).toBe(false)
  })

  it('lists its rules newest first, in Node\'s words', () => {
    const list = new BlockList()
    list.addAddress('1.1.1.1')
    list.addRange('10.0.0.1', '10.0.0.10')
    list.addSubnet('8592:757c:efae:4e45::', 64, 'IpV6')
    expect(list.rules).toEqual(['Subnet: IPv6 8592:757c:efae:4e45::/64', 'Range: IPv4 10.0.0.1-10.0.0.10', 'Address: IPv4 1.1.1.1'])
    expect(list.rules).not.toBe(list.rules)
  })

  it('refuses a range that ends before it starts, and a prefix out of range', () => {
    const list = new BlockList()
    expect(() => list.addRange('1.1.1.2', '1.1.1.1')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => list.addSubnet(1, 1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => list.addSubnet('1.1.1.1', '')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => list.addSubnet('1.1.1.1', NaN)).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
    expect(() => list.addSubnet('', 1, 1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => list.addSubnet('', 1, '')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => list.addSubnet('1.1.1.1', -1, 'ipv4')).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
    expect(() => list.addSubnet('1.1.1.1', 33, 'ipv4')).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
    expect(() => list.addSubnet('::', -1, 'ipv6')).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
    expect(() => list.addSubnet('::', 129, 'ipv6')).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
    expect(() => list.check(1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => list.check('', 1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('answers false, not an error, for a text that is no address of the family', () => {
    const list = new BlockList()
    list.addAddress('1.1.1.1')
    expect(list.check('nope')).toBe(false)
    expect(list.check('1.1.1.1', 'bad')).toBe(false)
    expect(list.check('::1', 'ipv4')).toBe(false)
  })

  it('knows a BlockList from anything else', () => {
    expect(BlockList.isBlockList(new BlockList())).toBe(true)
    for (const value of [{}, null, undefined, 1, 'x', []]) expect(BlockList.isBlockList(value)).toBe(false)
  })

  it('writes its rules out and reads them back, through toJSON, JSON.stringify and fromJSON', () => {
    const ruleList = ['Address: IPv4 10.0.0.5', 'Address: IPv6 ::', 'Subnet: IPv4 192.168.1.0/24', 'Subnet: IPv6 8592:757c:efae:4e45::/64']
    const original = new BlockList()
    original.addAddress('10.0.0.5')
    original.addAddress('::', 'ipv6')
    original.addSubnet('192.168.1.0', 24)
    original.addSubnet('8592:757c:efae:4e45::', 64, 'ipv6')
    for (const input of [1, null, Symbol('s'), [1, 2, 3], '123', [Symbol('s')], new Map()]) {
      expect(() => new BlockList().fromJSON(input)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    }
    const empty = new BlockList()
    empty.fromJSON(['1', '2', '3'])
    expect(empty.rules).toEqual([])
    const copies = [original.toJSON(), JSON.stringify(original), ruleList].map((data) => {
      const copy = new BlockList()
      copy.fromJSON(data)
      return copy
    })
    for (const copy of copies) {
      expect(copy.rules.sort()).toEqual(ruleList)
      for (const [address, family, blocked] of [['10.0.0.5', 'ipv4', true], ['10.0.0.6', 'ipv4', false], ['::', 'ipv6', true], ['::1', 'ipv6', false], ['192.168.1.0', 'ipv4', true], ['193.168.1.0', 'ipv4', false], ['8592:757c:efae:4e45::', 'ipv6', true], ['1111:1111:1111:1111::', 'ipv6', false]] as const) {
        expect(copy.check(address, family)).toBe(blocked)
      }
    }
  })
})

describe('net.BlockList beside real Node', () => {
  type List = {
    addAddress: (address?: unknown, family?: unknown) => void
    addRange: (start?: unknown, end?: unknown, family?: unknown) => void
    addSubnet: (network?: unknown, prefix?: unknown, family?: unknown) => void
    check: (address?: unknown, family?: unknown) => boolean
    fromJSON: (data?: unknown) => void
    toJSON: () => string[]
    rules: string[]
  }
  type Address = new (options?: unknown) => unknown
  const LISTS: Array<[string, new () => List, Address]> = [['shim', BlockList as unknown as new () => List, SocketAddress as unknown as Address], ['Node', NodeBlockList as unknown as new () => List, NodeSocketAddress as unknown as Address]]

  /** Runs `step` on a new list of each kind, and answers what each did. */
  const both = (step: (list: List, Make: Address) => unknown): [unknown, unknown] => {
    const [shim, node] = LISTS.map(([, Class, Make]) => outcome(() => step(new Class(), Make), (value) => value instanceof Array ? value : value === undefined ? undefined : JSON.parse(JSON.stringify(value))))
    return [shim, node]
  }

  const CALLS: Array<[string, (list: List, Make: Address) => unknown]> = [
    ['addAddress()', (list) => list.addAddress()],
    ['addAddress(1)', (list) => list.addAddress(1)],
    ['addAddress(null)', (list) => list.addAddress(null)],
    ['addAddress([])', (list) => list.addAddress([])],
    ['addAddress(1n)', (list) => list.addAddress(1n)],
    ['addAddress(Symbol)', (list) => list.addAddress(Symbol('x'))],
    ['addAddress(text, 1)', (list) => list.addAddress('1.1.1.1', 1)],
    ['addAddress(text, null)', (list) => list.addAddress('1.1.1.1', null)],
    ['addAddress(text, undefined)', (list) => list.addAddress('1.1.1.1', undefined)],
    ['addAddress(text, foo)', (list) => list.addAddress('1.1.1.1', 'foo')],
    ['addAddress(nope)', (list) => list.addAddress('nope')],
    ['addAddress(v6 text as ipv4)', (list) => list.addAddress('::1')],
    ['addRange(text)', (list) => list.addRange('1.1.1.1')],
    ['addRange(text, 1)', (list) => list.addRange('1.1.1.1', 1)],
    ['addRange(bad family)', (list) => list.addRange('1.1.1.1', '1.1.1.2', 'x')],
    ['addRange(reversed)', (list) => list.addRange('1.1.1.2', '1.1.1.1')],
    ['addRange(reversed v6)', (list) => list.addRange('8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', '::1', 'ipv6')],
    ['addRange(reversed SocketAddress)', (list, Make) => list.addRange(new Make({ address: '1.1.1.2' }), new Make({ address: '1.1.1.1' }))],
    ['addRange(equal)', (list) => { list.addRange('1.1.1.1', '1.1.1.1'); return list.rules }],
    ['addRange(v4 and v6 text)', (list) => list.addRange('1.1.1.1', '::2', 'ipv4')],
    ['addRange(v4 SocketAddress, v6 SocketAddress)', (list, Make) => { list.addRange(new Make({ address: '1.1.1.1' }), new Make({ address: '::2', family: 'ipv6' })); return list.rules }],
    ['addRange(mapped, v4)', (list, Make) => { list.addRange(new Make({ address: '::ffff:1.1.1.1', family: 'ipv6' }), new Make({ address: '1.1.1.9' })); return list.rules }],
    ['addRange(v4, mapped)', (list, Make) => { list.addRange(new Make({ address: '1.1.1.1' }), new Make({ address: '::ffff:1.1.1.9', family: 'ipv6' })); return list.rules }],
    ['addRange(v4, mapped, reversed)', (list, Make) => list.addRange(new Make({ address: '1.1.1.9' }), new Make({ address: '::ffff:1.1.1.1', family: 'ipv6' }))],
    ['addSubnet()', (list) => list.addSubnet()],
    ['addSubnet(text)', (list) => list.addSubnet('1.1.1.1')],
    ['addSubnet(prefix text)', (list) => list.addSubnet('1.1.1.1', '8')],
    ['addSubnet(prefix 1.5)', (list) => list.addSubnet('1.1.1.1', 1.5)],
    ['addSubnet(prefix 33)', (list) => list.addSubnet('1.1.1.1', 33)],
    ['addSubnet(prefix -1)', (list) => list.addSubnet('1.1.1.1', -1)],
    ['addSubnet(prefix NaN)', (list) => list.addSubnet('1.1.1.1', NaN)],
    ['addSubnet(prefix 2^31)', (list) => list.addSubnet('1.1.1.1', 2 ** 31)],
    ['addSubnet(prefix 129 v6)', (list) => list.addSubnet('::', 129, 'ipv6')],
    ['addSubnet(SocketAddress v6, 129)', (list, Make) => list.addSubnet(new Make({ address: '::', family: 'ipv6' }), 129)],
    ['check()', (list) => list.check()],
    ['check(1)', (list) => list.check(1)],
    ['check(text, 1)', (list) => list.check('1.1.1.1', 1)],
    ['check(object family)', (list) => list.check('1.1.1.1', { toLowerCase: () => 'ipv4' })],
    ['fromJSON()', (list) => list.fromJSON()],
    ['fromJSON(1)', (list) => list.fromJSON(1)],
    ['fromJSON(null)', (list) => list.fromJSON(null)],
    ['fromJSON([1])', (list) => list.fromJSON([1])],
    ['fromJSON("123")', (list) => list.fromJSON('123')],
    ['fromJSON("{}")', (list) => list.fromJSON('{}')],
    ['fromJSON(mixed JSON)', (list) => list.fromJSON('["a", 1]')],
    ['fromJSON(Map)', (list) => list.fromJSON(new Map())],
    ['fromJSON(Symbol)', (list) => list.fromJSON(Symbol('s'))],
    ['fromJSON(a sparse array)', (list) => list.fromJSON(['Address: IPv4 1.2.3.4', undefined])],
    ['fromJSON(rules with trailing text, a bad address, a bad subnet, a reversed range)', (list) => {
      const outcomes: unknown[] = []
      for (const rule of ['Address: IPv4 1.2.3.4 trailing', 'xx Address: IPv4 5.6.7.8', 'Address: IPv4 999.1.1.1', 'Subnet: IPv4 10.0.0.0/33', 'Range: IPv4 1.1.1.9-1.1.1.1', 'Address: IPv4 1.2.3.4extra', 'Subnet: IPv4 10.0.0.0/8', 'Range: IPv4 1.1.1.1-1.1.1.9']) {
        outcomes.push(outcome(() => list.fromJSON([rule])))
      }
      return [outcomes, list.rules]
    }],
    ['fromJSON(IPv6 rules, in any case, with a zone, mapped)', (list) => {
      list.fromJSON(['Address: IPv6 2001:db8::1', 'Subnet: IPv6 2001:db8::/32', 'Range: IPv6 ::1-::5', 'Address: IPv6 fe80::1%eth0', 'Address: ipv6 ::1', 'address: IPv6 ::2',  'Address: IPv4 ::1', 'Subnet: IPv6 1.2.3.4/8', 'IPv4 Address: IPv6 ::7'])
      return list.rules
    }],
    ['mixed rules, newest first', (list) => { list.addAddress('1.1.1.1'); list.addRange('2.2.2.2', '3.3.3.3'); list.addSubnet('4.4.4.0', 24); list.addAddress('::1', 'ipv6'); list.addAddress('1.1.1.1'); return list.rules }],
    ['a subnet with host bits set', (list) => { list.addSubnet('1.2.3.4', 16); list.addSubnet('2001:db8::5', 32, 'ipv6'); return [list.rules, list.check('1.2.9.9'), list.check('1.3.0.0'), list.check('2001:db8:1::', 'ipv6'), list.check('2001:db9::', 'ipv6')] }],
    ['toJSON and JSON.stringify', (list) => { list.addAddress('1.1.1.1'); return [list.toJSON(), JSON.stringify(list), list.toJSON() === list.rules] }]
  ]

  // Unlike Node, which reads only the hex part of a dotted tail and so restores another address, or none.
  it('restores the IPv4-mapped rules it writes itself', () => {
    const saved = new BlockList()
    saved.addAddress('::ffff:1.2.3.4', 'ipv6')
    saved.addSubnet('::ffff:10.0.0.0', 104, 'ipv6')
    saved.addRange('::ffff:2.2.2.1', '::ffff:2.2.2.9', 'ipv6')
    const restored = new BlockList()
    restored.fromJSON(JSON.stringify(saved))
    expect([...restored.rules].sort()).toEqual([...saved.rules].sort())
    expect(['1.2.3.4', '10.9.9.9', '2.2.2.5'].map((address) => restored.check(address))).toEqual([true, true, true])
  })

  it.each(CALLS.map(([name, step]) => [name, step] as const))('%s answers or throws what Node does', (_name, step) => {
    const [shim, node] = both(step)
    expect(shim).toEqual(node)
  })

  it('has Node\'s members, in Node\'s order, with Node\'s arities', () => {
    for (const Class of [BlockList, NodeBlockList]) {
      expect(Object.getOwnPropertyNames(Class.prototype)).toEqual(['constructor', 'addAddress', 'addRange', 'addSubnet', 'check', 'toJSON', 'fromJSON', 'rules'])
      expect(['addAddress', 'addRange', 'addSubnet', 'check', 'fromJSON', 'toJSON'].map((name) => (Class.prototype as unknown as Record<string, { length: number }>)[name]!.length)).toEqual([1, 2, 2, 1, 1, 0])
      expect([Class.length, Class.name, Object.getOwnPropertyNames(Class)]).toEqual([0, 'BlockList', ['length', 'name', 'prototype', 'isBlockList']])
      expect(Reflect.ownKeys(new Class()).map((key) => key.toString())).toEqual(['Symbol(kHandle)'])
      expect(() => (Class as unknown as () => unknown)()).toThrow(TypeError)
      expect(() => Class.prototype.rules).toThrow(TypeError)
      expect(() => Class.prototype.check.call({}, '1.1.1.1')).toThrow(TypeError)
      expect([new Class(), {}, null, undefined, 1, Object.create(new Class())].map((value) => Class.isBlockList(value))).toEqual([true, false, false, false, false, true])
    }
  })

  it('is written by util.inspect as Node writes it', () => {
    const written = (Class: new () => List): string[] => {
      const list = new Class()
      const empty = nodeInspect(list)
      list.addAddress('1.1.1.1')
      list.addRange('8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', '8592:757c:efae:4e45:fb5d:d62a:0d00:8e18', 'ipv6')
      return [empty, nodeInspect(list), nodeInspect(list, { depth: -1 }), nodeInspect(list, { depth: 0 }), nodeInspect({ list }, { depth: 0 }), nodeInspect({ list }, { depth: 1 }), nodeInspect({ list })]
    }
    expect(written(BlockList as unknown as new () => List)).toEqual(written(NodeBlockList as unknown as new () => List))
  })

  /** A random call on a list, as the arguments of a method: valid mostly, sometimes not. */
  function calls (seed: number, count: number): Array<{ method: 'addAddress' | 'addRange' | 'addSubnet', args: unknown[] }> {
    const next = random(seed)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const v4 = (): string => pick(['10.0.0.1', '10.0.0.2', '10.0.0.5', '10.0.0.10', '10.0.0.11', '10.0.0.200', '10.0.1.0', '10.255.0.0', '1.1.1.1', '192.168.1.1', '192.168.0.0', '0.0.0.0', '255.255.255.255', '127.0.0.1'])
    const v6 = (): string => pick(['::ffff:10.0.0.5', '::ffff:a00:5', '::ffff:a00:0002', '::ffff:1.1.1.1', '::ffff:0:0', '::ffff:ffff:ffff', '::', '::1', '::5', '::f', '::10', '::1:0:0', '::ffff', '2001:db8::', '2001:db8::1', '2001:db8:1::', '2001:db9::1', 'fe80::1', '8592:757c:efae:4e45::f', '8592:757c:efaf:1fff:ffff:ffff:ffff:ffff', '::a00:5', '::10.0.0.5'])
    const family = (): unknown => pick(['ipv4', 'ipv4', 'ipv4', 'ipv6', 'ipv6', 'ipv6', 'IPV6', 'IpV4', undefined])
    const text = (family: unknown): string => String(family).toLowerCase() === 'ipv6' ? v6() : v4()
    const prefix = (): unknown => pick([0, 1, 8, 16, 24, 31, 32, 33, 64, 96, 104, 112, 120, 127, 128, 129, -1, 7.5, '8'])
    const address = (family: unknown, Make: 'shim' | 'node'): unknown => next() < 0.15 ? { make: Make, address: text(family), family: String(family).toLowerCase() === 'ipv6' ? 'ipv6' : 'ipv4' } : text(family)
    return Array.from({ length: count }, () => {
      const kind = pick(['addAddress', 'addRange', 'addSubnet'] as const)
      const fam = family()
      if (kind === 'addAddress') return { method: kind, args: [address(fam, 'shim'), fam] }
      if (kind === 'addRange') return { method: kind, args: [address(fam, 'shim'), address(fam, 'shim'), fam] }
      return { method: kind, args: [address(fam, 'shim'), prefix(), fam] }
    })
  }

  /** The arguments with each `{ make, ... }` replaced by a SocketAddress of the class asked for. */
  const realised = (args: unknown[], Make: Address): unknown[] => args.map((arg) => typeof arg === 'object' && arg !== null && 'make' in arg ? new Make({ address: String((arg as unknown as { address: string }).address), family: String((arg as unknown as { family: string }).family) }) : arg)

  it('builds and answers 400 random lists as Node does', () => {
    const questions: Array<[string, unknown]> = []
    for (const text of ['10.0.0.1', '10.0.0.5', '10.0.0.10', '10.0.0.11', '10.0.1.0', '10.255.0.1', '192.168.1.1', '1.1.1.1', '0.0.0.0', '255.255.255.255']) for (const family of ['ipv4', 'ipv6']) questions.push([text, family])
    for (const text of ['::ffff:10.0.0.5', '::ffff:a00:5', '::ffff:ffff:ffff', '::ffff:0:0', '::ffff:1.1.1.1', '::', '::1', '::5', '::f', '::10', '::1:0:0', '::1:0:1', '::ffff', '2001:db8::', '2001:db8::7', '2001:db8:1::', '2001:db9::1', 'fe80::1', '8592:757c:efae:4e45::f', '8592:757c:efaf:1fff:ffff:ffff:ffff:ffff', '8592:757c:efaf:2fff:ffff:ffff:ffff:ffff', '::a00:5', '::10.0.0.5']) for (const family of ['ipv6', 'ipv4']) questions.push([text, family])
    const different: string[] = []
    for (let seed = 1; seed <= 400; seed++) {
      const script = calls(seed, 1 + (seed % 7))
      const shim = new BlockList() as unknown as List
      const node = new NodeBlockList() as unknown as List
      for (const { method, args } of script) {
        const mine = outcome(() => (shim[method] as (...rest: unknown[]) => unknown)(...realised(args, SocketAddress as unknown as Address)))
        const theirs = outcome(() => (node[method] as (...rest: unknown[]) => unknown)(...realised(args, NodeSocketAddress as unknown as Address)))
        if (JSON.stringify(mine) !== JSON.stringify(theirs)) different.push(`#${String(seed)} ${method}(${JSON.stringify(args)}): shim ${JSON.stringify(mine)}, Node ${JSON.stringify(theirs)}`)
      }
      if (JSON.stringify(shim.rules) !== JSON.stringify(node.rules)) different.push(`#${String(seed)} rules: shim ${JSON.stringify(shim.rules)}, Node ${JSON.stringify(node.rules)}`)
      for (const [text, family] of questions) {
        if (shim.check(text, family) !== node.check(text, family)) different.push(`#${String(seed)} check(${text}, ${String(family)}): shim ${String(shim.check(text, family))}, Node ${String(node.check(text, family))} over ${JSON.stringify(node.rules)}`)
      }
    }
    expect(different.slice(0, 10)).toEqual([])
  })
})

describe('where net.BlockList differs from Node', () => {
  it('is not cloned by structuredClone or postMessage: it arrives as a plain object that holds no rules, where Node\'s arrives as a BlockList that does', () => {
    const list = new BlockList()
    list.addAddress('1.1.1.1')
    const clone = structuredClone(list)
    expect(clone instanceof BlockList).toBe(false)
    expect(BlockList.isBlockList(clone)).toBe(false)
    const nodeList = new NodeBlockList()
    nodeList.addAddress('1.1.1.1')
    const nodeClone = structuredClone(nodeList)
    expect(nodeClone instanceof NodeBlockList).toBe(true)
    expect(nodeClone.check('1.1.1.1')).toBe(true)
  })

  it('is written by the page\'s util.inspect as Node\'s util.inspect writes it, through the class\'s own inspector', () => {
    const list = new BlockList()
    list.addAddress('1.1.1.1')
    const nodeList = new NodeBlockList()
    nodeList.addAddress('1.1.1.1')
    expect(pageInspect(list)).toBe("BlockList { rules: [ 'Address: IPv4 1.1.1.1' ] }")
    expect(pageInspect(list)).toBe(nodeInspect(nodeList))
    expect(pageInspect(new SocketAddress())).toBe(nodeInspect(new NodeSocketAddress({})))
  })
})
