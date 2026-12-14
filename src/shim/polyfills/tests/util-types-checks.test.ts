// The 31 `util/types` checks the table files as full, each read against Node's own over every kind of value a program
// hands one: a primitive, a plain object, a boxed primitive, each typed array, a buffer, a collection and its
// iterators, a generator, a promise, a regular expression, a date and `arguments`, then over an object that only carries
// the tag, the prototype or the Proxy of a kind (Node reads the internal slot: it answers false for all of them, and for
// a Proxy of every kind, however the Proxy is made). The three it files as different (`isGeneratorObject`,
// `isMapIterator`, `isSetIterator`) are held below to the note that says what passes them. The other checks the table
// files as partial, different or unsupported are held in src/shim/tests/support-claims.test.ts and the table test.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { types as nodeTypes } from 'node:util'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { SupportTable } from '../../support-table.js'
import types from '../util-types.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
const typesRows = table.modules.find((module) => module.name === 'util/types')?.rows ?? []
const fullChecks = typesRows.filter((row) => row.level === 'full').flatMap((row) => row.members)
/** The three whose intrinsics have no method that leaves the value alone: filed as different. */
const BY_ADVANCING = ['isGeneratorObject', 'isMapIterator', 'isSetIterator']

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

const TAGGED = ['Map', 'Set', 'Date', 'RegExp', 'ArrayBuffer', 'SharedArrayBuffer', 'Promise', 'DataView', 'Int8Array', 'Uint8Array', 'Float64Array',
  'BigInt64Array', 'WeakMap', 'WeakSet', 'Map Iterator', 'Set Iterator', 'Generator', 'Arguments', 'Number', 'String', 'Boolean', 'Symbol', 'BigInt']
const PROTOTYPES = [Map, Set, Date, RegExp, ArrayBuffer, SharedArrayBuffer, Promise, DataView, Int8Array, Uint8Array, Float64Array, BigInt64Array,
  WeakMap, WeakSet, Number, String, Boolean, Symbol, BigInt, Error].map((kind) => kind.prototype as object)

/**
 * Objects that carry the tag, the prototype or the Proxy of a kind without being one: Node's checks read the internal
 * slot, so each answers false for every one of them.
 */
const IMPOSTORS: Record<string, unknown> = {
  ...Object.fromEntries(TAGGED.map((tag) => [`tag ${tag}`, { [Symbol.toStringTag]: tag }])),
  ...Object.fromEntries(PROTOTYPES.map((prototype) => [`prototype ${(prototype.constructor as { name: string }).name}`, Object.create(prototype) as unknown])),
  ...Object.fromEntries(Object.entries(VALUES).filter(([, value]) => typeof value === 'object' && value !== null || typeof value === 'function').map(([kind, value]) => [`proxy ${kind}`, new Proxy(value as object, {})])),
  'thenable with catch': { then () {}, catch () {} }
}

describe('util/types, the checks the table files as full', () => {
  it('name the 31 the table lists, all functions', () => {
    expect(fullChecks).toHaveLength(31)
    expect(fullChecks.filter((name) => typeof (types as Record<string, unknown>)[name] !== 'function')).toEqual([])
  })

  it.each(fullChecks)('%s answers as Node does for every kind of value', (name) => {
    const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
    const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
    const differ = Object.entries(VALUES).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => kind)
    expect(differ).toEqual([])
  })

  it.each(BY_ADVANCING)('%s, filed as different, still answers as Node does for every value of a real kind', (name) => {
    const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
    const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
    expect(Object.entries(VALUES).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => kind)).toEqual([])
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

  it('files the three no call can tell without advancing the value as different, and the note says what passes them', () => {
    const rows = typesRows.filter((row) => BY_ADVANCING.some((name) => row.members.includes(name)))
    expect(rows.map((row) => [row.level, [...row.members].sort()])).toEqual([['different', [...BY_ADVANCING].sort()]])
    expect(rows[0]?.note).toMatch(/anything that carries the (string )?tag/)
    expect(rows[0]?.note).toContain('Proxy')
    expect(fullChecks).not.toEqual(expect.arrayContaining(BY_ADVANCING))
    expect(fullChecks).toHaveLength(31)
  })

  it('answers as Node does for an impostor of each of the 31 a slot can tell: a tag, a prototype or a Proxy of the kind is not one', () => {
    const differ = fullChecks.flatMap((name) => {
      const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
      const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
      return Object.entries(IMPOSTORS).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => `${name}(${kind})`)
    })
    expect(differ).toEqual([])
  })

  // FINDING: `isGeneratorObject`, `isMapIterator` and `isSetIterator` answer true for an object that carries the tag
  // of their kind and for a Proxy of one, where Node reads the slot and answers false. The intrinsics of these three
  // have no method but `next` and `return`, which advance the value, so a call that leaves it alone cannot tell it
  // from an impostor. Remove the `.fails` when the table's rows or the checks change.
  it.fails('answers as Node does for an impostor of the three no call can tell without advancing the value', () => {
    const differ = BY_ADVANCING.flatMap((name) => {
      const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
      const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
      return Object.entries(IMPOSTORS).filter(([, value]) => shim?.(value) !== real?.(value)).map(([kind]) => `${name}(${kind})`)
    })
    expect(differ).toEqual([])
  })

  it('differs from Node for exactly those three, so a new difference is a new finding', () => {
    const differing = [...fullChecks, ...BY_ADVANCING].filter((name) => {
      const shim = (types as unknown as Record<string, (value: unknown) => boolean>)[name]
      const real = (nodeTypes as unknown as Record<string, (value: unknown) => boolean>)[name]
      return Object.values(IMPOSTORS).some((value) => shim?.(value) !== real?.(value))
    })
    expect(differing.sort()).toEqual(BY_ADVANCING)
  })

  it('answers false for the prototype object of each of the seven kinds, as Node does', () => {
    const shim = types as unknown as Record<string, (value: unknown) => boolean>
    expect([shim.isMap?.(Map.prototype), shim.isSet?.(Set.prototype), shim.isDate?.(Date.prototype), shim.isRegExp?.(RegExp.prototype),
      shim.isArrayBuffer?.(ArrayBuffer.prototype), shim.isAnyArrayBuffer?.(SharedArrayBuffer.prototype), shim.isPromise?.(Promise.prototype)]).toEqual(Array(7).fill(false))
  })
})

describe('util/types, the checks that read an internal slot', () => {
  const shim = types as unknown as Record<string, (value: unknown) => boolean>
  const real = nodeTypes as unknown as Record<string, (value: unknown) => boolean>
  class Dated extends Date {}
  class Mapped extends Map<unknown, unknown> {}
  class Setted extends Set<unknown> {}
  class Matched extends RegExp {}
  class Buffered extends ArrayBuffer {}
  class Promised<T> extends Promise<T> {}
  const resizable = new (ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer)(1, { maxByteLength: 4 })
  const detached = new ArrayBuffer(4)
  structuredClone(detached, { transfer: [detached] })
  const otherRealm = runInNewContext('({ map: new Map(), set: new Set(), date: new Date(0), regexp: /x/, buffer: new ArrayBuffer(2), shared: new SharedArrayBuffer(2), promise: Promise.resolve() })') as Record<string, unknown>
  class Retagged extends Map<unknown, unknown> { override get [Symbol.toStringTag] (): string { return 'Something else' } }
  const overridden = new Retagged()

  /** A value of the kind, or of the kind a check must not name, with what Node answers for it. */
  const GENUINE: Array<[string, string, unknown, boolean]> = [
    ['isMap', 'a subclass', new Mapped(), true], ['isSet', 'a subclass', new Setted(), true], ['isDate', 'a subclass', new Dated(0), true],
    ['isRegExp', 'a subclass', new Matched('x'), true], ['isArrayBuffer', 'a subclass', new Buffered(1), true], ['isPromise', 'a subclass', Promised.resolve(1), true],
    ['isArrayBuffer', 'a detached buffer', detached, true], ['isAnyArrayBuffer', 'a detached buffer', detached, true],
    ['isArrayBuffer', 'a SharedArrayBuffer', new SharedArrayBuffer(1), false], ['isAnyArrayBuffer', 'a SharedArrayBuffer', new SharedArrayBuffer(1), true],
    ['isMap', 'a Map whose tag is overridden', overridden, true], ['isArrayBuffer', 'a resizable buffer', resizable, true],
    ['isMap', 'a Map of another realm', otherRealm.map, true], ['isSet', 'a Set of another realm', otherRealm.set, true], ['isDate', 'a Date of another realm', otherRealm.date, true],
    ['isRegExp', 'a RegExp of another realm', otherRealm.regexp, true], ['isArrayBuffer', 'an ArrayBuffer of another realm', otherRealm.buffer, true],
    ['isAnyArrayBuffer', 'a SharedArrayBuffer of another realm', otherRealm.shared, true], ['isPromise', 'a Promise of another realm', otherRealm.promise, true],
    ['isRegExp', 'a global RegExp', /x/g, true], ['isRegExp', 'a sticky RegExp', /x/y, true], ['isPromise', 'a pending promise', new Promise(() => {}), true]
  ]

  it.each(GENUINE)('%s for %s is what Node answers', (name, _what, value, expected) => {
    expect(real[name]?.(value)).toBe(expected)
    expect(shim[name]?.(value)).toBe(expected)
  })

  it('does not run an app\'s code or change a value it is given: no getter, no lastIndex, no handler', () => {
    const trap = { get () { throw new Error('a trap ran') }, has () { throw new Error('a trap ran') }, getPrototypeOf () { throw new Error('a trap ran') } }
    const getters = { get then () { throw new Error('a getter ran') }, get constructor (): never { throw new Error('a getter ran') } }
    const sticky = /a/y
    sticky.lastIndex = 3
    const calls = ['isMap', 'isSet', 'isDate', 'isRegExp', 'isArrayBuffer', 'isAnyArrayBuffer', 'isPromise'].flatMap((name) => [shim[name]?.(new Proxy({}, trap)), shim[name]?.(getters)])
    expect(calls).toEqual(Array(14).fill(false))
    expect(shim.isRegExp?.(sticky)).toBe(true)
    expect(sticky.lastIndex).toBe(3)
  })

  /** The reasons of the unhandled rejections the process reported while `run` ran and a few turns after. */
  async function unhandledDuring (run: () => Promise<void> | void): Promise<unknown[]> {
    const seen: unknown[] = []
    const listener = (reason: unknown): void => { seen.push(reason) }
    process.on('unhandledRejection', listener)
    try {
      await run()
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      process.off('unhandledRejection', listener)
    }
    return seen
  }

  it('isPromise of a rejected promise the app handles reports no rejection of its own', async () => {
    const seen = await unhandledDuring(async () => {
      const rejected = Promise.reject(new Error('boom'))
      expect(shim.isPromise?.(rejected)).toBe(true)
      await expect(rejected).rejects.toThrow('boom')
    })
    expect(seen).toEqual([])
  })

  // The one effect of the check: `then` is the only call that tells a promise, and it counts as a handler.
  it('isPromise of a rejected promise nobody handles leaves it unreported, where Node\'s leaves it reported', async () => {
    const seen = await unhandledDuring(() => { expect(shim.isPromise?.(Promise.reject(new Error('unseen')))).toBe(true) })
    expect(seen).toEqual([])
  })

  it('is not taken in by an app that replaces a prototype method after the module loaded', () => {
    const { has } = Map.prototype
    Map.prototype.has = function () { return true } as never
    try {
      expect(shim.isMap?.({ [Symbol.toStringTag]: 'Map' })).toBe(false)
      expect(shim.isMap?.(new Map())).toBe(true)
    } finally {
      Map.prototype.has = has
    }
  })
})
