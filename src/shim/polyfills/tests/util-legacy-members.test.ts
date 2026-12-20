// `util.isArray`, `util._extend`, `util.inherits` and `util.promisify` against Node 24.11.1's own: the two runtime
// deprecations (DEP0044 and DEP0060) warn once, with Node's message, and the argument errors of `inherits` and `promisify`
// are Node's ERR_INVALID_ARG_TYPE, with its wording for an argument and for a property.

import * as nodeUtil from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import util, { _extend, inherits, isArray, promisify } from '../util.js'

/** Node's `util._extend`, which @types/node leaves out. */
const nodeExtend = (nodeUtil as unknown as { _extend: typeof _extend })._extend

const emitted = vi.spyOn(process, 'emitWarning')

/** The first three arguments of each `emitWarning` call since the last reset. */
const warnings = (): unknown[][] => emitted.mock.calls.map((call) => call.slice(0, 3))

beforeEach(() => {
  emitted.mockImplementation(() => {})
  emitted.mockClear()
})

afterEach(() => {
  process.noDeprecation = false
})

/** What a call throws, in a form two throws can be compared in, or `'returned'`. */
function thrown (call: () => unknown): unknown {
  try {
    call()
    return 'returned'
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { name, code, message }
  }
}

describe('isArray and _extend', () => {
  it('warn DEP0044 and DEP0060 once each, with Node\'s message', () => {
    emitted.mockClear()
    expect(nodeUtil.isArray([])).toBe(true)
    nodeUtil.isArray([])
    expect(nodeExtend({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 })
    nodeExtend({}, {})
    const node = warnings()
    expect(node).toEqual([
      ['The `util.isArray` API is deprecated. Please use `Array.isArray()` instead.', 'DeprecationWarning', 'DEP0044'],
      ['The `util._extend` API is deprecated. Please use Object.assign() instead.', 'DeprecationWarning', 'DEP0060']
    ])

    emitted.mockClear()
    expect(isArray([])).toBe(true)
    isArray([])
    expect(_extend({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 })
    _extend({}, {})
    expect(warnings()).toEqual(node)
  })

  it('are the same functions on the module and the default export, named and sized as Node\'s', () => {
    expect(util.isArray).toBe(isArray)
    expect(util._extend).toBe(_extend)
    expect([isArray.name, isArray.length, _extend.name, _extend.length]).toEqual([nodeUtil.isArray.name, nodeUtil.isArray.length, nodeExtend.name, nodeExtend.length])
    expect(isArray.name).toBe('deprecated')
  })

  it('stay silent under noDeprecation, as Node\'s do', () => {
    process.noDeprecation = true
    emitted.mockClear()
    isArray([])
    _extend({}, {})
    expect(warnings()).toEqual([])
  })

  it('answer as the functions they wrap', () => {
    for (const value of [[], [1], 'x', {}, null, undefined, new Uint8Array(1), { length: 0 }]) expect(isArray(value)).toBe(nodeUtil.isArray(value))
    expect(_extend({ a: 1 }, null as never)).toEqual(nodeExtend({ a: 1 }, null as never))
    expect(_extend({ a: 1 }, { a: 2, b: 3 })).toEqual(nodeExtend({ a: 1 }, { a: 2, b: 3 }))
  })
})

describe('inherits refuses its arguments as Node does', () => {
  const NO_PROTOTYPE = Object.assign(() => {}, { prototype: undefined })
  const cases: Array<[string, unknown, unknown]> = [
    ['an undefined ctor', undefined, function () {}],
    ['a null ctor', null, function () {}],
    ['an undefined superCtor', function () {}, undefined],
    ['a null superCtor', function () {}, null],
    ['a superCtor with no prototype', function () {}, NO_PROTOTYPE],
    ['an arrow function for a superCtor', function () {}, () => {}],
    ['an object for a superCtor', function () {}, {}],
    ['a number for a superCtor', function () {}, 1],
    ['a string for a superCtor', function () {}, 'text'],
    ['a number for a ctor', 1, function () {}],
    ['an object for a ctor', {}, function () {}],
    ['two classes', class A {}, class B {}]
  ]
  for (const [name, ctor, superCtor] of cases) {
    it(`for ${name}`, () => {
      expect(thrown(() => inherits(ctor as Function, superCtor as Function))).toEqual(thrown(() => nodeUtil.inherits(ctor as Function, superCtor as Function)))
    })
  }

  it('says what the rows of the table say: the code and the received value', () => {
    expect(thrown(() => inherits(undefined as never, function () {}))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "ctor" argument must be of type function. Received undefined' })
    expect(thrown(() => inherits(function () {}, null as never))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "superCtor" argument must be of type function. Received null' })
    expect(thrown(() => inherits(function () {}, NO_PROTOTYPE))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "superCtor.prototype" property must be of type object. Received undefined' })
  })
})

describe('promisify settles as Node does', () => {
  /** What the promise of `callbackWith(...)` does, as `resolved` with its value or `rejected` with its reason. */
  async function settled (make: (original: (...args: never[]) => void) => (...args: unknown[]) => Promise<unknown>, ...results: unknown[]): Promise<unknown> {
    const original = (...args: unknown[]): void => { (args[args.length - 1] as (...values: unknown[]) => void)(...results) }
    try { return { resolved: await make(original as never)() } } catch (error) { return { rejected: error } }
  }

  it('rejects for a truthy error and resolves for any other value in the error place, `0` and the empty string included', async () => {
    const cases: unknown[][] = [[null], [undefined], [0], [''], [false], [Number.NaN], [0n], ['why'], [1], [true], [new Error('x')], [null, 'a', 'b'], [undefined, 1], [0, 'ignored']]
    for (const results of cases) {
      expect(await settled(promisify as never, ...results), JSON.stringify(results.map(String))).toEqual(await settled(nodeUtil.promisify as never, ...results))
    }
  })
})

describe('promisify refuses its argument as Node does', () => {
  const custom = Symbol.for('nodejs.util.promisify.custom')
  const withCustom = (value: unknown): (() => void) => Object.assign(() => {}, { [custom]: value })

  it('for an original that is no function', () => {
    for (const original of [undefined, null, 1, 0, -0, 'x', '', true, {}, [], new Date(0), Symbol('s'), 1n, class {}.prototype]) {
      expect(thrown(() => promisify(original as never)), String(typeof original)).toEqual(thrown(() => nodeUtil.promisify(original as never)))
    }
    expect(thrown(() => promisify(1 as never))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "original" argument must be of type function. Received type number (1)' })
  })

  it('for a custom form that is no function, as a property', () => {
    for (const value of ['str', 1, {}, [], Symbol('s'), true, 1n, new Date(0)]) {
      expect(thrown(() => promisify(withCustom(value))), String(typeof value)).toEqual(thrown(() => nodeUtil.promisify(withCustom(value))))
    }
    expect(thrown(() => promisify(withCustom('str')))).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "util.promisify.custom" property must be of type function. Received type string (\'str\')' })
  })

  it('marks what it returns, and the custom form it hands back, with the symbol as Node does', () => {
    const shape = (target: object): unknown => Reflect.ownKeys(target).map((key) => {
      const { enumerable, writable, configurable, get, set } = Object.getOwnPropertyDescriptor(target, key) as PropertyDescriptor
      return [String(key), enumerable, writable, configurable, get === undefined, set === undefined]
    })
    function plain (this: unknown, _first: number, _callback: () => void): void {}
    Object.assign(plain, { extra: 1 })
    expect(shape(promisify(plain))).toEqual(shape(nodeUtil.promisify(plain)))
    const promisified = promisify(plain)
    expect(Object.getOwnPropertyDescriptor(promisified, custom)?.value).toBe(promisified)
    const made = (): (() => void) => Object.assign(() => {}, { [custom]: function cust () {} })
    const shimOriginal = made()
    const nodeOriginal = made()
    const shimCustom = promisify(shimOriginal)
    const nodeCustom = nodeUtil.promisify(nodeOriginal)
    expect(shimCustom).toBe((shimOriginal as unknown as Record<symbol, unknown>)[custom])
    expect(shape(shimCustom)).toEqual(shape(nodeCustom))
    expect(Object.getOwnPropertyDescriptor(shimCustom, custom)).toEqual({ value: shimCustom, writable: false, enumerable: false, configurable: true })
  })

  it('takes a custom form that is falsy for none, as Node does', () => {
    for (const value of [null, 0, '', false, undefined, Number.NaN]) {
      const shim = thrown(() => { promisify(withCustom(value)) })
      const node = thrown(() => { nodeUtil.promisify(withCustom(value)) })
      expect(shim, String(value)).toEqual(node)
      expect(shim).toBe('returned')
    }
  })
})
