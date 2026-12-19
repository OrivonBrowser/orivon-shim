// A script that patches `Array.prototype`, `String.prototype`, `RegExp.prototype`, `Function.prototype` or `Object` after the
// shim loaded changes nothing in what `inspect` and `format` print, since the engine holds the functions it uses from load
// time, as Node's primordials do. Every patched function throws, so a call that reaches one fails the case.

import { describe, expect, it } from 'vitest'
import { format, formatWithOptions } from '../util-format.js'
import { inspect } from '../util-inspect.js'

class Point { constructor (readonly x: number, readonly y: number) {} }

const subjects = (): unknown[] => [
  { a: 1, b: 'two', c: [3, 4, { d: 5 }], e: new Map([[1, { f: 2 }]]), g: new Set(['h']), 'needs-quotes': true, [Symbol('s')]: 1n },
  Array.from({ length: 120 }, (_, i) => i * 3),
  Array.from({ length: 30 }, (_, i) => `entry ${i}`),
  'a string with \'quotes\', "double" and `back` ticks\nand a newline',
  new Point(1, 2),
  new Error('boom', { cause: 'why' }),
  Object.assign(() => {}, { tag: 1 }),
  new Date(0),
  /re+gex/giu,
  new Uint8Array([1, 2, 3]),
  Object.create(null, { hidden: { value: 1 }, shown: { value: 2, enumerable: true } }),
  { get g () { return 1 }, set s (_: number) {} },
  [1, , 3],
  new (class Sub extends Map {})(),
  'x'.repeat(200)
]

const optionSets: Array<Record<string, unknown>> = [
  {}, { depth: 0 }, { compact: false }, { sorted: true }, { showHidden: true }, { breakLength: 20 }, { colors: true },
  { getters: true }, { numericSeparator: true }, { maxArrayLength: 3, maxStringLength: 5 }
]

/** The objects and the names whose functions the engine must not look up at the time of a call. */
const patches: Array<[object, string[]]> = [
  [Array.prototype, ['push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'concat', 'join', 'map', 'filter', 'forEach', 'reduce', 'every', 'some', 'indexOf', 'includes', 'sort', 'reverse', 'fill', 'keys', 'entries']],
  [String.prototype, ['slice', 'substring', 'replace', 'replaceAll', 'split', 'repeat', 'padStart', 'padEnd', 'includes', 'startsWith', 'endsWith', 'indexOf', 'charCodeAt', 'codePointAt', 'trim', 'toLowerCase', 'toUpperCase', 'normalize', 'match', 'at', 'localeCompare']],
  [RegExp.prototype, ['exec', 'test', 'toString']],
  [Function.prototype, ['call', 'apply', 'bind', 'toString']],
  [Object, ['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptor', 'getOwnPropertySymbols', 'getPrototypeOf', 'defineProperty', 'assign', 'create', 'freeze']],
  [Object.prototype, ['hasOwnProperty', 'propertyIsEnumerable', 'toString', 'isPrototypeOf']],
  // `Reflect.apply` is left whole: the slot probes of `util.types` (brand-checks.ts) call it by name at the time of the call.
  [Reflect, ['ownKeys', 'getPrototypeOf', 'defineProperty']],
  [Map.prototype, ['get', 'set', 'has', 'forEach', 'entries']],
  [Set.prototype, ['add', 'has', 'forEach', 'values']],
  [Math, ['max', 'min', 'round', 'floor', 'sqrt', 'ceil']],
  [Number, ['isInteger', 'parseFloat']],
  [Number.prototype, ['toString', 'toFixed']],
  [Symbol.prototype, ['toString']],
  [Date.prototype, ['toISOString', 'getTime']],
  [Error, ['captureStackTrace']]
]

const define = Object.defineProperty
const describeProperty = Object.getOwnPropertyDescriptor

/** The functions to break, each with its descriptor, listed before anything is broken. */
function brokenSet (): Array<{ target: object, name: string, descriptor: PropertyDescriptor }> {
  const found: Array<{ target: object, name: string, descriptor: PropertyDescriptor }> = []
  for (const [target, names] of patches) {
    for (const name of names) {
      const descriptor = describeProperty(target, name)
      if (descriptor !== undefined && typeof descriptor.value === 'function') found[found.length] = { target, name, descriptor }
    }
  }
  return found
}

/**
 * Run `body` with every listed function replaced by one that throws, and put them back whatever happens. The harness and
 * `body` use index loops only, since the array methods they would otherwise reach are the ones broken.
 */
function whileBroken<T> (body: () => T): T {
  const set = brokenSet()
  try {
    for (let i = 0; i < set.length; i++) {
      const { target, name, descriptor } = set[i]!
      define(target, name, { ...descriptor, value () { throw new Error(`the engine called ${name} at run time`) } })
    }
    return body()
  } finally {
    for (let i = 0; i < set.length; i++) define(set[i]!.target, set[i]!.name, set[i]!.descriptor)
  }
}

/** `run` of each of `items`, an error printed in place of its answer, by an index loop. */
function eachOf<I, O> (items: readonly I[], run: (item: I) => O): Array<O | string> {
  const out: Array<O | string> = []
  for (let i = 0; i < items.length; i++) {
    try { out[i] = run(items[i]!) } catch (error) { out[i] = `threw ${(error as Error).message}` }
  }
  return out
}

describe('a script that patches the built-ins after load', () => {
  it('changes nothing in what inspect prints', () => {
    for (const options of optionSets) {
      const values = subjects()
      const before = values.map((value) => inspect(value, options as never))
      const outcome = whileBroken(() => eachOf(values, (value) => inspect(value, options as never)))
      expect(outcome).toEqual(before)
    }
  })

  it('changes nothing in what format and formatWithOptions print', () => {
    const calls: Array<[string, ...unknown[]]> = [
      ['%s %d %i %f %j %o %O %%', 'text', 42.5, '17.9', '1.5', { a: 1 }, [1, { b: 2 }], new Map([[1, 2]])],
      ['%s', { toString () { return 'custom' } }],
      ['%s %s', 12345678901234567890n, Symbol('x')],
      ['plain', { a: 1 }, [2], 'tail'],
      ['%d', '0x10'], ['%c styled', 'color: red'], ['%s', null, undefined, -0]
    ]
    const both = (args: [string, ...unknown[]]): string[] => [format(...args), formatWithOptions({ colors: true, compact: false }, ...args)]
    const before = calls.map(both)
    const outcome = whileBroken(() => eachOf(calls, both))
    expect(outcome).toEqual(before)
  })

  it('does not iterate with the array iterator an app may replace', () => {
    const values = subjects()
    const before = values.map((value) => inspect(value))
    const iterator = Object.getPrototypeOf([][Symbol.iterator]()) as { next: () => unknown }
    const original = iterator.next
    let outcome: string[]
    try {
      iterator.next = () => { throw new Error('the engine stepped an array iterator') }
      outcome = eachOf(values, (value) => inspect(value)) as string[]
    } finally {
      iterator.next = original
    }
    expect(outcome).toEqual(before)
  })
})
