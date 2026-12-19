// `CallTracker` of polyfills/assert/call-tracker.ts against the local Node's `assert.CallTracker`, call by call: `calls` with
// and without an exact count, what the wrapped function does, `report`, `verify`, `getCalls`, `reset` and the arguments each
// refuses. The deprecation warning (DEP0173) is `assert.ts`'s, so Node's own is silenced for the comparison.
//
// `verify` raises an AssertionError that carries every mismatch as numbered properties; its construction is
// `assert/assertion-error.ts`'s, so the AssertionError is Node's own class unless `ORIVON_ASSERT_B_SHIM_ERROR=1` asks for the
// shim's: the pair as built.

import * as nodeAssert from 'node:assert'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CallTracker } from '../assert/call-tracker.js'

vi.mock('../assert/assertion-error.js', async (importOriginal) => {
  if (process.env.ORIVON_ASSERT_B_SHIM_ERROR === '1') return await importOriginal()
  return { AssertionError: (await import('node:assert')).AssertionError }
})

type Tracker = InstanceType<typeof CallTracker>
const NodeCallTracker = (nodeAssert as unknown as { CallTracker: new () => Tracker }).CallTracker

let noDeprecation: boolean | undefined
beforeAll(() => { noDeprecation = process.noDeprecation; process.noDeprecation = true })
afterAll(() => { process.noDeprecation = noDeprecation ?? false })

interface Fields { threw: boolean, ctor?: string, code?: unknown, name?: unknown, message?: unknown, extra?: Record<string, unknown>, value?: unknown }

/** What a call returned or threw, an Error reduced to the fields the two must share and its stack frames left out. */
function observe (call: () => unknown): Fields {
  try {
    return { threw: false, value: normalise(call()) }
  } catch (caught) {
    if (!(caught instanceof Error)) return { threw: true, value: caught }
    const own = Object.fromEntries(Object.entries(caught).filter(([key]) => key !== 'code').map(([key, value]) => [key, normalise(value)]))
    return { threw: true, ctor: caught.constructor.name, code: (caught as { code?: unknown }).code, name: caught.name, message: caught.message, extra: own }
  }
}

function normalise (value: unknown): unknown {
  if (value instanceof Error) return { error: value.constructor.name, message: value.message, hasStack: typeof value.stack === 'string' && value.stack.startsWith(`${value.name}`) }
  if (Array.isArray(value)) return value.map(normalise)
  if (typeof value === 'function') return `function ${value.name}`
  if (value !== null && typeof value === 'object') return Object.fromEntries(Reflect.ownKeys(value).map((key) => [String(key), normalise((value as Record<PropertyKey, unknown>)[key])]))
  return value
}

/** Run the same steps against a tracker of each kind, and answer what each step observed. */
function both (steps: (tracker: Tracker, record: (label: string, call: () => unknown) => void) => void): { shim: Array<[string, Fields]>, real: Array<[string, Fields]> } {
  const run = (Tracker: new () => Tracker): Array<[string, Fields]> => {
    const log: Array<[string, Fields]> = []
    steps(new Tracker(), (label, call) => { log.push([label, observe(call)]) })
    return log
  }
  return { shim: run(CallTracker), real: run(NodeCallTracker) }
}

describe('CallTracker against Node', () => {
  it('exposes the members Node does, in the order it does, none of them enumerable', () => {
    expect(Object.getOwnPropertyNames(CallTracker.prototype)).toEqual(Object.getOwnPropertyNames(NodeCallTracker.prototype))
    for (const name of Object.getOwnPropertyNames(NodeCallTracker.prototype)) {
      const shim = Object.getOwnPropertyDescriptor(CallTracker.prototype, name)
      const real = Object.getOwnPropertyDescriptor(NodeCallTracker.prototype, name)
      expect({ name, enumerable: shim?.enumerable, writable: shim?.writable, configurable: shim?.configurable, length: typeof shim?.value === 'function' ? shim.value.length : undefined })
        .toEqual({ name, enumerable: real?.enumerable, writable: real?.writable, configurable: real?.configurable, length: typeof real?.value === 'function' ? real.value.length : undefined })
    }
    expect(CallTracker.length).toBe(0)
    expect(Object.keys(new CallTracker())).toEqual(Object.keys(new NodeCallTracker()))
  })

  it('refuses a call with no `new`, as Node\'s class does', () => {
    expect(() => (CallTracker as unknown as () => unknown)()).toThrow(TypeError)
  })

  it('checks the `exact` argument of `calls` as Node does', () => {
    // Negative zero is left out: how an out-of-range message prints it is `src/shim/arg-errors.ts`'s, and tested there.
    const exacts = [0, -1, 1.5, NaN, Infinity, 2 ** 32, 4294967295, 4294967296, '1', null, true, {}, [], 1n, Symbol('s'), 1, 2, 7]
    const { shim, real } = both((tracker, record) => {
      for (const exact of exacts) {
        record(`calls(fn, ${String(exact)})`, () => tracker.calls(() => 1, exact))
        record(`calls(${String(exact)})`, () => tracker.calls(exact))
      }
    })
    expect(shim.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.message])).toEqual(real.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.message]))
  })

  it('wraps a function, a bare count, nothing, or `undefined`, and reports each as Node does', () => {
    const { shim, real } = both((tracker, record) => {
      function named (): number { return 1 }
      const arrow = (): number => 2
      const anonymous = [(): number => 3][0] as () => number
      const wrappers = [tracker.calls(named), tracker.calls(arrow, 2), tracker.calls(anonymous), tracker.calls(3), tracker.calls(), tracker.calls(undefined, 4), tracker.calls(function () { return 5 }, 1)] as Array<(...args: unknown[]) => unknown>
      record('names', () => wrappers.map((wrapper) => [wrapper.name, wrapper.length, typeof wrapper]))
      record('report', () => tracker.report())
      wrappers[0]?.()
      wrappers[0]?.()
      wrappers[1]?.()
      record('report after calls', () => tracker.report())
      record('verify', () => { tracker.verify() })
    })
    expect(shim).toEqual(real)
  })

  it('passes the receiver and arguments through, returns the result, and records each call frozen', () => {
    const { shim, real } = both((tracker, record) => {
      const target = { value: 10 }
      const wrapped = tracker.calls(function (this: { value: number }, a: number, b: number) { return this.value + a + b }, 2) as (this: unknown, a: number, b: number) => number
      record('call', () => wrapped.call(target, 1, 2))
      record('call again', () => wrapped.call(target, 3, 4))
      record('getCalls', () => tracker.getCalls(wrapped))
      record('frozen list', () => Object.isFrozen(tracker.getCalls(wrapped)))
      record('frozen entry', () => Object.isFrozen(tracker.getCalls(wrapped)[0]))
      record('frozen arguments', () => Object.isFrozen((tracker.getCalls(wrapped)[0] as { arguments: unknown[] }).arguments))
      record('receiver kept', () => (tracker.getCalls(wrapped)[0] as { thisArg: unknown }).thisArg === target)
      record('a new list each time', () => tracker.getCalls(wrapped) === tracker.getCalls(wrapped))
      record('verify of a met count', () => { tracker.verify() })
    })
    expect(shim).toEqual(real)
  })

  it('verifies one mismatch with its own message and several with the common one, with the numbered fields, as Node does', () => {
    const { shim, real } = both((tracker, record) => {
      const one = tracker.calls(function one (): void {}, 2) as () => void
      record('one missing', () => { tracker.verify() })
      one()
      one()
      one()
      record('one extra', () => { tracker.verify() })
      one.call(undefined)
      const other = tracker.calls(function other (): void {}, 1) as () => void
      record('two mismatches', () => { tracker.verify() })
      other()
      record('report of two', () => tracker.report().map((entry) => entry.message))
    })
    expect(shim.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.name, fields.message])).toEqual(real.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.name, fields.message]))
    expect(shim.map(([, fields]) => Object.keys(fields.extra ?? {}))).toEqual(real.map(([, fields]) => Object.keys(fields.extra ?? {})))
    expect(shim.map(([, fields]) => fields.value)).toEqual(real.map(([, fields]) => fields.value))
    expect(shim.map(([, fields]) => fields.extra)).toEqual(real.map(([, fields]) => fields.extra))
  })

  it('resets one function, or all of them, and refuses what it did not wrap, as Node does', () => {
    const { shim, real } = both((tracker, record) => {
      const first = tracker.calls(function first (): void {}, 1) as () => void
      const second = tracker.calls(function second (): void {}, 1) as () => void
      first()
      second()
      second()
      record('report', () => tracker.report().map((entry) => entry.message))
      record('reset first', () => { tracker.reset(first) })
      record('calls of first', () => tracker.getCalls(first))
      record('calls of second', () => tracker.getCalls(second).length)
      record('reset all', () => { tracker.reset() })
      record('calls of second after', () => tracker.getCalls(second).length)
      record('report after', () => tracker.report().map((entry) => entry.message))
      for (const stranger of [() => 1, function plain () {}, undefined, null, 5, 'x', {}, [], Symbol('s'), 'a'.repeat(300), new Map([[1, 2]])]) {
        record(`reset(${String(typeof stranger)})`, () => { tracker.reset(stranger) })
        record(`getCalls(${String(typeof stranger)})`, () => tracker.getCalls(stranger))
      }
      record('reset(null)', () => { tracker.reset(null) })
      record('another tracker\'s function', () => { tracker.getCalls(new NodeCallTracker().calls(() => 1)) })
    })
    expect(shim.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.message, fields.value])).toEqual(real.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.code, fields.message, fields.value]))
  })

  it('has `report` hand back plain objects with Node\'s five properties, the stack an Error', () => {
    const tracker = new CallTracker()
    const realTracker = new NodeCallTracker()
    function tracked (): void {}
    tracker.calls(tracked, 3)
    realTracker.calls(tracked, 3)
    const [entry] = tracker.report() as unknown as Array<Record<string, unknown>>
    const [realEntry] = realTracker.report() as unknown as Array<Record<string, unknown>>
    expect(Object.keys(entry ?? {})).toEqual(Object.keys(realEntry ?? {}))
    expect(Object.getPrototypeOf(entry)).toBe(Object.prototype)
    expect({ ...entry, stack: undefined }).toEqual({ ...realEntry, stack: undefined })
    expect(entry?.stack).toBeInstanceOf(Error)
    expect(typeof (entry?.stack as Error).stack).toBe(typeof (realEntry?.stack as Error).stack)
  })

  it('refuses `calls` while the process runs its exit handlers, as Node does', () => {
    const exiting = process as unknown as { _exiting?: boolean }
    const before = exiting._exiting ?? false
    exiting._exiting = true
    try {
      const { shim, real } = both((tracker, record) => { record('calls', () => tracker.calls(() => 1)) })
      expect(shim[0]?.[1].threw).toBe(true)
      expect(shim).toEqual(real)
      expect(shim[0]?.[1]).toMatchObject({ ctor: 'Error', code: 'ERR_UNAVAILABLE_DURING_EXIT', message: 'Cannot call function in process exit handler' })
    } finally {
      exiting._exiting = before
    }
  })

  it('wraps a function so that `new`, a bound call and a spread all reach it, as Node\'s Proxy does', () => {
    const { shim, real } = both((tracker, record) => {
      class Thing { constructor (public value: number) {} }
      const Wrapped = tracker.calls(Thing, 1) as typeof Thing
      record('new', () => new Wrapped(3).value)
      record('is a Thing', () => new Wrapped(4) instanceof Thing)
      const wrapped = tracker.calls(function (this: unknown, ...args: number[]) { return args.length }, 2) as (...args: number[]) => number
      record('spread', () => wrapped(...[1, 2, 3]))
      record('bound', () => wrapped.bind(undefined, 1)(2))
      record('apply', () => Reflect.apply(wrapped, undefined, [1]))
    })
    expect(shim.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.message, fields.value])).toEqual(real.map(([label, fields]) => [label, fields.threw, fields.ctor, fields.message, fields.value]))
  })
})
