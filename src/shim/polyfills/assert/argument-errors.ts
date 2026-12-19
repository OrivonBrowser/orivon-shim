// The errors `assert`'s methods and the `Assert` class throw before they compare anything, worded as Node 24.11.1's
// `internal/errors` words them: `ERR_INVALID_ARG_TYPE` over a list of accepted types, `ERR_INVALID_ARG_VALUE`,
// `ERR_INVALID_RETURN_VALUE`, `ERR_AMBIGUOUS_ARGUMENT`, `ERR_MISSING_ARGS`, `ERR_CONSTRUCT_CALL_REQUIRED` and
// `ERR_UNAVAILABLE_DURING_EXIT`, with the checks that raise them. `src/shim/arg-errors.ts` words the
// single-type case; the list form and the specific-type text of a received object are here because `assert` is where a
// value of any kind arrives (a thrown value, a rejected promise's reason, a function's return).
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

import { outOfRangeError } from '../../arg-errors.js'
import { codedError } from '../../node-errors.js'
import { inspect } from '../util-inspect.js'

type Coded<E extends Error> = E & { code: string }

/** The types Node accepts as their own spelling, either case, in an `ERR_INVALID_ARG_TYPE` list. */
const kTypes = ['string', 'function', 'number', 'object', 'Function', 'Object', 'boolean', 'bigint', 'symbol']
const classPattern = /^[A-Z][a-zA-Z0-9]*$/

/** `a, b, or c`: Node's list in a message, `type` the word before the last item. */
function formatList (list: readonly string[], type: 'and' | 'or'): string {
  switch (list.length) {
    case 0: return ''
    case 1: return list[0] as string
    case 2: return `${list[0]} ${type} ${list[1]}`
    default: return `${list.slice(0, -1).join(', ')}, ${type} ${list[list.length - 1]}`
  }
}

/** What Node prints after `Received` for a value: its type and a short form, `an instance of X` for an object. */
export function receivedAs (value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  switch (typeof value) {
    case 'bigint': return `type bigint (${value}n)`
    case 'number':
      if (value === 0) return 1 / value === -Infinity ? 'type number (-0)' : 'type number (0)'
      return `type number (${String(value)})`
    case 'boolean': return value ? 'type boolean (true)' : 'type boolean (false)'
    case 'symbol': return `type symbol (${String(value)})`
    case 'function': return `function ${value.name}`
    case 'object': {
      const ctor = (value as { constructor?: Function }).constructor
      if (ctor && 'name' in ctor) return `an instance of ${ctor.name}`
      return inspect(value, { depth: -1 })
    }
    case 'string': {
      const text = value.length > 28 ? `${value.slice(0, 25)}...` : value
      return text.includes("'") ? `type string (${JSON.stringify(text)})` : `type string ('${text}')`
    }
    default: {
      const text = inspect(value, { colors: false })
      return `type ${typeof value} (${text.length > 28 ? `${text.slice(0, 25)}...` : text})`
    }
  }
}

/** `ERR_INVALID_ARG_TYPE` for an argument named `name` that must be one of `expected` (`'Function'`, `'Object'`, a class name). */
export function invalidArgTypeOf (name: string, expected: readonly string[], actual: unknown): Coded<TypeError> {
  const types: string[] = []
  const instances: string[] = []
  const other: string[] = []
  for (const value of expected) {
    if (kTypes.includes(value)) types.push(value.toLowerCase())
    else if (classPattern.test(value)) instances.push(value)
    else other.push(value)
  }
  // `object` is named beside the classes it is told apart from.
  if (instances.length > 0) {
    const at = types.indexOf('object')
    if (at !== -1) {
      types.splice(at, 1)
      instances.push('Object')
    }
  }
  let message = `The "${name}" argument must be `
  if (types.length > 0) {
    message += `${types.length > 1 ? 'one of type' : 'of type'} ${formatList(types, 'or')}`
    if (instances.length > 0 || other.length > 0) message += ' or '
  }
  if (instances.length > 0) {
    message += `an instance of ${formatList(instances, 'or')}`
    if (other.length > 0) message += ' or '
  }
  if (other.length > 0) {
    if (other.length > 1) message += `one of ${formatList(other, 'or')}`
    else message += `${other[0]!.toLowerCase() !== other[0] ? 'an ' : ''}${other[0]}`
  }
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `${message}. Received ${receivedAs(actual)}`)
}

/** `ERR_INVALID_ARG_VALUE`: `The argument 'name' <reason>. Received <inspected value>`. */
export function invalidArgValue (name: string, value: unknown, reason = 'is invalid'): Coded<TypeError> {
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${inspected}`)
}

/** `ERR_INVALID_RETURN_VALUE`: a function that had to return `input` returned something else. */
export function invalidReturnValue (input: string, name: string, value: unknown): Coded<TypeError> {
  return codedError(TypeError, 'ERR_INVALID_RETURN_VALUE', `Expected ${input} to be returned from the "${name}" function but got ${receivedAs(value)}.`)
}

/** `ERR_AMBIGUOUS_ARGUMENT`: two arguments that could mean the same thing. */
export function ambiguousArgument (name: string, reason: string): Coded<TypeError> {
  return codedError(TypeError, 'ERR_AMBIGUOUS_ARGUMENT', `The "${name}" argument is ambiguous. ${reason}`)
}

/** `ERR_MISSING_ARGS`: `The "a" and "b" arguments must be specified`. */
export function missingArgs (...names: string[]): Coded<TypeError> {
  const quoted = names.map((name) => `"${name}"`)
  return codedError(TypeError, 'ERR_MISSING_ARGS', `The ${formatList(quoted, 'and')} argument${names.length > 1 ? 's' : ''} must be specified`)
}

/** `ERR_CONSTRUCT_CALL_REQUIRED`: a class called as a function. */
export function constructCallRequired (name: string): Coded<TypeError> {
  return codedError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', `Class constructor ${name} cannot be invoked without \`new\``)
}

/** `ERR_UNAVAILABLE_DURING_EXIT`: a call made while the process runs its exit handlers. */
export function unavailableDuringExit (): Coded<Error> {
  return codedError(Error, 'ERR_UNAVAILABLE_DURING_EXIT', 'Cannot call function in process exit handler')
}

/** Node's `validateFunction`. */
export function validateFunction (value: unknown, name: string): asserts value is Function {
  if (typeof value !== 'function') throw invalidArgTypeOf(name, ['Function'], value)
}

/** Node's `validateUint32` with `positive`: an integer from 1 (0 when not positive) to 2^32 - 1. */
export function validateUint32 (value: unknown, name: string, positive = false): asserts value is number {
  if (typeof value !== 'number') throw invalidArgTypeOf(name, ['number'], value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  const min = positive ? 1 : 0
  if (value < min || value > 4_294_967_295) throw outOfRangeError(name, `>= ${min} && <= 4294967295`, value)
}

/** `value` must be one of `allowed`, as `validateOneOf` of Node's `internal/validators` checks it. */
export function validateOneOf (value: unknown, name: string, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) {
    throw invalidArgValue(name, value, `must be one of: ${allowed.map((entry) => `'${entry}'`).join(', ')}`)
  }
}
