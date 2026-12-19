// `assert`'s checks of what a function throws or a promise rejects with: throws, doesNotThrow, rejects and
// doesNotReject, and the comparison of a thrown value against the `expected` argument they share.

import { isDeepEqual } from '../deep-equal.js'
import { inspect } from '../util.js'
import { AssertionError } from './assertion-error.js'

type Message = string | Error | undefined

/** A caller's own Error is thrown as is; a string replaces the generated message, as in Node. */
function fail (message: Message, generated: string, fields: { actual?: unknown, expected?: unknown, operator?: string }): never {
  if (message instanceof Error) throw message
  const error = new AssertionError({ ...fields, message: message ?? generated })
  if (message === undefined) Object.assign(error, { generatedMessage: true })
  throw error
}

type Expected = RegExp | Function | Record<string, unknown>

/** Node's check of a thrown value against throws'/rejects' `expected`: an Error class, a RegExp, a validation function, or an object of properties. */
function checkThrown (actual: unknown, expected: Expected | undefined, operator: string, message: Message): void {
  if (expected === undefined) return
  const mismatch = (text: string): never => fail(message, text, { actual, expected, operator })
  if (expected instanceof RegExp) {
    if (!expected.test(String(actual))) mismatch(`The input did not match the regular expression ${String(expected)}. Input:\n\n${inspect(String(actual))}\n`)
    return
  }
  if (typeof expected === 'function') {
    if (expected.prototype !== undefined && actual instanceof expected) return
    if (expected === Error || expected.prototype instanceof Error) mismatch(`The error is expected to be an instance of "${String(expected.name)}"`)
    if (Reflect.apply(expected, {}, [actual]) !== true) mismatch(`The ${String(expected.name) || 'validation function'} is expected to return "true"`)
    return
  }
  for (const [key, value] of Object.entries(expected)) {
    const got = (actual as Record<string, unknown> | null)?.[key]
    const pass = value instanceof RegExp && typeof got === 'string' ? value.test(got) : isDeepEqual(got, value, true)
    if (!pass) mismatch(`Expected values to be strictly deep-equal on "${key}"`)
  }
}

function splitExpected (expected: Expected | Message, message: Message): [Expected | undefined, Message] {
  return typeof expected === 'string' ? [undefined, expected] : [expected as Expected | undefined, message]
}

export function throws (fn: () => unknown, expected?: Expected | string, message?: Message): void {
  const [check, text] = splitExpected(expected, message)
  try {
    fn()
  } catch (actual) {
    checkThrown(actual, check, 'throws', text)
    return
  }
  fail(text, 'Missing expected exception.', { operator: 'throws' })
}

export function doesNotThrow (fn: () => unknown, message?: Message): void {
  try {
    fn()
  } catch (actual) {
    fail(message, `Got unwanted exception.\nActual message: "${String((actual as Error | null)?.message ?? actual)}"`, { actual, operator: 'doesNotThrow' })
  }
}

export async function rejects (promiseOrFn: Promise<unknown> | (() => Promise<unknown>), expected?: Expected | string, message?: Message): Promise<void> {
  const [check, text] = splitExpected(expected, message)
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn)
  } catch (actual) {
    checkThrown(actual, check, 'rejects', text)
    return
  }
  fail(text, 'Missing expected rejection.', { operator: 'rejects' })
}

export async function doesNotReject (promiseOrFn: Promise<unknown> | (() => Promise<unknown>), message?: Message): Promise<void> {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn)
  } catch (actual) {
    fail(message, 'Got unwanted rejection.', { actual, operator: 'doesNotReject' })
  }
}
