// The structure of `assert`, held to the local Node's: which members the module and `assert.strict` carry and in what
// order, which of them are the same function (`assert.equal` is `Assert.prototype.equal`, `assert.strict.equal` is
// `strictEqual`, `assert.ok` is `assert`), the shape of each method, and what `new Assert(options)` makes and refuses.

import nodeAssert from 'node:assert'
import { inspect as nodeInspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import shimAssert, * as shimNamespace from '../assert.js'

type Api = typeof nodeAssert
const node = nodeAssert as unknown as Api
const shim = shimAssert as unknown as Api

/** The methods this file holds to Node's shape; the ones that check a thrown value are tested where they are written. */
const comparisonMethods = ['fail', 'ok', 'equal', 'notEqual', 'deepEqual', 'notDeepEqual', 'deepStrictEqual', 'notDeepStrictEqual', 'strictEqual', 'notStrictEqual', 'ifError', 'match', 'doesNotMatch']
const allMethods = [...comparisonMethods, 'partialDeepStrictEqual', 'throws', 'rejects', 'doesNotThrow', 'doesNotReject']

function members (api: Api): Record<string, unknown> { return api as unknown as Record<string, unknown> }
function prototypeOf (api: Api): Record<string, unknown> { return api.Assert.prototype as unknown as Record<string, unknown> }

function shape (fn: unknown): unknown {
  const f = fn as Function
  return { type: typeof fn, name: f.name, length: f.length, tag: Object.prototype.toString.call(fn), ownKeys: Reflect.ownKeys(f).map(String) }
}

describe('the members of the module', () => {
  it('are the names Node has, in the order Node sets them', () => {
    expect(Object.keys(shim)).toEqual(Object.keys(node))
    expect(Reflect.ownKeys(shim).map(String)).toEqual(Reflect.ownKeys(node).map(String))
    expect(Object.keys(shim.strict)).toEqual(Object.keys(node.strict))
    expect(Reflect.ownKeys(shim.strict).map(String)).toEqual(Reflect.ownKeys(node.strict).map(String))
  })

  it('are enumerable, writable and configurable properties, as Node\'s are', () => {
    for (const name of Object.keys(node)) {
      expect(Object.getOwnPropertyDescriptor(shim, name), name).toEqual({ ...Object.getOwnPropertyDescriptor(node, name), value: expect.anything() })
      expect(Object.getOwnPropertyDescriptor(shim.strict, name), `strict.${name}`).toEqual({ ...Object.getOwnPropertyDescriptor(node.strict, name), value: expect.anything() })
    }
  })

  it('are the same function wherever Node makes them one', () => {
    function relations (api: Api): Record<string, boolean> {
      const result: Record<string, boolean> = {}
      const proto = prototypeOf(api)
      const strict = api.strict as unknown as Record<string, unknown>
      for (const name of allMethods) {
        result[`assert.${name} is Assert.prototype.${name}`] = members(api)[name] === proto[name]
        result[`strict.${name} is Assert.prototype.${name}`] = strict[name] === proto[name]
        result[`strict.${name} is assert.${name}`] = strict[name] === members(api)[name]
      }
      result['assert.ok is assert'] = api.ok === api
      result['strict.ok is assert'] = strict.ok === api
      result['assert.strict.strict is assert.strict'] = api.strict.strict === api.strict
      result['assert.Assert is strict.Assert'] = api.Assert === strict.Assert
      result['assert.AssertionError is strict.AssertionError'] = api.AssertionError === strict.AssertionError
      result['assert.CallTracker is strict.CallTracker'] = api.CallTracker === strict.CallTracker
      result['strict.equal is strict.strictEqual'] = strict.equal === strict.strictEqual
      result['strict.deepEqual is strict.deepStrictEqual'] = strict.deepEqual === strict.deepStrictEqual
      result['strict.notEqual is strict.notStrictEqual'] = strict.notEqual === strict.notStrictEqual
      result['strict.notDeepEqual is strict.notDeepStrictEqual'] = strict.notDeepEqual === strict.notDeepStrictEqual
      result['Assert.prototype.ok is assert'] = proto.ok === api
      result['Assert.prototype.constructor is Assert'] = proto.constructor === api.Assert
      return result
    }
    expect(relations(shim)).toEqual(relations(node))
  })

  it('read the same function, by name, as the named exports of an import', () => {
    const named = shimNamespace as unknown as Record<string, unknown>
    for (const name of Object.keys(node)) {
      expect(named[name], name).toBe(members(shim)[name])
    }
    expect(named.default).toBe(shimAssert)
    for (const name of Object.keys(node)) expect(Object.keys(named), name).toContain(name)
  })

  it('have the length and name Node gives them, and are plain functions or async ones as Node\'s are', () => {
    for (const name of comparisonMethods) expect(shape(prototypeOf(shim)[name]), name).toEqual(shape(prototypeOf(node)[name]))
    expect(shape(shim)).toEqual(shape(node))
    expect(shape(shim.strict)).toEqual(shape(node.strict))
    expect(shape(shim.Assert)).toEqual(shape(node.Assert))
    expect(shape(shim.AssertionError)).toEqual(shape(node.AssertionError))
  })

  it('leave the prototype of Assert as Node\'s is: writable, not enumerable, not configurable, its methods enumerable', () => {
    expect(Object.getOwnPropertyDescriptor(shim.Assert, 'prototype')).toEqual({ ...Object.getOwnPropertyDescriptor(node.Assert, 'prototype'), value: expect.anything() })
    expect(Object.keys(shim.Assert.prototype)).toEqual(Object.keys(node.Assert.prototype))
    expect(Reflect.ownKeys(shim.Assert.prototype).map(String)).toEqual(Reflect.ownKeys(node.Assert.prototype).map(String))
    for (const name of Object.keys(node.Assert.prototype)) {
      expect(Object.getOwnPropertyDescriptor(shim.Assert.prototype, name), name).toEqual({ ...Object.getOwnPropertyDescriptor(node.Assert.prototype, name), value: expect.anything() })
    }
  })
})

/** What `new Assert(options)` made, or what it threw. */
function instanceOf (api: Api, options: unknown[]): unknown {
  try {
    const instance = new (api.Assert as unknown as new (...args: unknown[]) => Record<PropertyKey, unknown>)(...options)
    const key = Reflect.ownKeys(instance).find((k) => typeof k === 'symbol') as symbol
    const own = Reflect.ownKeys(instance).map(String)
    const stored = instance[key]
    return {
      own,
      descriptor: { ...Object.getOwnPropertyDescriptor(instance, key), value: undefined },
      stored: { prototype: Object.getPrototypeOf(stored), entries: { ...(stored as object) } },
      sameError: instance.AssertionError === api.AssertionError,
      strictForms: [instance.equal === instance.strictEqual, instance.deepEqual === instance.deepStrictEqual, instance.notEqual === instance.notStrictEqual, instance.notDeepEqual === instance.notDeepStrictEqual],
      looseForms: [instance.equal === (api.Assert.prototype as unknown as Record<string, unknown>).equal, instance.notDeepEqual === (api.Assert.prototype as unknown as Record<string, unknown>).notDeepEqual],
      instanceOfAssert: instance instanceof api.Assert,
      keysEnumerated: Object.keys(instance),
      json: JSON.stringify(instance)
    }
  } catch (error) {
    const thrown = error as Error & { code?: string }
    return { thrown: thrown.constructor.name, name: thrown.name, code: thrown.code, message: thrown.message, keys: Object.keys(thrown) }
  }
}

describe('new Assert(options)', () => {
  const optionLists: ReadonlyArray<readonly [string, unknown[]]> = [
    ['no options', []], ['undefined', [undefined]], ['null', [null]], ['empty', [{}]], ['strict false', [{ strict: false }]], ['strict true', [{ strict: true }]], ['strict 0', [{ strict: 0 }]],
    ['strict undefined', [{ strict: undefined }]], ['skipPrototype', [{ skipPrototype: true }]], ['diff simple', [{ diff: 'simple' }]], ['diff full', [{ diff: 'full' }]], ['diff undefined', [{ diff: undefined }]],
    ['diff other', [{ diff: 'other' }]], ['diff null', [{ diff: null }]], ['diff a number', [{ diff: 1 }]], ['diff an object', [{ diff: {} }]], ['diff a long string', [{ diff: 'x'.repeat(200) }]], ['an extra option', [{ extra: 1, diff: 'full' }]],
    ['a number', [1]], ['a string', ['xy']], ['an array', [[1, 2]]], ['a function', [() => 1]], ['a boolean', [true]], ['a second argument', [{ diff: 'full' }, { strict: false }]]
  ]
  for (const [label, options] of optionLists) {
    it(`is what Node makes, for ${label}`, () => {
      expect(instanceOf(shim, options)).toEqual(instanceOf(node, options))
    })
  }

  it('is refused without new, with Node\'s error', () => {
    function call (api: Api): unknown {
      try { (api.Assert as unknown as (options?: object) => void)({}); return 'returned' } catch (error) {
        const thrown = error as Error & { code?: string }
        return { thrown: thrown.constructor.name, name: thrown.name, code: thrown.code, message: thrown.message, keys: Object.keys(thrown) }
      }
    }
    expect(call(shim)).toEqual(call(node))
    expect(call(shim)).toMatchObject({ code: 'ERR_CONSTRUCT_CALL_REQUIRED', message: 'Class constructor Assert cannot be invoked without `new`' })
  })

  it('can be extended, and the subclass instance has the methods', () => {
    class Mine extends (shim.Assert as unknown as new () => { equal: (a: unknown, b: unknown) => void }) {}
    const instance = new Mine()
    expect(() => instance.equal(1, '1')).toThrow(shim.AssertionError)
    expect(Object.getOwnPropertyNames(instance)).toEqual(Object.getOwnPropertyNames(new (node.Assert as unknown as new () => object)()))
  })

  it('keeps its options out of an instance\'s reach', () => {
    const instance = new shim.Assert({ diff: 'full' }) as unknown as Record<PropertyKey, unknown>
    const key = Reflect.ownKeys(instance).find((k) => typeof k === 'symbol') as symbol
    expect(() => { 'use strict'; instance[key] = {} }).toThrow(TypeError)
    // orivon:locked-global -- `instance` is an `Assert` the test made, never a page global
    expect(() => Object.defineProperty(instance, key, { value: {} })).toThrow(TypeError)
    expect(Object.keys(instance)).not.toContain(String(key))
  })

  it('makes methods that fail with the instance\'s diff and skipPrototype, and that fail as the module\'s do on the defaults', () => {
    const full: { strictEqual: (a: unknown, b: unknown) => void } = new shim.Assert({ diff: 'full' })
    const strictEqual = shim.strictEqual as (a: unknown, b: unknown) => void
    const left = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`k${index}`, index]))
    const right = { ...left }
    let withFull = ''
    let withDefault = ''
    try { full.strictEqual(left, right) } catch (error) { withFull = (error as Error).message }
    try { strictEqual(left, right) } catch (error) { withDefault = (error as Error).message }
    expect(withFull.split('\n').length).toBeGreaterThan(withDefault.split('\n').length)
    expect(withDefault).toContain('Skipped lines')
    expect(withFull).not.toContain('Skipped lines')
    expect((() => { try { full.strictEqual(left, right) } catch (error) { return (error as { diff: string }).diff } return '' })()).toBe('full')
    class Point { constructor (public x: number) {} }
    class Other { constructor (public x: number) {} }
    expect(() => new shim.Assert({ skipPrototype: true }).deepStrictEqual(new Point(1), new Other(1))).not.toThrow()
    expect(() => new shim.Assert().deepStrictEqual(new Point(1), new Other(1))).toThrow(shim.AssertionError)
  })
})

describe('AssertionError', () => {
  it('has the own properties Node gives an instance, with the same attributes', () => {
    function describeError (api: Api): unknown {
      const error = new api.AssertionError({ actual: 1, expected: 2, operator: 'strictEqual' })
      return Reflect.ownKeys(error).map((key) => [String(key), { ...Object.getOwnPropertyDescriptor(error, key), value: key === 'stack' ? 'stack' : (Object.getOwnPropertyDescriptor(error, key) as PropertyDescriptor).value }])
    }
    expect(describeError(shim)).toEqual(describeError(node))
  })

  it('has the prototype Node gives it', () => {
    for (const api of [node, shim]) {
      expect(Object.getPrototypeOf(api.AssertionError)).toBe(Error)
      expect(Object.prototype.hasOwnProperty.call(api.AssertionError.prototype, 'name')).toBe(false)
    }
    const descriptor = (api: Api, key: PropertyKey): unknown => ({ ...Object.getOwnPropertyDescriptor(api.AssertionError.prototype, key), value: undefined })
    for (const key of ['constructor', 'toString', Symbol.for('nodejs.util.inspect.custom')]) expect(descriptor(shim, key), String(key)).toEqual(descriptor(node, key))
    expect((shim.AssertionError.prototype as unknown as Record<symbol, Function>)[Symbol.for('nodejs.util.inspect.custom')]?.name).toBe('[nodejs.util.inspect.custom]')
  })

  it('may be compared with an instanceof against the one a thrown assertion carries', () => {
    for (const run of [() => shim.strictEqual(1, 2), () => shim.ok(false, 'x'), () => shim.fail(), () => shim.match('a', /b/)]) {
      expect(run).toThrow(shim.AssertionError)
      expect(run).toThrow(expect.objectContaining({ name: 'AssertionError', code: 'ERR_ASSERTION' }))
    }
    expect(Object.prototype.toString.call(new shim.AssertionError({}))).toBe(Object.prototype.toString.call(new node.AssertionError({})))
    expect(nodeInspect(new node.AssertionError({})).split('\n')[0]).toBe('AssertionError [ERR_ASSERTION]: undefined undefined undefined')
  })
})

describe('assert.CallTracker', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('is the wrapper that warns, as Node\'s is, under the name `deprecated`', () => {
    expect(shim.CallTracker.name).toBe(node.CallTracker.name)
    expect(shim.CallTracker.length).toBe(node.CallTracker.length)
    expect(shim.strict.CallTracker).toBe(shim.CallTracker)
    expect((shimNamespace as unknown as Record<string, unknown>).CallTracker).toBe(shim.CallTracker)
  })

  it('warns once with DEP0173 when it is used', () => {
    const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    for (let attempt = 0; attempt < 2; attempt++) {
      try { new shim.CallTracker() } catch { /* a stand-in that refuses by name still warns first */ }
    }
    expect((emit.mock.calls as unknown[][]).filter((call) => call[2] === 'DEP0173')).toEqual([['assert.CallTracker is deprecated.', 'DeprecationWarning', 'DEP0173']])
  })
})
