// The 34 `util/types` checks the table files as full, each read against Node's own over every kind of value a program
// hands one: a primitive, a plain object, a boxed primitive, each typed array, a buffer, a collection and its
// iterators, a generator, a promise, a regular expression, a date and `arguments`. The checks the table files as
// partial, different or unsupported are held in src/shim/tests/support-claims.test.ts and the table test.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { types as nodeTypes } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { SupportTable } from '../../support-table.js'
import types from '../util-types.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
const fullChecks = table.modules.find((module) => module.name === 'util/types')?.rows.filter((row) => row.level === 'full').flatMap((row) => row.members) ?? []

function args (): IArguments {
  return (function (..._rest: unknown[]) { return arguments })(1, 2)
}

/** One value of each kind, by a name a failure can print. */
const VALUES: Record<string, unknown> = {
  undefined: undefined,
  null: null,
  number: 1,
  string: 'x',
  symbol: Symbol('s'),
  bigint: 1n,
  object: {},
  array: [],
  function: () => {},
  arguments: args(),
  date: new Date(0),
  regexp: /x/,
  promise: Promise.resolve(),
  error: new Error('e'),
  arrayBuffer: new ArrayBuffer(8),
  sharedArrayBuffer: new SharedArrayBuffer(8),
  dataView: new DataView(new ArrayBuffer(8)),
  int8: new Int8Array(2),
  uint8: new Uint8Array(2),
  uint8Clamped: new Uint8ClampedArray(2),
  int16: new Int16Array(2),
  uint16: new Uint16Array(2),
  int32: new Int32Array(2),
  uint32: new Uint32Array(2),
  float32: new Float32Array(2),
  float64: new Float64Array(2),
  bigInt64: new BigInt64Array(2),
  bigUint64: new BigUint64Array(2),
  buffer: Buffer.from('ab'),
  map: new Map(),
  set: new Set(),
  weakMap: new WeakMap(),
  weakSet: new WeakSet(),
  mapIterator: new Map([[1, 2]]).entries(),
  setIterator: new Set([1]).values(),
  generatorObject: (function * () { yield 1 })(),
  numberObject: Object(1),
  stringObject: Object('s'),
  booleanObject: Object(true),
  symbolObject: Object(Symbol('b')),
  bigintObject: Object(1n)
}

/** Objects that carry the tag, the prototype or the Proxy of a kind without being one: Node's checks read the internal slot. */
const IMPOSTORS: Record<string, unknown> = {
  tagMap: { [Symbol.toStringTag]: 'Map' },
  tagSet: { [Symbol.toStringTag]: 'Set' },
  tagDate: { [Symbol.toStringTag]: 'Date' },
  tagRegExp: { [Symbol.toStringTag]: 'RegExp' },
  tagArrayBuffer: { [Symbol.toStringTag]: 'ArrayBuffer' },
  protoMap: Object.create(Map.prototype),
  protoSet: Object.create(Set.prototype),
  protoPromise: Object.create(Promise.prototype),
  proxyMap: new Proxy(new Map(), {}),
  proxyPromise: new Proxy(Promise.resolve(), {})
}

describe('util/types, the checks the table files as full', () => {
  it('name the 34 the table lists, all functions', () => {
    expect(fullChecks).toHaveLength(34)
    expect(fullChecks.filter((name) => typeof (types as Record<string, unknown>)[name] !== 'function')).toEqual([])
  })

  it.each(fullChecks)('%s answers as Node does for every kind of value', (name) => {
    const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
    const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
    const differ = Object.entries(VALUES).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => kind)
    expect(differ).toEqual([])
  })

  it('answers true for a value of the kind each check names, which is what a probe set with no true proves nothing about', () => {
    const named = fullChecks.filter((name) => Object.values(VALUES).some((value) => (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]?.(value) === true))
    expect(named).toEqual(fullChecks)
  })
})

describe('util/types, a value that only looks like the kind', () => {
  it('is false for a Uint8Array look-alike and for the kinds a tag cannot fake, as in Node', () => {
    const shim = types as unknown as Record<string, (value: unknown) => boolean>
    const forged = { [Symbol.toStringTag]: 'Uint8Array' }
    expect([shim.isUint8Array?.(forged), shim.isTypedArray?.(forged), shim.isPromise?.(forged)]).toEqual([false, false, false])
    expect(shim.isMap?.(new Map())).toBe(true)
  })

  // FINDING: the table files these 7 checks as full, and each answers true for an object that only carries the tag,
  // the prototype or the Proxy of its kind (Node reads the internal slot and answers false): isMap, isSet, isDate,
  // isRegExp, isArrayBuffer, isAnyArrayBuffer and isPromise. The table lists the same difference for isNativeError and
  // isProxy and as partial and different. Remove the `.fails` when the table's rows or the checks change.
  it.fails('answers as Node does for an impostor of each of the 34', () => {
    const differ = fullChecks.flatMap((name) => {
      const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
      const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
      return Object.entries(IMPOSTORS).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => `${name}(${kind})`)
    })
    expect(differ).toEqual([])
  })

  it('differs in exactly the seven checks, so a new difference is a new finding', () => {
    const differing = fullChecks.filter((name) => {
      const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
      const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
      return Object.values(IMPOSTORS).some((value) => shim?.(value) !== real?.(value))
    })
    expect(differing.sort()).toEqual(['isAnyArrayBuffer', 'isArrayBuffer', 'isDate', 'isMap', 'isPromise', 'isRegExp', 'isSet'])
  })
})
