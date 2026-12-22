// The argument checks the test runner makes, worded as Node words them (`internal/validators`): each throws before the
// runner does anything, so a wrong option is the caller's error and no test is created.

import { codedError } from '../node-errors.js'
import { receivedText } from '../arg-errors.js'
import { inspect } from '../polyfills/util.js'

/** The largest delay a timer takes: 2^31 - 1, Node's `TIMEOUT_MAX`. */
export const TIMEOUT_MAX = 2 ** 31 - 1

/** `The "x" argument` for a bare name, `The "x.y" property` when the name is a path into an options object. */
function subject (name: string): string {
  if (name.endsWith(' argument')) return `The ${name}`
  return `The "${name}" ${name.includes('.') ? 'property' : 'argument'}`
}

/** One kind or a list of kinds as Node joins them: `of type number`, `an instance of AbortSignal`, `one of type boolean or number`. */
function expectedText (types: readonly string[]): string {
  const primitives = types.filter((type) => /^[a-z]/.test(type))
  const instances = types.filter((type) => /^[A-Z]/.test(type) && type !== 'Function' && type !== 'Object')
  const objects = types.filter((type) => type === 'Function' || type === 'Object').map((type) => type.toLowerCase())
  const names = [...primitives, ...objects]
  const parts: string[] = []
  if (names.length > 0) parts.push(`${names.length > 1 ? 'one of type' : 'of type'} ${names.join(' or ')}`)
  if (instances.length > 0) parts.push(`${instances.length > 1 ? 'one of ' : ''}an instance of ${instances.join(' or ')}`)
  return parts.length === 2 ? `${parts[0]} or ${parts[1]}` : (parts[0] ?? '')
}

/** Node's ERR_INVALID_ARG_TYPE: `types` as it names them (`Function`, `Object`, `AbortSignal`, `boolean`). */
export function invalidArgType (name: string, types: string | readonly string[], value: unknown): TypeError & { code: string } {
  const list = typeof types === 'string' ? [types] : types
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `${subject(name)} must be ${expectedText(list)}. ${receivedText(value)}`)
}

/** Node's ERR_OUT_OF_RANGE for a number: `range` is what it must be (`>= 0 && <= 2147483647`, `an integer`). */
export function outOfRange (name: string, range: string, value: unknown): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${String(value)}`)
}

/** Node's ERR_INVALID_ARG_VALUE: `The argument 'x' <reason>. Received <value>`. */
export function invalidArgValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${kind} '${name}' ${reason}. Received ${inspect(value)}`)
}

export function validateFunction (value: unknown, name: string): asserts value is (...args: never[]) => unknown {
  if (typeof value !== 'function') throw invalidArgType(name, 'Function', value)
}

export function validateObject (value: unknown, name: string): asserts value is Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidArgType(name, 'Object', value)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'string', value)
}

export function validateNumber (value: unknown, name: string, min?: number, max?: number): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if ((min !== undefined && value < min) || (max !== undefined && value > max) || ((min !== undefined || max !== undefined) && Number.isNaN(value))) {
    const range = `${min !== undefined ? `>= ${min}` : ''}${min !== undefined && max !== undefined ? ' && ' : ''}${max !== undefined ? `<= ${max}` : ''}`
    throw outOfRange(name, range, value)
  }
}

/** Node's `validateArray`: any array, whatever it holds. */
export function validateArray (value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw invalidArgType(name, 'Array', value)
}

/** An array of strings, each element named `name[index]` when it is not one. */
export function validateStringArray (value: unknown, name: string): asserts value is string[] {
  if (!Array.isArray(value)) throw invalidArgType(name, 'Array', value)
  for (let i = 0; i < value.length; i++) validateString(value[i], `${name}[${i}]`)
}

export function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw invalidArgType(name, 'boolean', value)
}

/** Node's `validateInteger`: a number with no fraction in `min` to `max`, by default the safe integers. */
export function validateInteger (value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

/** An integer from 0, or from 1 when `positive`, up to 2^32 - 1. */
export function validateUint32 (value: unknown, name: string, positive = false): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  const min = positive ? 1 : 0
  if (value < min || value > 4294967295) throw outOfRange(name, `>= ${min} && <= 4294967295`, value)
}

export function validateOneOf (value: unknown, name: string, oneOf: readonly string[]): void {
  if (!oneOf.includes(value as string)) {
    const allowed = oneOf.map((item) => `'${item}'`).join(', ')
    throw invalidArgValue(name, value, `must be one of: ${allowed}`)
  }
}

export function validateAbortSignal (signal: unknown, name: string): void {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) {
    throw invalidArgType(name, 'AbortSignal', signal)
  }
}
