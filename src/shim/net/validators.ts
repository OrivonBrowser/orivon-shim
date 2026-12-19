// The argument checks `net`'s address classes make, as Node's `internal/validators` makes them, with the errors it
// throws: ERR_INVALID_ARG_TYPE and ERR_OUT_OF_RANGE (../arg-errors.ts), ERR_INVALID_ARG_VALUE and ERR_INVALID_ADDRESS.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { inspectValue } from './inspect-value.js'

/** ERR_INVALID_ARG_TYPE for a plain argument (`"address" argument`) or, when the name has a dot, a property (`"options.address" property`). */
function invalidType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return name.startsWith('options.') ? invalidOption(name.slice('options.'.length), expected, value) : invalidArgType(name, expected, value)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidType(name, 'of type string', value)
}

/** An object that is neither null nor an array: a function is refused, as Node refuses it. */
export function validateObject (value: unknown, name: string): asserts value is Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidType(name, 'of type object', value)
}

export function validateInt32 (value: unknown, name: string, min: number, max: number): asserts value is number {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${String(min)} && <= ${String(max)}`, value)
}

/** An integer from 0 (from 1 when `positive`) to 2^32 - 1. */
export function validateUint32 (value: unknown, name: string, positive: boolean): asserts value is number {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  const min = positive ? 1 : 0
  if (value < min || value > 4_294_967_295) throw outOfRangeError(name, `>= ${String(min)} && <= 4294967295`, value)
}

/** ERR_INVALID_ARG_VALUE: `The property 'options.family' is invalid. Received 'test'`; the value is shown as `util.inspect` shows it, cut at 128 characters. */
export function invalidArgValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  let shown = inspectValue(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${shown}`)
}

/** ERR_INVALID_ADDRESS: the text names no address of the family asked for. */
export function invalidAddress (): Error & { code: string } {
  return codedError(Error, 'ERR_INVALID_ADDRESS', 'Invalid socket address')
}
