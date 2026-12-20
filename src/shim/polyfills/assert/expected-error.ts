// `assert`'s checks of what a function throws or a promise rejects with: `throws`, `doesNotThrow`, `rejects` and
// `doesNotReject`, and the comparison of a thrown value against the `expected` argument they share. A port of the
// `expectsError`, `expectsNoError`, `expectedException`, `compareExceptionKey`, `getActual`, `checkIsPromise` and
// `waitForActual` of Node 24.11.1's `lib/assert.js`, with its primordials written as the methods they call and its
// internal errors as `argument-errors.ts`.
//
// Node calls `expectsError`, `expectsNoError`, `expectedException` and `compareExceptionKey` as plain functions, so the
// `diff` option of the `Assert` instance a method was taken from never reaches the error these raise: every
// AssertionError here has the default diff, as Node's has. (`partialDeepStrictEqual`, which Node does hand the
// instance's options, is in `partial.ts`.)
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { isDeepStrictEqual } from '../deep-equal.js'
import { inspect, types } from '../util.js'
import { AssertionError } from './assertion-error.js'
import { RegExpPrototypeExec } from './equality.js'
import { ambiguousArgument, invalidArgTypeOf, invalidArgValue, invalidReturnValue, validateFunction } from './argument-errors.js'

type Message = string | Error | undefined
type Operator = 'throws' | 'rejects' | 'doesNotThrow' | 'doesNotReject'

/** What `getActual` and `waitForActual` answer when nothing was thrown or rejected: no thrown value can be this object. */
const NO_EXCEPTION_SENTINEL = {}

/** The AssertionError a failed check raises, or the caller's own Error when that was the message. */
function innerFail (options: { actual?: unknown, expected?: unknown, message?: Message, operator: string, stackStartFn: Function }): never {
  if (options.message instanceof Error) throw options.message
  throw new AssertionError(options)
}

/** A value as a template literal prints it: a Symbol throws, where `String` would print it. */
function toText (value: unknown): string {
  return `${value as string}`
}

function isRegExp (value: unknown): value is RegExp {
  return types.isRegExp(value)
}

/** Node's `isError`: a native error, or anything that inherits from this realm's `Error`. */
function isError (value: unknown): value is Error {
  return types.isNativeError(value) || value instanceof Error
}

/** The properties of an error or an expected object that an assertion error prints, in the order they were asked for. */
class Comparison {
  [key: string]: unknown
  constructor (obj: Record<string, unknown>, keys: readonly string[], actual?: Record<string, unknown>) {
    for (const key of keys) {
      if (key in obj) {
        if (actual !== undefined && typeof actual[key] === 'string' && isRegExp(obj[key]) && RegExpPrototypeExec(obj[key] as RegExp, actual[key]) !== null) this[key] = actual[key]
        else this[key] = obj[key]
      }
    }
  }
}

function compareExceptionKey (actual: Record<string, unknown>, expected: Record<string, unknown>, key: string, message: Message, keys: readonly string[], fn: Function, operator: Operator): void {
  if (!(key in actual) || !isDeepStrictEqual(actual[key], expected[key])) {
    if (!message) {
      // Placeholder objects print the compared keys only.
      const a = new Comparison(actual, keys)
      const b = new Comparison(expected, keys, actual)
      const err = new AssertionError({ actual: a, expected: b, operator: 'deepStrictEqual', stackStartFn: fn })
      Object.assign(err, { actual, expected, operator })
      throw err
    }
    innerFail({ actual, expected, message, operator, stackStartFn: fn })
  }
}

function expectedException (actual: unknown, expected: unknown, message: Message, fn: Function, operator: Operator): void {
  let generatedMessage = false
  let throwError = false

  if (typeof expected !== 'function') {
    if (isRegExp(expected)) {
      const str = String(actual)
      if (RegExpPrototypeExec(expected, str) !== null) return
      if (!message) {
        generatedMessage = true
        message = `The input did not match the regular expression ${inspect(expected)}. Input:\n\n${inspect(str)}\n`
      }
      throwError = true
    } else if (typeof actual !== 'object' || actual === null) {
      // A primitive is compared as a whole: the error reads as a failed deepStrictEqual that names the operator.
      const err = new AssertionError({ actual, expected, message, operator: 'deepStrictEqual', stackStartFn: fn })
      Object.assign(err, { operator })
      throw err
    } else {
      // A validation object: its keys are compared, and the name and message too when it is an Error.
      const object = expected as Record<string, unknown>
      const keys = Object.keys(object)
      if (expected instanceof Error) keys.push('name', 'message')
      else if (keys.length === 0) throw invalidArgValue('error', expected, 'may not be an empty object')
      for (const key of keys) {
        const value = (actual as Record<string, unknown>)[key]
        if (typeof value === 'string' && isRegExp(object[key]) && RegExpPrototypeExec(object[key] as RegExp, value) !== null) continue
        compareExceptionKey(actual as Record<string, unknown>, object, key, message, keys, fn, operator)
      }
      return
    }
  // An arrow function has no prototype to ask `instanceof` about.
  } else if ((expected as { prototype?: unknown }).prototype !== undefined && actual instanceof expected) {
    return
  } else if (Object.prototype.isPrototypeOf.call(Error, expected)) {
    if (!message) {
      generatedMessage = true
      message = `The error is expected to be an instance of "${expected.name}". Received `
      if (isError(actual)) {
        const name = actual.constructor?.name || actual.name
        if (expected.name === name) message += 'an error with identical name but a different prototype.'
        else message += `"${name}"`
        if (actual.message) message += `\n\nError message:\n\n${actual.message}`
      } else {
        message += `"${inspect(actual, { depth: -1 })}"`
      }
    }
    throwError = true
  } else {
    // A validation function must return exactly `true`.
    const res: unknown = Reflect.apply(expected, {}, [actual])
    if (res !== true) {
      if (!message) {
        generatedMessage = true
        const name = expected.name ? `"${expected.name}" ` : ''
        message = `The ${name}validation function is expected to return "true". Received ${inspect(res)}`
        if (isError(actual)) message += `\n\nCaught error:\n\n${toText(actual)}`
      }
      throwError = true
    }
  }

  if (throwError) {
    const err = new AssertionError({ actual, expected, message, operator, stackStartFn: fn })
    Object.assign(err, { generatedMessage })
    throw err
  }
}

function getActual (fn: unknown): unknown {
  validateFunction(fn, 'fn')
  try {
    fn()
  } catch (e) {
    return e
  }
  return NO_EXCEPTION_SENTINEL
}

/** A native promise, or an object with a `then` and a `catch` (a thenable with no `catch` is no promise). */
function checkIsPromise (obj: unknown): obj is PromiseLike<unknown> {
  return types.isPromise(obj) ||
    (obj !== null && typeof obj === 'object' && typeof (obj as { then?: unknown }).then === 'function' && typeof (obj as { catch?: unknown }).catch === 'function')
}

async function waitForActual (promiseFn: unknown): Promise<unknown> {
  let resultPromise: PromiseLike<unknown>
  if (typeof promiseFn === 'function') {
    // A function that throws synchronously rejects the promise this function returns.
    const returned: unknown = promiseFn()
    if (!checkIsPromise(returned)) throw invalidReturnValue('instance of Promise', 'promiseFn', returned)
    resultPromise = returned
  } else if (checkIsPromise(promiseFn)) {
    resultPromise = promiseFn
  } else {
    throw invalidArgTypeOf('promiseFn', ['Function', 'Promise'], promiseFn)
  }
  try {
    await resultPromise
  } catch (e) {
    return e
  }
  return NO_EXCEPTION_SENTINEL
}

function expectsError (stackStartFn: Function, operator: 'throws' | 'rejects', actual: unknown, args: unknown[]): void {
  let error = args[0]
  let message = args[1] as Message
  if (typeof error === 'string') {
    // A message in the place of `expected` is allowed only on its own.
    if (args.length === 2) throw invalidArgTypeOf('error', ['Object', 'Error', 'Function', 'RegExp'], error)
    if (typeof actual === 'object' && actual !== null) {
      if ((actual as { message?: unknown }).message === error) {
        throw ambiguousArgument('error/message', `The error message "${toText((actual as { message?: unknown }).message)}" is identical to the message.`)
      }
    } else if (actual === error) {
      throw ambiguousArgument('error/message', `The error "${toText(actual)}" is identical to the message.`)
    }
    message = error
    error = undefined
  } else if (error != null && typeof error !== 'object' && typeof error !== 'function') {
    throw invalidArgTypeOf('error', ['Object', 'Error', 'Function', 'RegExp'], error)
  }

  if (actual === NO_EXCEPTION_SENTINEL) {
    let details = ''
    const name = (error as { name?: unknown } | null | undefined)?.name
    if (name) details += ` (${toText(name)})`
    details += message ? `: ${toText(message)}` : '.'
    const fnType = operator === 'rejects' ? 'rejection' : 'exception'
    innerFail({ actual: undefined, expected: error, operator, message: `Missing expected ${fnType}${details}`, stackStartFn })
  }

  if (!error) return

  expectedException(actual, error, message, stackStartFn, operator)
}

function hasMatchingError (actual: unknown, expected: unknown): boolean {
  if (typeof expected !== 'function') {
    if (isRegExp(expected)) return RegExpPrototypeExec(expected, String(actual)) !== null
    throw invalidArgTypeOf('expected', ['Function', 'RegExp'], expected)
  }
  // An arrow function has no prototype to ask `instanceof` about.
  if ((expected as { prototype?: unknown }).prototype !== undefined && actual instanceof expected) return true
  if (Object.prototype.isPrototypeOf.call(Error, expected)) return false
  return Reflect.apply(expected, {}, [actual]) === true
}

function expectsNoError (stackStartFn: Function, operator: 'doesNotThrow' | 'doesNotReject', actual: unknown, args: unknown[]): void {
  if (actual === NO_EXCEPTION_SENTINEL) return

  let error = args[0]
  let message = args[1] as Message
  if (typeof error === 'string') {
    message = error
    error = undefined
  }

  if (!error || hasMatchingError(actual, error)) {
    const details = message ? `: ${toText(message)}` : '.'
    const fnType = operator === 'doesNotReject' ? 'rejection' : 'exception'
    innerFail({
      actual,
      expected: error,
      operator,
      message: `Got unwanted ${fnType}${details}\nActual message: "${toText((actual as { message?: unknown } | null | undefined)?.message)}"`,
      stackStartFn
    })
  }
  throw actual
}

/** Expects the function to throw; `expected` (a class, a RegExp, a validation function or an object) and `message` follow. */
export function throws (promiseFn?: unknown, ...args: unknown[]): void {
  expectsError(throws, 'throws', getActual(promiseFn), args)
}

/** Expects the function, or the promise it returns, to reject. */
export async function rejects (promiseFn?: unknown, ...args: unknown[]): Promise<void> {
  expectsError(rejects, 'rejects', await waitForActual(promiseFn), args)
}

/** Expects the function not to throw. */
export function doesNotThrow (fn?: unknown, ...args: unknown[]): void {
  expectsNoError(doesNotThrow, 'doesNotThrow', getActual(fn), args)
}

/** Expects the function, or the promise it returns, not to reject. */
export async function doesNotReject (fn?: unknown, ...args: unknown[]): Promise<void> {
  expectsNoError(doesNotReject, 'doesNotReject', await waitForActual(fn), args)
}
