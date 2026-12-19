// net.SocketAddress: the cases of Node's test/parallel/test-socketaddress.js (v24.11.1), then the same calls on real
// Node's class beside the shim's, so a name, a code and a message that differ are found, then generated IPv6 texts.

import { SocketAddress as NodeSocketAddress } from 'node:net'
import { inspect as nodeInspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { SocketAddress } from '../socket-address.js'
import { outcome, random } from './support/outcome.js'

/** SocketAddress as either implementation has it, typed loosely: @types/node lacks `isSocketAddress` and takes a narrower options type. */
interface AddressInstance { address: string, port: number, family: string, flowlabel: number, toJSON: () => { address: string, port: number, family: string, flowlabel: number } }
interface Constructor {
  new (options?: unknown): AddressInstance
  readonly prototype: object
  readonly length: number
  readonly name: string
  parse: (input?: unknown) => AddressInstance | undefined
  isSocketAddress: (value?: unknown) => boolean
}
const Shim = SocketAddress as unknown as Constructor
const Real = NodeSocketAddress as unknown as Constructor

const plain = (value: unknown): unknown => value === undefined || value === null ? value : (value as { toJSON: () => unknown }).toJSON()
const made = (Class: Constructor, options?: unknown): unknown => outcome(() => options === undefined ? new Class() : new Class(options), plain)
const parsed = (Class: Constructor, input?: unknown): unknown => outcome(() => Class.parse(input), plain)

describe('net.SocketAddress, as Node\'s own test checks it', () => {
  it('has reasonable defaults', () => {
    expect(new SocketAddress().toJSON()).toEqual({ address: '127.0.0.1', port: 0, family: 'ipv4', flowlabel: 0 })
    expect(new SocketAddress({}).toJSON()).toEqual({ address: '127.0.0.1', port: 0, family: 'ipv4', flowlabel: 0 })
    expect(new SocketAddress({ family: 'ipv6' }).toJSON()).toEqual({ address: '::', port: 0, family: 'ipv6', flowlabel: 0 })
  })

  it('takes an address, a port and a flow label', () => {
    expect(new SocketAddress({ address: '123.123.123.123', port: 80 }).toJSON()).toEqual({ address: '123.123.123.123', port: 80, family: 'ipv4', flowlabel: 0 })
    expect(new SocketAddress({ family: 'ipv6', flowlabel: 1 }).toJSON()).toEqual({ address: '::', port: 0, family: 'ipv6', flowlabel: 1 })
  })

  it('keeps a flow label only on an IPv6 address', () => {
    expect(new SocketAddress({ address: '1.2.3.4', flowlabel: 5 }).flowlabel).toBe(0)
    expect(new SocketAddress({ family: 'ipv6', flowlabel: 0xfffff }).flowlabel).toBe(0xfffff)
  })

  it('validates its input', () => {
    for (const options of [1, false, 'hello']) expect(() => new SocketAddress(options as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    for (const family of [1, false, {}, [], 'test']) expect(() => new SocketAddress({ family })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    for (const address of [1, false, {}, []]) expect(() => new SocketAddress({ address })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    for (const port of [-1, false, {}, []]) expect(() => new SocketAddress({ port })).toThrow(expect.objectContaining({ code: 'ERR_SOCKET_BAD_PORT' }))
    expect(() => new SocketAddress({ flowlabel: -1 })).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
  })

  it('refuses a text that is no address of the family, with ERR_INVALID_ADDRESS', () => {
    for (const options of [{ address: '999.1.1.1' }, { address: '01.1.1.1' }, { address: '::1' }, { address: '1.2.3.4', family: 'ipv6' }, { address: 'localhost' }]) {
      expect(() => new SocketAddress(options)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ADDRESS', message: 'Invalid socket address' }))
    }
  })

  it('is a SocketAddress to isSocketAddress, and nothing else is', () => {
    expect(Shim.isSocketAddress(new SocketAddress())).toBe(true)
    for (const value of [{}, null, undefined, 1, 'x', [], { address: '1.2.3.4' }]) expect(Shim.isSocketAddress(value)).toBe(false)
  })

  it('parses an address and port the way a URL reads a host', () => {
    const good = [
      { input: '1.2.3.4', address: '1.2.3.4', port: 0, family: 'ipv4' },
      { input: '192.168.257:1', address: '192.168.1.1', port: 1, family: 'ipv4' },
      { input: '256', address: '0.0.1.0', port: 0, family: 'ipv4' },
      { input: '999999999:12', address: '59.154.201.255', port: 12, family: 'ipv4' },
      { input: '0xffffffff', address: '255.255.255.255', port: 0, family: 'ipv4' },
      { input: '0x.0x.0', address: '0.0.0.0', port: 0, family: 'ipv4' },
      { input: '[1:0::]', address: '1::', port: 0, family: 'ipv6' },
      { input: '[1::8]:123', address: '1::8', port: 123, family: 'ipv6' }
    ]
    for (const each of good) {
      const address = Shim.parse(each.input)
      expect([address?.address, address?.port, address?.family]).toEqual([each.address, each.port, each.family])
    }
    for (const input of ['not an ip', 'abc.123', '259.1.1.1', '12:12:12']) expect(Shim.parse(input)).toBeUndefined()
    expect(() => Shim.parse(1 as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })
})

describe('net.SocketAddress beside real Node', () => {
  const OPTIONS: unknown[] = [
    undefined, {}, 1, null, [], () => {}, false, 'hello',
    { family: 'test' }, { family: 1 }, { family: {} }, { family: [] }, { family: 'IPv6' }, { family: 'IPV4' }, { family: 'IPv4' }, { family: undefined }, { family: null },
    { family: { toLowerCase: () => 'ipv6' } },
    { address: 1 }, { address: null }, { address: undefined }, { address: [] }, { address: '999.1.1.1' }, { address: '01.1.1.1' }, { address: '::1' },
    { address: '1.2.3.4', family: 'ipv6' }, { address: '127.0.0.1\0junk' }, { address: '' },
    { address: 'fe80::1%eth0', family: 'ipv6' }, { address: 'fe80::1%1', family: 'ipv6' }, { address: 'fe80::1%', family: 'ipv6' },
    { address: '::1:2', family: 'ipv6' }, { address: '::ffff:1.2.3.4', family: 'ipv6' }, { address: '::ffff:102:304', family: 'ipv6' }, { address: '::1.2.3.4', family: 'ipv6' },
    { address: '1:0::', family: 'ipv6' }, { address: '8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', family: 'ipv6' },
    { address: '2001:db8:0:0:1:0:0:1', family: 'ipv6' }, { address: '2001:0:0:1:0:0:0:1', family: 'ipv6' }, { address: '1:0:2:0:3:0:4:0', family: 'ipv6' },
    { address: '0:0:0:0:0:ffff:0:0', family: 'ipv6' }, { address: '64:ff9b::1.2.3.4', family: 'ipv6' }, { address: '::', family: 'ipv6' }, { address: '1::', family: 'ipv6' },
    { address: 'ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255', family: 'ipv6' }, { address: '1:2:3:4:5:6:7:8:9', family: 'ipv6' },
    { port: '80' }, { port: 1.5 }, { port: -1 }, { port: 65536 }, { port: 65535 }, { port: false }, { port: {} }, { port: null }, { port: ' ' }, { port: '' }, { port: '0x10' }, { port: '1e2' }, { port: -0 }, { port: undefined },
    { flowlabel: -1 }, { flowlabel: 1.5 }, { flowlabel: '1' }, { flowlabel: 2 ** 32 }, { flowlabel: NaN }, { flowlabel: null }, { flowlabel: 5 }, { family: 'ipv6', flowlabel: 0xfffff }, { family: 'ipv6', flowlabel: 1 },
    { address: '1.2.3.4', port: 99, flowlabel: 1 }
  ]

  it.each(OPTIONS.map((options, index) => [index, options] as const))('new SocketAddress(#%i) answers or throws what Node does', (_index, options) => {
    expect(made(Shim, options)).toEqual(made(Real, options))
  })

  it('answers address, port, family, flowlabel and toJSON as Node does, and only those', () => {
    for (const Class of [Shim, Real]) {
      const address = new Class({ address: '8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', family: 'ipv6', port: 7 })
      expect([address.address, address.port, address.family, address.flowlabel]).toEqual(['8592:757c:efae:4e45:fb5d:d62a:d00:8e17', 7, 'ipv6', 0])
      expect(Object.keys(address.toJSON())).toEqual(['address', 'port', 'family', 'flowlabel'])
      expect(Object.keys(address)).toEqual([])
      expect(Reflect.ownKeys(address).map((key) => key.toString())).toEqual(['Symbol(kHandle)', 'Symbol(kDetail)'])
      expect(Object.getOwnPropertyNames(Class.prototype)).toEqual(['constructor', 'address', 'port', 'family', 'flowlabel', 'toJSON'])
      expect([Class.length, Class.name, Class.parse.length, Class.isSocketAddress.length]).toEqual([0, 'SocketAddress', 1, 1])
    }
  })

  it('cannot be called without new, and a getter read off the prototype fails as Node\'s does', () => {
    for (const Class of [Shim, Real]) {
      expect(() => (Class as unknown as () => unknown)()).toThrow(TypeError)
      expect(() => (Class.prototype as AddressInstance).address).toThrow(TypeError)
    }
  })

  const INPUTS = [
    '1.2.3.4', '1.2.3.4:80', '1.2.3.4:81', '[::1]:80', '[::1]:8080', '[::1]', 'a.b', '', ':80', '1.2.3.4:99999', '127.0.0.1:65535', 'http://1.2.3.4', 'fe80::1',
    '[fe80::1%eth0]:1', '1.2.3.4/path', '1.2.3.4?x', 'user@1.2.3.4:5', '1.2.3.4:abc', '[1.2.3.4]', '0:0', '192.168.257:1', '256', '0xffffffff', '[1:0::]', '[1::8]:123',
    '0x.0x.0', 'not an ip', 'abc.123', '259.1.1.1', '12:12:12', '[::ffff:1.2.3.4]:9', '[::1', '::1]', '1.2.3.4:', ' 1.2.3.4', '1.2.3.4 ', '1.2.3.4#x', '[0:0:0:0:0:0:0:1]:2', '08.1.1.1', '1.1', '1'
  ]

  it.each(INPUTS.map((input) => [input] as const))('parse(%j) answers what Node does', (input) => {
    expect(parsed(Shim, input)).toEqual(parsed(Real, input))
  })

  it('parse refuses what is not a string as Node does', () => {
    for (const input of [undefined, null, 1, {}, [], 1n]) expect(parsed(Shim, input)).toEqual(parsed(Real, input))
  })

  it('isSocketAddress answers as Node\'s does', () => {
    for (const Class of [Shim, Real]) {
      const address = new Class()
      expect([address, {}, null, undefined, 1, Object.create(address)].map((value) => Class.isSocketAddress(value))).toEqual([true, false, false, false, false, true])
    }
  })

  it('is written by util.inspect as Node writes it', () => {
    const addresses = [{ address: '1.2.3.4', port: 5 }, { address: '8592:757c:efae:4e45:fb5d:d62a:0d00:8e17', family: 'ipv6', port: 7 }, {}]
    for (const options of addresses) {
      for (const depth of [-1, 0, 2, null]) {
        expect(nodeInspect(new SocketAddress(options), { depth })).toEqual(nodeInspect(new Real(options), { depth }))
      }
      expect(nodeInspect({ inner: [new SocketAddress(options)] })).toEqual(nodeInspect({ inner: [new Real(options)] }))
    }
  })
})

describe('net.SocketAddress on generated IPv6 texts', () => {
  /** An address text of eight groups, with a run of zero groups, an IPv4-mapped or IPv4-compatible tail, or a zone, sometimes. */
  function texts (count: number): string[] {
    const next = random(7)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const word = (): string => pick(['0', '0', '0', '1', '2', 'ffff', 'FFFF', 'abcd', '0db8', '00ff', '8e17', 'd00', '1234'])
    const out: string[] = []
    while (out.length < count) {
      const groups = Array.from({ length: 8 }, word)
      const style = Math.floor(next() * 7)
      if (style === 0) out.push(groups.join(':'))
      else if (style === 1) {
        const from = Math.floor(next() * 8)
        const to = from + Math.floor(next() * (8 - from))
        out.push(`${groups.slice(0, from).join(':')}::${groups.slice(to + 1).join(':')}`)
      } else if (style === 2) out.push(`::ffff:${groups.slice(6).map((each) => parseInt(each, 16) & 0xff).join('.')}`)
      else if (style === 3) out.push(`::${[1, 2, 3, 4].map(() => Math.floor(next() * 256)).join('.')}`)
      else if (style === 4) out.push(`${groups.slice(0, 6).join(':')}:${[1, 2, 3, 4].map(() => Math.floor(next() * 256)).join('.')}`)
      else if (style === 5) out.push(`${groups.slice(0, 1 + Math.floor(next() * 7)).join(':')}%${pick(['eth0', '1', 'lo', ''])}`)
      else out.push(pick(['::', '::1', '1::', '::2:3', '1::2', '0:0:0:0:0:0:0:0', '0:0:0:0:0:0:1:2', '0:0:0:0:0:ffff:a00:1', '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8']))
    }
    return out
  }

  it('reads and writes 6000 texts as Node does: the compressed form, the dotted tail, a zone dropped', () => {
    const different: string[] = []
    for (const address of texts(6000)) {
      const options = { address, family: 'ipv6' }
      const mine = made(Shim, options)
      const node = made(Real, options)
      if (JSON.stringify(mine) !== JSON.stringify(node)) different.push(`${address}: shim ${JSON.stringify(mine)}, Node ${JSON.stringify(node)}`)
    }
    expect(different.slice(0, 20)).toEqual([])
  })

  it('reads and writes IPv4 texts as Node does', () => {
    const next = random(11)
    const different: string[] = []
    const part = (): string => String([0, 1, 9, 10, 99, 100, 255, 256, 300, 7][Math.floor(next() * 10)]) + (next() < 0.05 ? '0' : '')
    for (let index = 0; index < 3000; index++) {
      const address = [part(), part(), part(), part()].join('.')
      const mine = made(Shim, { address })
      const node = made(Real, { address })
      if (JSON.stringify(mine) !== JSON.stringify(node)) different.push(`${address}: shim ${JSON.stringify(mine)}, Node ${JSON.stringify(node)}`)
    }
    expect(different.slice(0, 20)).toEqual([])
  })
})

describe('where net.SocketAddress differs from Node', () => {
  it('is not cloned by structuredClone or postMessage: it arrives as a plain object, where Node\'s arrives as a SocketAddress', () => {
    const sent = { address: '1.2.3.4', port: 9 }
    const clone = structuredClone(new SocketAddress(sent))
    expect(clone instanceof SocketAddress).toBe(false)
    expect(Shim.isSocketAddress(clone)).toBe(false)
    const nodeClone = structuredClone(new Real(sent))
    expect(nodeClone instanceof Real).toBe(true)
    expect(Real.isSocketAddress(nodeClone)).toBe(true)
  })

  it('throws a RangeError for an IPv6 flow label past 20 bits, where Node ends the process with an assertion', () => {
    for (const flowlabel of [2 ** 20, 2 ** 31, 2 ** 32 - 1]) {
      expect(() => new SocketAddress({ family: 'ipv6', flowlabel })).toThrow(expect.objectContaining({
        name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: `The value of "options.flowlabel" is out of range. It must be >= 0 && <= 1048575. Received ${String(flowlabel)}`
      }))
    }
    // An IPv4 address has no flow label, so the number is checked as a number only.
    expect(new SocketAddress({ address: '1.2.3.4', flowlabel: 2 ** 20 }).flowlabel).toBe(0)
  })
})
