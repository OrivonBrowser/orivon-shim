// `throws`, `rejects`, `doesNotThrow` and `doesNotReject` of polyfills/assert/expected-error.ts against the local Node's,
// call by call: every kind of thrown value against every kind of `expected` and message, the argument errors, and the
// asynchronous forms. A case is Node's answer, never a reading of its source: what is compared is whether the call threw,
// the class, `code`, `name`, `message`, `generatedMessage` and `operator` of what it threw, and whether `actual` and
// `expected` are the very values the call was given.
//
// The error these functions raise is `AssertionError` of `assert/assertion-error.ts`, whose message layout (the diff of two
// objects) is tested with it: here the whole is held to Node's, so the class, the options handed to it and the messages made
// in `expected-error.ts` are checked together.

import * as nodeAssert from 'node:assert'
import { describe, expect, it } from 'vitest'
import { doesNotReject, doesNotThrow, rejects, throws } from '../assert/expected-error.js'

const node = nodeAssert as unknown as Record<'throws' | 'doesNotThrow' | 'rejects' | 'doesNotReject', (...args: unknown[]) => unknown>

/** What a call did, in the terms the two implementations must agree on. A message that prints an Error's stack loses its frames: they name the files each side ran. */
interface Outcome {
  threw: boolean
  /** A thrown Error's fields; a value that is no Error is `primitive`. */
  error?: { ctor: string, code: unknown, name: unknown, message: unknown, generatedMessage: unknown, operator: unknown, actualIsThrown: boolean, expectedIsGiven: boolean }
  primitive?: unknown
}

function outcomeOf (caught: unknown, thrown: unknown, given: unknown): Outcome {
  if (!(caught instanceof Error)) return { threw: true, primitive: caught }
  const fields = caught as Error & { code?: unknown, generatedMessage?: unknown, operator?: unknown, actual?: unknown, expected?: unknown }
  return {
    threw: true,
    error: {
      ctor: fields.constructor.name,
      code: fields.code,
      name: fields.name,
      message: typeof fields.message === 'string' ? fields.message.replace(/\n {4}at [^\n]*/g, '') : fields.message,
      generatedMessage: fields.generatedMessage,
      operator: fields.operator,
      actualIsThrown: Object.is(fields.actual, thrown),
      expectedIsGiven: Object.is(fields.expected, given)
    }
  }
}

function runSync (call: () => unknown, thrown: unknown, given: unknown): Outcome {
  try { call() } catch (caught) { return outcomeOf(caught, thrown, given) }
  return { threw: false }
}

async function runAsync (call: () => unknown, thrown: unknown, given: unknown): Promise<Outcome> {
  try { await call() } catch (caught) { return outcomeOf(caught, thrown, given) }
  return { threw: false }
}

/** A mismatch, as the two outcomes side by side; empty when they agree. */
function mismatch (label: string, shim: Outcome, real: Outcome): string {
  try { expect(shim).toEqual(real); return '' } catch { return `${label}\n  shim: ${JSON.stringify(shim)}\n  node: ${JSON.stringify(real)}` }
}

class SubError extends Error {}
class WithKeys extends Error { constructor (message: string, public code: string, public info: { a: number }) { super(message) } }
const makeFoo = (): new (message?: string) => Error => class Foo extends Error {}
const FooOne = makeFoo()
const FooTwo = makeFoo()
const NOTHING = Symbol('nothing is thrown')

interface Named { label: string, value: unknown }

/** What the function under test throws, or rejects with. */
const thrownValues: Named[] = [
  { label: 'Error', value: new Error('abc') },
  { label: 'TypeError', value: new TypeError('abc') },
  { label: 'SubError', value: new SubError('abc') },
  { label: 'error with keys', value: new WithKeys('abc', 'E1', { a: 1 }) },
  { label: 'error with another name', value: Object.assign(new Error('abc'), { name: 'Custom' }) },
  { label: 'empty message', value: new Error('') },
  { label: 'same name, other prototype', value: new FooOne('abc') },
  { label: 'DOMException', value: new DOMException('abc', 'AbortError') },
  { label: 'string', value: 'abc' },
  { label: 'number', value: 5 },
  { label: 'null', value: null },
  { label: 'undefined', value: undefined },
  { label: 'plain object', value: { name: 'X', message: 'abc', code: 'E1', info: { a: 1 } } },
  { label: 'object with a numeric message', value: { message: 5 } },
  { label: 'null prototype object', value: Object.assign(Object.create(null) as object, { message: 'abc' }) },
  { label: 'nothing', value: NOTHING }
]

/** What `expected` can be. */
const expectedValues: Named[] = [
  { label: 'none', value: undefined },
  { label: 'null', value: null },
  { label: 'Error', value: Error },
  { label: 'TypeError', value: TypeError },
  { label: 'RangeError', value: RangeError },
  { label: 'SubError', value: SubError },
  { label: 'a class of the same name', value: FooTwo },
  { label: 'an arrow function', value: (): boolean => true },
  { label: 'a function returning false', value: (): boolean => false },
  { label: 'a function returning 1', value: (): number => 1 },
  { label: 'a named function returning false', value: function isGood (): boolean { return false } },
  { label: 'a named function returning true', value: function isFine (): boolean { return true } },
  { label: 'a function that throws', value: (): never => { throw new RangeError('inner') } },
  { label: 'regexp that matches', value: /ab/ },
  { label: 'regexp that does not', value: /zz/ },
  { label: 'object with a regexp', value: { message: /ab/ } },
  { label: 'object with a failing regexp', value: { message: /zz/ } },
  { label: 'object of values', value: { message: 'abc' } },
  { label: 'object of values that differ', value: { message: 'abd', name: 'Other' } },
  { label: 'object with name and message', value: { name: 'Error', message: 'abc' } },
  { label: 'object with a code', value: { code: 'E1' } },
  { label: 'object with a nested value', value: { info: { a: 1 } } },
  { label: 'object with another nested value', value: { info: { a: 2 } } },
  { label: 'empty object', value: {} },
  { label: 'array', value: [1] },
  { label: 'empty array', value: [] },
  { label: 'Error instance, same', value: new Error('abc') },
  { label: 'Error instance, other message', value: new Error('abd') },
  { label: 'TypeError instance', value: new TypeError('abc') },
  { label: 'Error instance with a code', value: Object.assign(new Error('abc'), { code: 'E1' }) },
  { label: 'string matching the message', value: 'abc' },
  { label: 'string that differs', value: 'zzz' },
  { label: 'empty string', value: '' },
  { label: 'number', value: 1 },
  { label: 'boolean', value: true },
  { label: 'symbol', value: Symbol('s') },
  { label: 'bigint', value: 1n }
]

/** How the message reaches the call: not at all, as an explicit `undefined`, a string, an Error. */
const messages: Array<{ label: string, args: (given: unknown) => unknown[] }> = [
  { label: 'no message', args: (given) => given === undefined ? [] : [given] },
  { label: 'an undefined message', args: (given) => [given, undefined] },
  { label: 'a string message', args: (given) => [given, 'custom message'] },
  { label: 'an Error message', args: (given) => [given, new Error('custom error')] }
]

/** A function that throws `thrown`, or returns when it is `NOTHING`. */
const throwing = (thrown: unknown) => (): never => {
  if (thrown === NOTHING) return undefined as never
  throw thrown
}

/** The same value as a promise that rejects with it (or resolves, for `NOTHING`). */
const rejecting = (thrown: unknown) => (): Promise<never> => thrown === NOTHING ? Promise.resolve(undefined as never) : Promise.reject(thrown)

const given = (thrown: unknown): unknown => thrown === NOTHING ? undefined : thrown

describe('throws against Node', () => {
  for (const thrown of thrownValues) {
    it(`answers ${thrown.label} against every expected value and message as Node does`, () => {
      const failures: string[] = []
      for (const expected of expectedValues) {
        for (const message of messages) {
          const args = message.args(expected.value)
          const fn = throwing(thrown.value)
          const shim = runSync(() => { throws(fn, ...args) }, given(thrown.value), expected.value)
          const real = runSync(() => { node.throws(fn, ...args) }, given(thrown.value), expected.value)
          failures.push(mismatch(`${expected.label} / ${message.label}`, shim, real))
        }
      }
      expect(failures.filter(Boolean).join('\n')).toBe('')
    })
  }
})

describe('rejects against Node', () => {
  for (const thrown of thrownValues) {
    it(`answers a promise and a function rejecting with ${thrown.label} against every expected value as Node does`, async () => {
      const failures: string[] = []
      for (const expected of expectedValues) {
        for (const message of messages.filter((entry) => entry.label !== 'an undefined message')) {
          const args = message.args(expected.value)
          for (const form of ['function', 'promise'] as const) {
            const subject = (): unknown => form === 'function' ? rejecting(thrown.value) : rejecting(thrown.value)()
            const shim = await runAsync(() => rejects(subject(), ...args), given(thrown.value), expected.value)
            const real = await runAsync(() => node.rejects(subject(), ...args), given(thrown.value), expected.value)
            failures.push(mismatch(`${form} / ${expected.label} / ${message.label}`, shim, real))
          }
        }
      }
      expect(failures.filter(Boolean).join('\n')).toBe('')
    })
  }

  it('rejects with the error of a function that throws before it returns a promise', async () => {
    const failures: string[] = []
    for (const thrown of thrownValues.filter((entry) => entry.value !== NOTHING)) {
      const fn = (): never => { throw thrown.value }
      for (const expected of [undefined, TypeError, /ab/, { message: 'abc' }]) {
        const args = expected === undefined ? [] : [expected]
        const shim = await runAsync(() => rejects(fn, ...args), thrown.value, expected)
        const real = await runAsync(() => node.rejects(fn, ...args), thrown.value, expected)
        failures.push(mismatch(`${thrown.label} / ${String(expected)}`, shim, real))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('takes an object with a then and a catch as a promise, and an object with only a then as none', async () => {
    const withCatch = { then: (_: unknown, reject: (value: unknown) => void) => { reject(new Error('abc')) }, catch: () => undefined }
    const withoutCatch = { then: () => undefined }
    const failures: string[] = []
    for (const subject of [withCatch, withoutCatch, Promise.resolve(1), 5, null, undefined, 'abc', {}, [], () => 5, () => withCatch, () => withoutCatch, () => Promise.resolve(1), async () => { throw new Error('abc') }]) {
      const shim = await runAsync(() => rejects(subject), subject, undefined)
      const real = await runAsync(() => node.rejects(subject), subject, undefined)
      failures.push(mismatch(String(subject), shim, real))
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })
})

describe('what `rejects` and `doesNotReject` cannot read of a promise', () => {
  it('refuses a promise whose prototype was removed, where Node accepts it: the difference the support row names', async () => {
    const make = (): Promise<number> => Object.setPrototypeOf(Promise.resolve(1), null) as Promise<number>
    expect((await runAsync(() => node.rejects(make()), undefined, undefined)).error).toMatchObject({ code: 'ERR_ASSERTION', message: 'Missing expected rejection.' })
    expect((await runAsync(() => rejects(make()), undefined, undefined)).error).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    expect((await runAsync(() => node.doesNotReject(make()), undefined, undefined)).threw).toBe(false)
    expect((await runAsync(() => doesNotReject(make()), undefined, undefined)).error).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  })
})

describe('doesNotThrow against Node', () => {
  for (const thrown of thrownValues) {
    it(`answers ${thrown.label} against every expected value and message as Node does`, () => {
      const failures: string[] = []
      for (const expected of expectedValues) {
        for (const message of messages) {
          const args = message.args(expected.value)
          const fn = throwing(thrown.value)
          const shim = runSync(() => { doesNotThrow(fn, ...args) }, given(thrown.value), expected.value)
          const real = runSync(() => { node.doesNotThrow(fn, ...args) }, given(thrown.value), expected.value)
          failures.push(mismatch(`${expected.label} / ${message.label}`, shim, real))
        }
      }
      expect(failures.filter(Boolean).join('\n')).toBe('')
    })
  }
})

describe('doesNotReject against Node', () => {
  for (const thrown of thrownValues) {
    it(`answers a promise and a function rejecting with ${thrown.label} against every expected value as Node does`, async () => {
      const failures: string[] = []
      for (const expected of expectedValues) {
        for (const message of messages.filter((entry) => entry.label !== 'an undefined message')) {
          const args = message.args(expected.value)
          for (const form of ['function', 'promise'] as const) {
            const subject = (): unknown => form === 'function' ? rejecting(thrown.value) : rejecting(thrown.value)()
            const shim = await runAsync(() => doesNotReject(subject(), ...args), given(thrown.value), expected.value)
            const real = await runAsync(() => node.doesNotReject(subject(), ...args), given(thrown.value), expected.value)
            failures.push(mismatch(`${form} / ${expected.label} / ${message.label}`, shim, real))
          }
        }
      }
      expect(failures.filter(Boolean).join('\n')).toBe('')
    })
  }
})

describe('a RegExp the caller has altered, against Node', () => {
  // Node runs `RegExp.prototype.exec` on the expected value, whatever the value's own `exec` is or whether it has any.
  const noPrototype = (): RegExp => Object.setPrototypeOf(/x/, null) as RegExp
  const ownExec = (): RegExp => Object.assign(/zzz/, { exec: (): RegExpExecArray => [] as unknown as RegExpExecArray })
  const forms: Array<{ label: string, make: () => RegExp, thrown: unknown }> = [
    { label: 'a RegExp with no prototype that matches', make: noPrototype, thrown: new Error('x') },
    { label: 'a RegExp with no prototype that does not match', make: noPrototype, thrown: new Error('y') },
    { label: 'a RegExp with an exec of its own that always matches, which the input does not', make: ownExec, thrown: new Error('abc') },
    { label: 'a RegExp with an exec of its own that matches the input', make: ownExec, thrown: new Error('zzz') }
  ]
  const asObject = (make: () => RegExp): { message: RegExp } => ({ message: make() })

  it('throws and doesNotThrow match the thrown value with the built-in exec, whether the RegExp is given or is the value of a key', () => {
    const failures: string[] = []
    for (const form of forms) {
      const fn = throwing(form.thrown)
      for (const [shape, expected] of [['a RegExp', form.make], ['an object of RegExps', () => asObject(form.make)]] as const) {
        for (const name of ['throws', 'doesNotThrow'] as const) {
          if (name === 'doesNotThrow' && shape === 'an object of RegExps') continue
          const shimFn = { throws, doesNotThrow }[name]
          const given = expected()
          const shim = runSync(() => { shimFn(fn, given) }, form.thrown, given)
          const real = runSync(() => { node[name](fn, given) }, form.thrown, given)
          failures.push(mismatch(`${name} / ${form.label} / ${shape}`, shim, real))
        }
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('rejects and doesNotReject match the rejection with the built-in exec as well', async () => {
    const failures: string[] = []
    for (const form of forms) {
      const subject = (): Promise<never> => Promise.reject(form.thrown)
      for (const name of ['rejects', 'doesNotReject'] as const) {
        const shimFn = { rejects, doesNotReject }[name]
        const given = form.make()
        const shim = await runAsync(() => shimFn(subject, given), form.thrown, given)
        const real = await runAsync(() => node[name](subject, given), form.thrown, given)
        failures.push(mismatch(`${name} / ${form.label}`, shim, real))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('answers the two inputs as Node does, by name: the RegExp with no prototype passes throws and fails doesNotThrow, one with an exec of its own is judged by the built-in one', () => {
    const fn = throwing(new Error('x'))
    expect(runSync(() => { throws(fn, noPrototype()) }, undefined, undefined).threw).toBe(false)
    expect(runSync(() => { doesNotThrow(fn, noPrototype()) }, undefined, undefined).error?.message).toBe('Got unwanted exception.\nActual message: "x"')
    expect(runSync(() => { throws(throwing(new Error('abc')), ownExec()) }, undefined, undefined).error?.message).toMatch(/^The input did not match the regular expression /)
    expect(runSync(() => { doesNotThrow(throwing(new Error('abc')), ownExec()) }, undefined, undefined).error).toMatchObject({ message: 'abc' })
  })
})

describe('the arguments of the four checks, against Node', () => {
  const subjects: Named[] = [
    { label: 'undefined', value: undefined },
    { label: 'null', value: null },
    { label: 'a number', value: 1 },
    { label: 'a string', value: 'abc' },
    { label: 'an object', value: {} },
    { label: 'a null-prototype object', value: Object.create(null) as object },
    { label: 'an array', value: [] },
    { label: 'a class instance', value: new SubError('x') },
    { label: 'a symbol', value: Symbol('s') },
    { label: 'a bigint', value: 10n },
    { label: 'a boolean', value: false },
    { label: 'a long string', value: 'x'.repeat(40) },
    { label: 'a string with a quote', value: "it's" },
    { label: 'minus zero', value: -0 },
    { label: 'NaN', value: NaN },
    { label: 'a named function that returns undefined', value: function named (): undefined { return undefined } }
  ]

  it('refuses a first argument that is no function, as Node does', () => {
    const failures: string[] = []
    const calls = { throws, doesNotThrow }
    for (const [name, shimFn] of Object.entries(calls) as Array<[keyof typeof calls, (...args: unknown[]) => unknown]>) {
      for (const subject of subjects.filter((entry) => typeof entry.value !== 'function')) {
        const shim = runSync(() => shimFn(subject.value), subject.value, undefined)
        const real = runSync(() => node[name](subject.value), subject.value, undefined)
        failures.push(mismatch(`${name}(${subject.label})`, shim, real))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
    expect(runSync(() => { throws(1) }, 1, undefined).error?.message).toBe('The "fn" argument must be of type function. Received type number (1)')
  })

  it('refuses an `expected` that is neither an object, a function, a string nor nothing, as Node does', () => {
    const failures: string[] = []
    for (const subject of subjects) {
      for (const name of ['throws', 'doesNotThrow'] as const) {
        const shimFn = { throws, doesNotThrow }[name]
        const fn = throwing(new Error('abc'))
        const shim = runSync(() => { shimFn(fn, subject.value) }, undefined, subject.value)
        const real = runSync(() => { node[name](fn, subject.value) }, undefined, subject.value)
        failures.push(mismatch(`${name}(fn, ${subject.label})`, shim, real))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('refuses what `rejects` and `doesNotReject` cannot await with a rejected promise, never a throw, as Node does', async () => {
    const failures: string[] = []
    for (const [name, shimFn] of [['rejects', rejects], ['doesNotReject', doesNotReject]] as const) {
      for (const subject of subjects) {
        let promise: Promise<void> | undefined
        expect(() => { promise = shimFn(subject.value) }).not.toThrow()
        await promise?.catch(() => undefined)
        const shim = await runAsync(() => shimFn(subject.value), subject.value, undefined)
        const real = await runAsync(() => node[name](subject.value), subject.value, undefined)
        failures.push(mismatch(`${name}(${subject.label})`, shim, real))
        const returning = (): unknown => subject.value
        const shimReturn = await runAsync(() => shimFn(returning), subject.value, undefined)
        const realReturn = await runAsync(() => node[name](returning), subject.value, undefined)
        failures.push(mismatch(`${name}(() => ${subject.label})`, shimReturn, realReturn))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('names the four functions and counts their parameters as Node does', () => {
    for (const [name, fn] of Object.entries({ throws, doesNotThrow, rejects, doesNotReject })) {
      const real = node[name as keyof typeof node]
      expect([fn.name, fn.length, Object.prototype.toString.call(fn), 'prototype' in fn]).toEqual([real.name, real.length, Object.prototype.toString.call(real), 'prototype' in real])
    }
  })

  it('returns undefined when the check passes, and a promise that resolves to undefined for the asynchronous two', async () => {
    const boom = (): never => { throw new TypeError('abc') }
    expect(throws(boom, TypeError)).toBeUndefined()
    expect(doesNotThrow(() => 1)).toBeUndefined()
    const pending = rejects(Promise.reject(new TypeError('abc')), TypeError)
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).resolves.toBeUndefined()
    await expect(doesNotReject(Promise.resolve(1))).resolves.toBeUndefined()
  })

  it('runs the function once, with no arguments and no receiver', async () => {
    const seen: unknown[][] = []
    function probe (this: unknown, ...args: unknown[]): never { seen.push([this, ...args]); throw new Error('abc') }
    throws(probe)
    expect(seen).toEqual([[undefined]])
    seen.length = 0
    await rejects(async function (this: unknown, ...args: unknown[]) { seen.push([this, ...args]); throw new Error('abc') })
    expect(seen).toEqual([[undefined]])
  })

  it('hands a validation function the thrown value, with an empty object as `this`', () => {
    const seen: unknown[] = []
    const realSeen: unknown[] = []
    const thrown = new Error('abc')
    throws(() => { throw thrown }, function (this: unknown, value: unknown) { seen.push(this, value); return true })
    node.throws(() => { throw thrown }, function (this: unknown, value: unknown) { realSeen.push(this, value); return true })
    expect(seen[1]).toBe(thrown)
    expect(Object.getPrototypeOf(seen[0])).toBe(Object.getPrototypeOf(realSeen[0]))
    expect(Object.keys(seen[0] as object)).toEqual(Object.keys(realSeen[0] as object))
  })

  it('compares an expected Error by its name and message as well as its own keys, as Node does', () => {
    const failures: string[] = []
    const actualErrors = [new Error('abc'), new TypeError('abc'), new Error('abd'), Object.assign(new Error('abc'), { code: 'E1' }), Object.assign(new Error('abc'), { code: 'E2' }), Object.assign(new Error('abc'), { info: { a: 1 } })]
    const expectedErrors = [new Error('abc'), new TypeError('abc'), Object.assign(new Error('abc'), { code: 'E1' }), Object.assign(new Error('abc'), { info: { a: 1 } }), Object.assign(new Error('abc'), { info: { a: 2 } })]
    for (const actual of actualErrors) {
      for (const expected of expectedErrors) {
        const fn = throwing(actual)
        failures.push(mismatch(`${String(actual)} / ${String(expected)}`, runSync(() => { throws(fn, expected) }, actual, expected), runSync(() => { node.throws(fn, expected) }, actual, expected)))
      }
    }
    expect(failures.filter(Boolean).join('\n')).toBe('')
  })

  it('throws the very Error a caller passes as the message when a property of an expected object differs', () => {
    const own = new RangeError('mine')
    let caught: unknown
    try { throws(() => { throw new Error('abc') }, { message: 'abd' }, own) } catch (error) { caught = error }
    expect(caught).toBe(own)
    let realCaught: unknown
    try { node.throws(() => { throw new Error('abc') }, { message: 'abd' }, own) } catch (error) { realCaught = error }
    expect(realCaught).toBe(own)
  })

  it('reads the `diff` option of no instance, as Node 24.11.1 does for these four', () => {
    const { Assert } = nodeAssert as unknown as { Assert: new (options: object) => Record<'throws' | 'doesNotThrow', (...args: unknown[]) => unknown> }
    const instance = new Assert({ diff: 'full' })
    const subject = (): never => { throw new Error('x') }
    const diffOfCall = (call: () => unknown): unknown => { try { call() } catch (error) { return (error as { diff?: unknown }).diff } return 'did not throw' }
    expect(diffOfCall(() => instance.throws(subject, { message: 'y' }))).toBe('simple')
    expect(diffOfCall(() => throws.call(instance, subject, { message: 'y' }))).toBe('simple')
    expect(diffOfCall(() => instance.doesNotThrow(subject))).toBe('simple')
    expect(diffOfCall(() => doesNotThrow.call(instance, subject))).toBe('simple')
  })
})
