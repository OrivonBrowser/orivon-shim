// The argument errors the methods of `assert` and the `Assert` class throw before they compare anything, worded as
// Node's `internal/errors` words them.

import { codedError } from '../../node-errors.js'
import { inspect } from '../util-inspect.js'

/** `ERR_MISSING_ARGS`: `The "actual" and "expected" arguments must be specified`. */
export function missingArgs (...names: string[]): TypeError & { code: string } {
  const quoted = names.map((name) => `"${name}"`)
  const text = quoted.length === 1
    ? `${quoted[0] as string} argument`
    : quoted.length === 2
      ? `${quoted[0] as string} and ${quoted[1] as string} arguments`
      : `${quoted.slice(0, -1).join(', ')}, and ${quoted[quoted.length - 1] as string} arguments`
  return codedError(TypeError, 'ERR_MISSING_ARGS', `The ${text} must be specified`)
}

/** `ERR_CONSTRUCT_CALL_REQUIRED`: a class called as a function. */
export function constructCallRequired (name: string): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', `Class constructor ${name} cannot be invoked without \`new\``)
}

/** `ERR_INVALID_ARG_VALUE`: `The property 'options.diff' must be one of: 'simple', 'full'. Received 'x'`. */
export function invalidArgValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  const type = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${type} '${name}' ${reason}. Received ${inspected}`)
}

/** `value` must be one of `allowed`, as `validateOneOf` of Node's `internal/validators` checks it. */
export function validateOneOf (value: unknown, name: string, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) {
    throw invalidArgValue(name, value, `must be one of: ${allowed.map((entry) => `'${entry}'`).join(', ')}`)
  }
}

/** A descriptor (or options object) with no prototype, so nothing an app adds to `Object.prototype` is read through it. */
export function nullPrototype<T extends object> (value: T): T {
  return Object.setPrototypeOf(value, null) as T
}
