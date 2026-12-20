// The methods of `assert` that compare two values or test one: `fail`, `ok`, `equal` to `notStrictEqual`, `match`,
// `doesNotMatch` and `ifError`, as Node 24.11.1's `lib/assert.js` and `internal/assert/utils` write them. Each reads
// the instance it is called on as Node's methods do (`this?.[kOptions]`): a method taken off an `Assert` instance has no
// `this` and answers with the defaults, so `diffOf` and `skipPrototypeOf` read through an optional chain.
//
// A page cannot read the source text of the call that failed, which is what Node puts in the message of a falsy `ok`
// (`The expression evaluated to a falsy value:\n\n  ok(false)\n`). The message is what Node produces when it cannot
// read the source: `false == true`.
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

import { invalidArgType } from '../../arg-errors.js'
import { isRegExp } from '../brand-checks.js'
import { isDeepEqual, isDeepStrictEqual } from '../deep-equal.js'
import { isError } from '../util-inspect-bindings.js'
import { inspect } from '../util-inspect.js'
import { missingArgs } from './argument-errors.js'
import { AssertionError, innerFail } from './assertion-error.js'
import { diffOf, kOptions } from './options.js'
import type { AssertOptions } from './options.js'

const regExpExec = RegExp.prototype.exec
/** `RegExp.prototype.exec` as it stood when this module loaded, whatever an app does to the one it has since. */
export function RegExpPrototypeExec (regexp: RegExp, string: string): RegExpExecArray | null {
  return Reflect.apply(regExpExec, regexp, [string]) as RegExpExecArray | null
}

let warned = false

/** Whether the instance a method was called on asked for `skipPrototype`: `undefined` when it is no instance. */
function skipPrototypeOf (self: unknown): boolean | undefined {
  return (self as { [kOptions]?: AssertOptions } | null | undefined)?.[kOptions]?.skipPrototype
}

/** What a failed `ok` says when the source of the call cannot be read, which is always so on a page. */
function getErrMessage (_fn: Function): string | undefined {
  return undefined
}

export function innerOk (fn: Function, argLen: number, value: unknown, message: unknown): void {
  if (!value) {
    let generatedMessage = false

    if (argLen === 0) {
      generatedMessage = true
      message = 'No value argument passed to `assert.ok()`'
    } else if (message == null) {
      generatedMessage = true
      message = getErrMessage(fn)
    } else if (isError(message)) {
      throw message
    }

    const err = new AssertionError({
      actual: value,
      expected: true,
      message,
      operator: '==',
      stackStartFn: fn
    })
    err.generatedMessage = generatedMessage
    throw err
  }
}

/** The callable `assert(value, message)` and `assert.ok`. */
export function ok (...args: unknown[]): void {
  innerOk(ok, args.length, args[0], args[1])
}

/** `assert.strict(value, message)`, the callable of the strict variant. */
export function strict (...args: unknown[]): void {
  innerOk(strict, args.length, args[0], args[1])
}

export function fail (this: unknown, actual?: unknown, expected?: unknown, message?: unknown, operator?: string, stackStartFn?: Function): never {
  const argsLen = arguments.length

  let internalMessage = false
  if (actual == null && argsLen <= 1) {
    internalMessage = true
    message = 'Failed'
  } else if (argsLen === 1) {
    message = actual
    actual = undefined
  } else {
    if (!warned) {
      warned = true
      globalThis.process.emitWarning(
        'assert.fail() with more than one argument is deprecated. ' +
          'Please use assert.strictEqual() instead or only pass a message.',
        'DeprecationWarning',
        'DEP0094'
      )
    }
    if (argsLen === 2) { operator = '!=' }
  }

  if (message instanceof Error) throw message

  const err = new AssertionError({
    actual,
    expected,
    operator: operator === undefined ? 'fail' : operator,
    stackStartFn: stackStartFn || fail,
    message,
    diff: diffOf(this)
  })
  if (internalMessage) {
    err.generatedMessage = true
  }
  throw err
}

/** The equality assertion tests shallow, coercive equality with ==. */
export function equal (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  // eslint-disable-next-line eqeqeq
  if (actual != expected && (!Number.isNaN(actual) || !Number.isNaN(expected))) {
    innerFail({ actual, expected, message, operator: '==', stackStartFn: equal, diff: diffOf(this) })
  }
}

/** The non-equality assertion tests for whether two objects are not equal with !=. */
export function notEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  // eslint-disable-next-line eqeqeq
  if (actual == expected || (Number.isNaN(actual) && Number.isNaN(expected))) {
    innerFail({ actual, expected, message, operator: '!=', stackStartFn: notEqual, diff: diffOf(this) })
  }
}

/** The deep equivalence assertion tests a deep equality relation. */
export function deepEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (!isDeepEqual(actual, expected, false)) {
    innerFail({ actual, expected, message, operator: 'deepEqual', stackStartFn: deepEqual, diff: diffOf(this) })
  }
}

/** The deep non-equivalence assertion tests for any deep inequality. */
export function notDeepEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (isDeepEqual(actual, expected, false)) {
    innerFail({ actual, expected, message, operator: 'notDeepEqual', stackStartFn: notDeepEqual, diff: diffOf(this) })
  }
}

/** The deep strict equivalence assertion tests a deep strict equality relation. */
export function deepStrictEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (!isDeepStrictEqual(actual, expected, skipPrototypeOf(this))) {
    innerFail({ actual, expected, message, operator: 'deepStrictEqual', stackStartFn: deepStrictEqual, diff: diffOf(this) })
  }
}

/** The deep strict non-equivalence assertion tests for any deep strict inequality. */
export function notDeepStrictEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (isDeepStrictEqual(actual, expected, skipPrototypeOf(this))) {
    innerFail({ actual, expected, message, operator: 'notDeepStrictEqual', stackStartFn: notDeepStrictEqual, diff: diffOf(this) })
  }
}

/** The strict equivalence assertion tests a strict equality relation. */
export function strictEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (!Object.is(actual, expected)) {
    innerFail({ actual, expected, message, operator: 'strictEqual', stackStartFn: strictEqual, diff: diffOf(this) })
  }
}

/** The strict non-equivalence assertion tests for any strict inequality. */
export function notStrictEqual (this: unknown, actual: unknown, expected: unknown, message?: unknown): void {
  if (arguments.length < 2) {
    throw missingArgs('actual', 'expected')
  }
  if (Object.is(actual, expected)) {
    innerFail({ actual, expected, message, operator: 'notStrictEqual', stackStartFn: notStrictEqual, diff: diffOf(this) })
  }
}

/** Throws `AssertionError` if the value is not `null` or `undefined`. */
export function ifError (this: unknown, err: unknown): void {
  if (err !== null && err !== undefined) {
    let message = 'ifError got unwanted exception: '
    const thrown = err as { message?: unknown, constructor?: { name?: string }, stack?: unknown }
    if (typeof err === 'object' && typeof thrown.message === 'string') {
      if (thrown.message.length === 0 && thrown.constructor) {
        message += thrown.constructor.name
      } else {
        message += thrown.message
      }
    } else {
      message += inspect(err)
    }

    const newErr = new AssertionError({
      actual: err,
      expected: null,
      operator: 'ifError',
      message,
      stackStartFn: ifError,
      diff: diffOf(this)
    })

    // Make sure we actually have a stack trace!
    const origStack = thrown.stack

    if (typeof origStack === 'string') {
      // This will remove any duplicated frames from the error frames taken
      // from within `ifError` and add the original error frames to the newly
      // created ones.
      const origStackStart = origStack.indexOf('\n    at')
      if (origStackStart !== -1) {
        const originalFrames = origStack.slice(origStackStart + 1).split('\n')
        // Filter all frames existing in err.stack.
        let newFrames = newErr.stack?.split('\n') ?? []
        for (const errFrame of originalFrames) {
          // Find the first occurrence of the frame.
          const pos = newFrames.indexOf(errFrame)
          if (pos !== -1) {
            // Only keep new frames.
            newFrames = newFrames.slice(0, pos)
            break
          }
        }
        const stackStart = newFrames.join('\n')
        const stackEnd = originalFrames.join('\n')
        newErr.stack = `${stackStart}\n${stackEnd}`
      }
    }

    throw newErr
  }
}

/** `match` and `doesNotMatch`: `fn` is the method that failed, named for the operator and cut from the stack. */
function internalMatch (string: unknown, regexp: unknown, message: unknown, fn: Function, operator: 'match' | 'doesNotMatch'): void {
  if (!isRegExp(regexp)) {
    throw invalidArgType('regexp', 'an instance of RegExp', regexp)
  }
  const match = operator === 'match'
  if (typeof string !== 'string' || (RegExpPrototypeExec(regexp as RegExp, string) !== null) !== match) {
    if (message instanceof Error) {
      throw message
    }

    const generatedMessage = !message

    // 'The input was expected to not match the regular expression ' +
    message ||= (typeof string !== 'string'
      ? 'The "string" argument must be of type string. Received type ' +
        `${typeof string} (${inspect(string)})`
      : (match
          ? 'The input did not match the regular expression '
          : 'The input was expected to not match the regular expression ') +
          `${inspect(regexp)}. Input:\n\n${inspect(string)}\n`)
    const err = new AssertionError({
      actual: string,
      expected: regexp,
      message,
      operator,
      stackStartFn: fn
    })
    err.generatedMessage = generatedMessage
    throw err
  }
}

/** Expects the `string` input to match the regular expression. */
export function match (this: unknown, string: unknown, regexp: unknown, message?: unknown): void {
  internalMatch(string, regexp, message, match, 'match')
}

/** Expects the `string` input not to match the regular expression. */
export function doesNotMatch (this: unknown, string: unknown, regexp: unknown, message?: unknown): void {
  internalMatch(string, regexp, message, doesNotMatch, 'doesNotMatch')
}
