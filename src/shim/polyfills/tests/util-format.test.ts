// `util.format` and `util.formatWithOptions` against Node 24.11.1: each placeholder with each kind of argument, a first
// argument that is no string, and the arguments left over.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { format, formatWithOptions } from '../util-format.js'
import { ALL, PRIMITIVES } from './util-inspect-cases.js'

class Printable { toString (): string { return 'printable!' } }
class Plain { a = 1 }
const withToPrimitive = { [Symbol.toPrimitive] (): string { return 'primitive!' } }
const ownToString = { a: 1, toString (): string { return 'own!' } }
const noToString = Object.create(null) as object
const circular: Record<string, unknown> = { name: 'loop' }
circular.self = circular

const ARGUMENTS: unknown[] = [
  ...PRIMITIVES.map(({ make }) => make()),
  '42', '4.5e3', ' 12 ', '0x1f', 'abc',
  {}, { a: 1, b: { c: { d: { e: 1 } } } }, [1, [2, [3, [4]]]], [], new Map([[1, { a: 1 }]]), new Set([1]), new Error('formatted'), new Plain(), new Printable(),
  withToPrimitive, ownToString, noToString, circular, new Date(0), function named () {}, class Klass {}, Buffer.from('ab'), new Uint8Array(3),
  Object.assign(Object.create(Printable.prototype) as object, { x: 1 }), Object(1), Object('s'), new Boolean(true),
  { toJSON () { return 'json!' } }, { get boom () { throw new Error('getter') } }, 12345678.9, -0, 1e100
]

const PLACEHOLDERS = ['%s', '%d', '%i', '%f', '%j', '%o', '%O', '%c', '%%', '%x', '%', 'a%', '%%s', '%s%s', '%d%%']

function answer (run: () => string): string {
  try { return run() } catch (error) { return `threw ${String((error as Error).name)}: ${String((error as Error).message)}` }
}

describe('format prints as Node does', () => {
  it('for every placeholder and every kind of argument', () => {
    const found: string[] = []
    for (const placeholder of PLACEHOLDERS) {
      for (const [index, argument] of ARGUMENTS.entries()) {
        const mine = answer(() => format(`<${placeholder}>`, argument))
        const theirs = answer(() => nodeUtil.format(`<${placeholder}>`, argument))
        if (mine !== theirs) found.push(`${placeholder} argument #${index}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
      }
    }
    expect(found).toEqual([])
  })

  it('for a first argument that is no string, and arguments beyond the placeholders', () => {
    const found: string[] = []
    const lists: unknown[][] = [
      [], [1], [1, 2], [{ a: 1 }, 'x', 3], [undefined, null], [Symbol('s'), 1n], [[1, 2], [3]], [new Error('first')],
      ['%s'], ['%s', 1, 2, 3], ['%s %s', 'one'], ['%s', { toString () { return 'x' } }, { y: 1 }], ['no placeholders', 1, { a: 1 }, 'tail'],
      ['%d', '0b11'], ['%i', 'z'], ['%f', '1.5abc'], ['%d', Symbol('s')], ['%i', Symbol('s')], ['%f', Symbol('s')], ['%i', 12345678901234567890n],
      ['%s', 12345678901234567890n], ['%d', -0], ['%s', -0], ['%i', -0.5], ['%j', 10n], ['%j', undefined], ['%j', Symbol('s')],
      ['%o', { f () {} }], ['%o', [1, 2]], ['%o', 'text'], ['%O', { a: { b: { c: { d: 1 } } } }], ['%c styled %c text', 'color: red', 'color: blue'],
      ['100%'], ['%%'], ['%%%s', 'a'], ['%s%', 'a'], ['%', 1], ['%z', 1], ['%s', 'a', '%s'], ['%s %s %s', 'a', 'b'],
      ['%s', () => 'arrow'], ['%s', class A { toString () { return 'A!' } }], ['%s', new (class B { toString () { return 'B!' } })()],
      ['%s', Object.create({ toString () { return 'inherited' } })], ['%s', new Proxy({}, {})], ['%s', globalThis.URL ? new URL('http://a.test/') : 'x']
    ]
    for (const [index, args] of lists.entries()) {
      const mine = answer(() => format(...args as [unknown]))
      const theirs = answer(() => nodeUtil.format(...args as [unknown]))
      if (mine !== theirs) found.push(`list #${index} ${JSON.stringify(args.map(String))}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
    }
    expect(found).toEqual([])
  })

  it('for every kind of value as a trailing argument', () => {
    const found: string[] = []
    for (const { name, make } of ALL) {
      const value = make()
      const mine = answer(() => format('value:', value, 'end'))
      const theirs = answer(() => nodeUtil.format('value:', value, 'end'))
      if (mine !== theirs) found.push(`${name}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
    }
    expect(found).toEqual([])
  })
})

describe('formatWithOptions prints as Node does', () => {
  const OPTIONS: nodeUtil.InspectOptions[] = [{}, { colors: true }, { depth: 0 }, { numericSeparator: true }, { compact: false }, { breakLength: 20 }, { showHidden: true }, { sorted: true }, { maxArrayLength: 1 }, { maxStringLength: 3 }]

  it('for the options inspect takes', () => {
    const found: string[] = []
    for (const options of OPTIONS) {
      for (const args of [['%s %d %i %f', 1234567.5, 7654321, '9876543.5x', 22], ['%O and %o', { a: [1, 2, { b: 3 }] }, [1, 2]], ['%s', { a: 1 }], ['%s', 12345678901234567890n], ['plain', { a: { b: { c: { d: 1 } } } }, [1, 2, 3], 'text', 1234567], [{ a: 1 }, 123456789]]) {
        const mine = answer(() => formatWithOptions(options, ...args as [string]))
        const theirs = answer(() => nodeUtil.formatWithOptions(options, ...args as [string]))
        if (mine !== theirs) found.push(`${JSON.stringify(options)} ${JSON.stringify(args.map(String))}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
      }
    }
    expect(found).toEqual([])
  })

  it('refuses options that are no object as Node does', () => {
    const found: string[] = []
    for (const options of [undefined, null, 1, 'text', () => {}, true, Symbol('s')]) {
      const mine = answer(() => formatWithOptions(options as never, 'x'))
      const theirs = answer(() => nodeUtil.formatWithOptions(options as never, 'x'))
      if (mine !== theirs) found.push(`${String(options)}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
    }
    expect(found).toEqual([])
    expect(answer(() => formatWithOptions([] as never, 'x'))).toBe(answer(() => nodeUtil.formatWithOptions([] as never, 'x')))
  })

  it('returns for a Proxy whose prototype chain never ends, as Node does', () => {
    // The trap throws after 50,000 calls, so a walk with no bound fails here instead of hanging the run.
    let calls = 0
    const proxy: object = new Proxy({}, {
      getPrototypeOf () {
        if (++calls > 50_000) throw new RangeError('the prototype walk has no bound')
        return proxy
      }
    })
    expect(answer(() => format('%s', proxy))).toBe('{}')
    expect(answer(() => nodeUtil.format('%s', proxy))).toBe('{}')
    expect(calls).toBeLessThan(10_000)
  })

  it('has the length and name Node gives', () => {
    expect([format.name, format.length, formatWithOptions.name, formatWithOptions.length]).toEqual([nodeUtil.format.name, nodeUtil.format.length, nodeUtil.formatWithOptions.name, nodeUtil.formatWithOptions.length])
  })
})
