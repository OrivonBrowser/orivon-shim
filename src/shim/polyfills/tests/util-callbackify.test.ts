// `util.callbackify` of the shim, held to Node 24.11.1's own over what a caller can tell: what a falsy rejection becomes,
// `this`, the new function's name, length and properties, the errors for a non-function, when the callback runs.

import { callbackify as nodeCallbackify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { callbackify } from '../util-callbackify.js'
import util from '../util.js'

type Callbackify = (original: (...args: never[]) => unknown) => (...args: unknown[]) => void

/** What `callbackify(original)(...args, callback)` calls the callback with, as a list of what each call got. */
async function callbackResults (callbackifyFn: Callbackify, original: (...args: never[]) => unknown, ...args: unknown[]): Promise<[unknown[]]> {
  return await new Promise((resolve) => {
    callbackifyFn(original)(...args, (...got: unknown[]) => { resolve([got]) })
  })
}

/** An error as the two implementations can be compared: what it is, never its stack. */
function described (value: unknown): unknown {
  if (!(value instanceof Error)) return value
  const own = Object.fromEntries(Object.entries(value))
  return { name: value.name, message: value.message, constructor: value.constructor === Error ? 'Error' : value.constructor.name, own, ownNames: Object.getOwnPropertyNames(value).filter((key) => key !== 'stack').sort() }
}

function thrownBy (action: () => unknown): unknown {
  try {
    action()
  } catch (error) {
    return described(error)
  }
  return 'did not throw'
}

describe('callbackify', () => {
  it('is the one util carries, a named export and a member of the default export', () => {
    expect(util.callbackify).toBe(callbackify)
  })

  it('calls back with null and the resolved value', async () => {
    const shim = await callbackResults(callbackify as Callbackify, async (a: number, b: number) => a + b, 1, 2)
    const node = await callbackResults(nodeCallbackify as Callbackify, async (a: number, b: number) => a + b, 1, 2)
    expect(shim).toEqual([[null, 3]])
    expect(shim).toEqual(node)
  })

  it.each([0, '', null, undefined, false, NaN, 0n, -0])('wraps a rejection with %s in ERR_FALSY_VALUE_REJECTION, holding it as `reason`', async (reason) => {
    const reject = async (): Promise<never> => { throw reason }
    const [[shim]] = await callbackResults(callbackify as Callbackify, reject)
    const [[node]] = await callbackResults(nodeCallbackify as Callbackify, reject)
    expect(shim).toBeInstanceOf(Error)
    expect(described(shim)).toEqual(described(node))
    expect((shim as { code: string }).code).toBe('ERR_FALSY_VALUE_REJECTION')
    expect(Object.is((shim as { reason: unknown }).reason, reason)).toBe(true)
    expect((shim as Error).message).toBe('Promise was rejected with falsy value')
  })

  it.each([['an Error', new Error('boom')], ['a string', 'text'], ['an object', { code: 7 }], ['a truthy number', 5]])('passes a rejection with %s as it is', async (_what, reason) => {
    const [[shim]] = await callbackResults(callbackify as Callbackify, async () => { throw reason })
    const [[node]] = await callbackResults(nodeCallbackify as Callbackify, async () => { throw reason })
    expect(shim).toBe(reason)
    expect(node).toBe(reason)
  })

  it('keeps `this` for the call and for the callback', async () => {
    const seen: unknown[] = []
    for (const make of [callbackify as Callbackify, nodeCallbackify as Callbackify]) {
      const target = { value: 5, method: make(async function (this: { value: number }) { return this.value }) }
      await new Promise<void>((resolve) => {
        target.method(function (this: unknown, error: unknown, result: unknown) { seen.push([this === target, error, result]); resolve() })
      })
    }
    expect(seen).toEqual([[true, null, 5], [true, null, 5]])
  })

  it('runs the callback on a tick of its own, after the jobs that were queued before the promise settled, in the order Node does', async () => {
    const order = (make: Callbackify): Promise<string[]> => new Promise((resolve) => {
      const seen: string[] = []
      make(async () => 1)(() => { seen.push('callback') })
      process.nextTick(() => seen.push('tick'))
      void Promise.resolve().then(() => seen.push('microtask'))
      setTimeout(() => { resolve(seen) }, 5)
    })
    const shim = await order(callbackify as Callbackify)
    expect(shim).toEqual(await order(nodeCallbackify as Callbackify))
    expect(shim.at(-1)).toBe('callback')
    expect(shim).toHaveLength(3)
  })

  it.each([
    ['a named async function', async function named (_a: number, _b: number) { return 1 }],
    ['an async arrow function', async (_a: number) => 1],
    ['a function carrying properties', Object.assign(async function carrying (_a: number) { return 1 }, { extra: 1, [Symbol.for('s')]: 2 })],
    ['a function that returns a promise', function plain (_a: number, _b: number, _c: number) { return Promise.resolve(1) }],
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    ['a function with a name that is not a string', Object.defineProperty(async function () {}, 'name', { value: 7 })],
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    ['a function with a length that is not a number', Object.defineProperty(async function () {}, 'length', { value: 'many' })]
  ])('answers %s with the name, length and properties Node gives', (_what, original) => {
    const shim = callbackify(original as never)
    const node = nodeCallbackify(original as never)
    expect(Object.getOwnPropertyDescriptors(shim)).toEqual(Object.getOwnPropertyDescriptors(node))
    expect(Reflect.ownKeys(shim)).toEqual(Reflect.ownKeys(node))
    expect(Object.getPrototypeOf(shim)).toBe(Function.prototype)
  })

  it('names the new function <name>Callbackified and makes it one argument longer', () => {
    const wrapped = callbackify(async function fetchIt (_a: number, _b: number) { return 1 })
    expect(wrapped.name).toBe('fetchItCallbackified')
    expect(wrapped.length).toBe(3)
  })

  it.each([[1], [undefined], [null], ['text'], [{}], [Symbol('s')]])('refuses %s for the original as Node does', (value) => {
    const shim = thrownBy(() => callbackify(value as never))
    expect(shim).toEqual(thrownBy(() => nodeCallbackify(value as never)))
    expect(shim).toMatchObject({ name: 'TypeError', own: { code: 'ERR_INVALID_ARG_TYPE' } })
  })

  it.each([[[1, 2]], [[]], [[1, 'x']], [[() => {}, 1]]])('refuses a last argument that is no function (%j) as Node does', (args) => {
    const shim = thrownBy(() => (callbackify(async () => 1) as (...rest: unknown[]) => void)(...args))
    expect(shim).toEqual(thrownBy(() => (nodeCallbackify(async () => 1) as (...rest: unknown[]) => void)(...args)))
    expect(shim).toMatchObject({ name: 'TypeError', own: { code: 'ERR_INVALID_ARG_TYPE' } })
    expect((shim as { message: string }).message).toMatch(/^The last argument must be of type function\. Received /)
  })

  it('throws what the original throws before it returns a promise, and a TypeError for an original that returns none', () => {
    const sync = thrownBy(() => callbackify(function () { throw new Error('sync') })(() => {}))
    expect(sync).toEqual(thrownBy(() => nodeCallbackify(function () { throw new Error('sync') })(() => {})))
    expect(sync).toMatchObject({ message: 'sync' })
    const none = thrownBy(() => callbackify((() => 1) as never)(() => {}))
    expect(none).toEqual(thrownBy(() => nodeCallbackify((() => 1) as never)(() => {})))
    expect(none).toMatchObject({ name: 'TypeError', message: 'ReflectApply(...).then is not a function' })
  })

  it('does not call the original with the callback, and passes every other argument', async () => {
    const received: unknown[][] = []
    await callbackResults(callbackify as Callbackify, async (...args: unknown[]) => { received.push(args) }, 'a', 2, null)
    expect(received).toEqual([['a', 2, null]])
  })
})
