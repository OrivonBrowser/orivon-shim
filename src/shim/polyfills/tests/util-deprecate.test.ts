// `util.deprecate` of the shim, held to Node 24.11.1's own: each is given the same calls and its `process.emitWarning` is
// watched, so what is compared is what would be printed, whatever prints it. A code is given to one implementation at a
// time per test, since each remembers the codes it has warned for.

import { deprecate as nodeDeprecate } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deprecate } from '../util-deprecate.js'
import util from '../util.js'

type Deprecate = typeof nodeDeprecate

const emitted = vi.spyOn(process, 'emitWarning')

/** The first three arguments of each `emitWarning` call since the last reset: the fourth, which cuts the stack, is not read. */
const warnings = (): unknown[][] => emitted.mock.calls.map((call) => call.slice(0, 3).map((argument) => (typeof argument === 'function' ? 'a function' : argument)))

/** `run` against each implementation in turn, with the warnings each gave. */
function both<R> (run: (deprecateFn: Deprecate) => R): { shim: { result: R, warned: unknown[][] }, node: { result: R, warned: unknown[][] } } {
  emitted.mockClear()
  const node = { result: run(nodeDeprecate), warned: warnings() }
  emitted.mockClear()
  const shim = { result: run(deprecate as Deprecate), warned: warnings() }
  return { shim, node }
}

beforeEach(() => {
  emitted.mockImplementation(() => {})
  emitted.mockClear()
})

afterEach(() => {
  process.noDeprecation = false
})

describe('deprecate', () => {
  it('is the one util carries', () => {
    expect(util.deprecate).toBe(deprecate)
  })

  it('warns with a code once for that code, however many wrappers and calls carry it', () => {
    const { shim, node } = both((make) => {
      const first = make(function foo (a: number) { return a }, 'first message', 'DEP_ONCE')
      const second = make(() => 1, 'second message', 'DEP_ONCE')
      first(1); first(2); second()
      return undefined
    })
    expect(node.warned).toEqual([['first message', 'DeprecationWarning', 'DEP_ONCE']])
    expect(shim.warned).toEqual(node.warned)
  })

  it('warns once for each wrapper without a code, and a second wrapper of the same message warns again', () => {
    const { shim, node } = both((make) => {
      const first = make(() => 1, 'no code')
      first(); first()
      make(() => 1, 'no code')()
      return undefined
    })
    expect(node.warned).toEqual([['no code', 'DeprecationWarning', 'a function'], ['no code', 'DeprecationWarning', 'a function']])
    // Node's third argument there is the function that cuts the stack, which is not read: here it is not given.
    expect(shim.warned).toEqual([['no code', 'DeprecationWarning'], ['no code', 'DeprecationWarning']])
  })

  it('calls the original with the wrapper\'s `this` and arguments, and returns what it returns', () => {
    const { shim, node } = both((make) => {
      const wrapped = make(function (this: unknown, a: number, b: number) { return [this, a, b] }, 'm', 'DEP_THIS')
      const owner = { wrapped }
      return owner.wrapped(1, 2)[0] === owner
    })
    expect(node.result).toBe(true)
    expect(shim.result).toBe(true)
  })

  it('constructs the original with the wrapper\'s new.target, shares its prototype and keeps instanceof', () => {
    class Original { x: number; nt: unknown; constructor (x: number) { this.x = x; this.nt = new.target } }
    const answers = both((make) => {
      const Wrapped = make(Original, 'class', 'DEP_NEW')
      const made = new (Wrapped as unknown as new (x: number) => Original)(3)
      class Child extends (Wrapped as unknown as new (x: number) => Original) {}
      const child = new Child(4)
      return [made.x, made.nt === Wrapped, made instanceof Original, made instanceof Wrapped, Wrapped.prototype === Original.prototype, Object.getPrototypeOf(Wrapped) === Original, child instanceof Child, child.nt === Child, (() => { try { (Wrapped as unknown as () => void)(); return 'no throw' } catch (error) { return (error as Error).name } })()]
    })
    expect(answers.node.result).toEqual([3, true, true, true, true, true, true, true, 'TypeError'])
    expect(answers.shim.result).toEqual(answers.node.result)
    expect(answers.shim.warned).toEqual([['class', 'DeprecationWarning', 'DEP_NEW']])
  })

  it('keeps the original\'s prototype chain, `prototype` and `length`, and is named `deprecated`', () => {
    const original = Object.assign(function foo (_a: number, _b: number) {}, { extra: 1 })
    const shim = deprecate(original, 'm', 'DEP_PROTO')
    const node = nodeDeprecate(original, 'm', 'DEP_PROTO2')
    expect(Object.getOwnPropertyDescriptors(shim)).toEqual(Object.getOwnPropertyDescriptors(node))
    expect(Reflect.ownKeys(shim)).toEqual(Reflect.ownKeys(node))
    expect(shim.name).toBe('deprecated')
    expect(shim.length).toBe(2)
    expect(Object.getPrototypeOf(shim)).toBe(original)
    expect((shim as unknown as { extra: number }).extra).toBe(1)
    expect(shim.prototype).toBe(original.prototype)
    const arrow = deprecate(() => 1, 'm', 'DEP_ARROW')
    expect(Reflect.ownKeys(arrow)).toEqual(Reflect.ownKeys(nodeDeprecate(() => 1, 'm', 'DEP_ARROW2')))
  })

  it('does not warn while process.noDeprecation is set, and warns at the first call after it is cleared', () => {
    const { shim, node } = both((make) => {
      const wrapped = make(() => 1, 'quiet', 'DEP_QUIET')
      process.noDeprecation = true
      wrapped(); wrapped()
      const during = warnings().length
      process.noDeprecation = false
      wrapped(); wrapped()
      return during
    })
    expect(node.result).toBe(0)
    expect(shim.result).toBe(0)
    expect(node.warned).toEqual([['quiet', 'DeprecationWarning', 'DEP_QUIET']])
    expect(shim.warned).toEqual(node.warned)
  })

  it('warns by the type ExperimentalWarning when that is the code, once for each wrapper', () => {
    const { shim, node } = both((make) => {
      const wrapped = make(() => 1, 'experimental', 'ExperimentalWarning')
      wrapped(); wrapped()
      make(() => 1, 'experimental', 'ExperimentalWarning')()
      return undefined
    })
    expect(node.warned.map((call) => call.slice(0, 2))).toEqual([['experimental', 'ExperimentalWarning'], ['experimental', 'ExperimentalWarning']])
    expect(shim.warned.map((call) => call.slice(0, 2))).toEqual(node.warned.map((call) => call.slice(0, 2)))
  })

  it('refuses a code that is no string, as Node does, and a function that is no function by the engine\'s own error', () => {
    const error = (make: Deprecate, ...args: unknown[]): unknown => {
      try { (make as (...rest: unknown[]) => unknown)(...args) } catch (thrown) { return { name: (thrown as Error).name, code: (thrown as { code?: string }).code, message: (thrown as Error).message } }
      return 'did not throw'
    }
    for (const args of [[() => 1, 'm', 5], [() => 1, 'm', {}], [() => 1, 'm', null], [1, 'm'], [undefined, 'm'], ['text', 'm', 'DEP_BAD']]) {
      expect(error(deprecate as Deprecate, ...args)).toEqual(error(nodeDeprecate, ...args))
    }
    expect(error(deprecate as Deprecate, () => 1, 'm', 5)).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "code" argument must be of type string. Received type number (5)' })
  })

  it('leaves the wrapper a plain function with a length of its own when modifyPrototype is false', () => {
    const { shim, node } = both((make) => {
      const wrapped = (make as (...rest: unknown[]) => (...rest: unknown[]) => unknown)(function foo (_a: number, _b: number) {}, 'm', 'DEP_PLAIN', false, false) as ((...rest: unknown[]) => unknown) & { prototype: unknown }
      wrapped()
      return [wrapped.length, Object.getPrototypeOf(wrapped) === Function.prototype, typeof wrapped.prototype]
    })
    expect(node.result).toEqual([0, true, 'object'])
    expect(shim.result).toEqual(node.result)
    expect(shim.warned).toEqual(node.warned)
  })
})
