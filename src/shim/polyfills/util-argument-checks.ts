// The argument checks `util.inspect`, `util.format`, `util.styleText` and `util.stripVTControlCharacters` make before they
// read anything, with Node's own errors (`ERR_INVALID_ARG_TYPE`).

import { invalidArgType, invalidOption } from '../arg-errors.js'
import { ArrayIsArray, StringPrototypeSlice, StringPrototypeStartsWith } from './util-primordials.js'

/** Node's `ERR_INVALID_ARG_TYPE`: a field of `options` is a "property", anything else an "argument". */
function typeError (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return StringPrototypeStartsWith(name, 'options.') ? invalidOption(StringPrototypeSlice(name, 8), expected, value) : invalidArgType(name, expected, value)
}

/** `value` must be a string. */
export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw typeError(name, 'of type string', value)
}

/** `value` must be a boolean. */
export function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw typeError(name, 'of type boolean', value)
}

/** `value` must be an object that is not `null`; an array passes only when `allowArray` says so, and a function never does. */
export function validateObject (value: unknown, name: string, allowArray = false): asserts value is object {
  if (value === null || (!allowArray && ArrayIsArray(value)) || typeof value !== 'object') throw typeError(name, 'of type object', value)
}
