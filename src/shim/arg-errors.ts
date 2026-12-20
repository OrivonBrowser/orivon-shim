// The argument errors Node throws before it does anything: ERR_INVALID_ARG_TYPE and ERR_OUT_OF_RANGE, worded as
// Node words them, for the members of this package that validate their arguments as Node does.

import { codedError } from './node-errors.js'

/** An integer beyond 2^32 as Node writes it in an out-of-range message: groups of three digits from the right, split by `_`, applied to the digits of its text whatever they are (`1e+21` is `1e_+21`); negative zero keeps its sign. */
function withSeparators (value: number): string {
  if (Object.is(value, -0)) return '-0'
  const text = String(value)
  if (!Number.isInteger(value) || Math.abs(value) <= 2 ** 32) return text
  const first = text.startsWith('-') ? 1 : 0
  let grouped = ''
  let end = text.length
  for (; end >= first + 4; end -= 3) grouped = `_${text.slice(end - 3, end)}${grouped}`
  return `${text.slice(0, end)}${grouped}`
}

/** A received string as Node shows it: cut to 25 characters and `...` beyond 28, in single quotes, or as JSON when it holds one. */
function shownString (value: string): string {
  const text = value.length > 28 ? `${value.slice(0, 25)}...` : value
  return text.includes("'") ? JSON.stringify(text) : `'${text}'`
}

/** The `Received ...` tail of an ERR_INVALID_ARG_TYPE message. */
export function receivedText (value: unknown): string {
  if (value === undefined || value === null) return `Received ${String(value)}`
  if (typeof value === 'function') return `Received function ${value.name}`
  if (typeof value === 'object') return `Received an instance of ${value.constructor?.name ?? 'Object'}`
  const shown = typeof value === 'string' ? shownString(value) : typeof value === 'bigint' ? `${value}n` : Object.is(value, -0) ? '-0' : String(value)
  return `Received type ${typeof value} (${shown})`
}

/** `The "name" argument must be <expected>. Received ...`. */
export function invalidArgType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be ${expected}. ${receivedText(value)}`)
}

/** `The "name" property must be <expected>. Received ...`, for a property named by its whole path, as `superCtor.prototype`. */
export function invalidProperty (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" property must be ${expected}. ${receivedText(value)}`)
}

/** `The "options.name" property must be <expected>. Received ...`, for one field of an options object. */
export function invalidOption (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.${name}" property must be ${expected}. ${receivedText(value)}`)
}

/** `The value of "name" is out of range. It must be <requirement>. Received n`. */
export function outOfRangeError (name: string, requirement: string, value: number): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${requirement}. Received ${withSeparators(value)}`)
}
