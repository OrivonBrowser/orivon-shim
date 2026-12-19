// What Node's `events` checks and throws before it does anything, in the shapes Node gives it: the ERR_* errors
// (`TypeError [ERR_INVALID_ARG_TYPE]: ...` as the stack and `String(error)` say it, `code` an own property, the
// constructor Node's own), the validators of `internal/validators` that `events` calls, and Node's AbortError.
// Measured against Node 24.11.1 (polyfills/tests/events-emitter.test.ts runs the two side by side).

import { outOfRangeError, receivedText } from '../arg-errors.js'

/** The type names Node's ERR_INVALID_ARG_TYPE writes in lower case, as `of type <name>`. */
const TYPE_NAMES: ReadonlySet<string> = new Set(['string', 'function', 'number', 'object', 'Function', 'Object', 'boolean', 'bigint', 'symbol'])
/** An expected name that is a class: `an instance of <name>`. */
const CLASS_NAME = /^([A-Z][a-z0-9]*)+$/

/** `a`, `a or b`, `a, b, or c`. */
function formatList (items: readonly string[], conjunction: 'and' | 'or'): string {
  return items.length < 3 ? items.join(` ${conjunction} `) : `${items.slice(0, -1).join(', ')}, ${conjunction} ${items[items.length - 1] ?? ''}`
}

/** The message of ERR_INVALID_ARG_TYPE: `The "name" argument` (`property` for a dotted name) `must be ...`. */
function invalidArgTypeMessage (name: string, expected: string | readonly string[], actual: unknown): string {
  const wanted = typeof expected === 'string' ? [expected] : expected
  let message = 'The '
  if (name.endsWith(' argument')) message += `${name} `
  else message += `"${name}" ${name.includes('.') ? 'property' : 'argument'} `
  message += 'must be '
  const types: string[] = []
  const instances: string[] = []
  const other: string[] = []
  for (const value of wanted) {
    if (TYPE_NAMES.has(value)) types.push(value.toLowerCase())
    else if (CLASS_NAME.test(value)) instances.push(value)
    else other.push(value)
  }
  // `object` beside classes is named `Object`, so the two kinds of instance read apart.
  const objectAt = types.indexOf('object')
  if (instances.length > 0 && objectAt !== -1) {
    types.splice(objectAt, 1)
    instances.push('Object')
  }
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
    else {
      const only = other[0] as string
      if (only.toLowerCase() !== only) message += 'an '
      message += only
    }
  }
  return `${message}. ${receivedText(actual)}`
}

/** The prototype of each ERR_* code, as Node makes one class per code: `constructor` is the base class, and `toString` writes the code. */
const prototypes = new Map<string, object>()

/** An ERR_* error as Node's `internal/errors` builds one. */
export function nodeError<E extends Error> (Base: new (message: string) => E, code: string, message: string): E & { code: string } {
  const error = new Base(message) as E & { code: string }
  let prototype = prototypes.get(code)
  if (prototype === undefined) {
    prototype = Object.create(Base.prototype as object, {
      constructor: { get: () => Base, configurable: true },
      toString: {
        value (this: Error & { code: string }) { return `${this.name} [${code}]: ${this.message}` },
        writable: true,
        configurable: true
      }
    }) as object
    prototypes.set(code, prototype)
  }
  Object.setPrototypeOf(error, prototype)
  error.code = code
  const header = `${error.name}: ${message}`
  if (typeof error.stack === 'string' && error.stack.startsWith(header)) error.stack = `${error.name} [${code}]: ${message}${error.stack.slice(header.length)}`
  return error
}

/** `ERR_INVALID_ARG_TYPE`: `expected` is a type name, a class name, or a list of them, as Node's own call gives it. */
export function invalidArgType (name: string, expected: string | readonly string[], actual: unknown): TypeError & { code: string } {
  return nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', invalidArgTypeMessage(name, expected, actual))
}

/** `ERR_OUT_OF_RANGE` for a number: `The value of "name" is out of range. It must be <range>. Received <value>`. */
export function outOfRange (name: string, range: string, input: number): RangeError & { code: string } {
  return nodeError(RangeError, 'ERR_OUT_OF_RANGE', outOfRangeError(name, range, input).message)
}

/** `ERR_UNHANDLED_ERROR`: what an 'error' event with no listener throws when its first argument is not an Error. */
export function unhandledError (shown: unknown): Error & { code: string } {
  return nodeError(Error, 'ERR_UNHANDLED_ERROR', shown === undefined ? 'Unhandled error.' : `Unhandled error. (${shown})`)
}

export function validateFunction (value: unknown, name: string): asserts value is (...args: never[]) => unknown {
  if (typeof value !== 'function') throw invalidArgType(name, 'Function', value)
}

export function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw invalidArgType(name, 'boolean', value)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'string', value)
}

/** A number at least `min` (a NaN is out of range whenever a bound is given). */
export function validateNumber (value: unknown, name: string, min?: number): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (min !== undefined && (value < min || Number.isNaN(value))) throw outOfRange(name, `>= ${min}`, value)
}

/** An integer from `min` to `max`. */
export function validateInteger (value: unknown, name: string, min: number = Number.MIN_SAFE_INTEGER, max: number = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

/** An object that is neither null nor an array. */
export function validateObject (value: unknown, name: string): asserts value is Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidArgType(name, 'Object', value)
}

/** `undefined`, or something with an `aborted` property: what Node accepts for a signal. */
export function validateAbortSignal (signal: unknown, name: string): asserts signal is AbortSignal | undefined {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) throw invalidArgType(name, 'AbortSignal', signal)
}

/** Node's AbortError: what a `signal` that fires makes a promise reject with. */
export class AbortError extends Error {
  declare code: string

  constructor (message = 'The operation was aborted', options: { cause?: unknown } | undefined = undefined) {
    if (options !== undefined && typeof options !== 'object') throw invalidArgType('options', 'Object', options)
    super(message, options)
    this.code = 'ABORT_ERR'
    this.name = 'AbortError'
  }
}

/** Whether `value` is a platform EventTarget, the one kind of target the page has. */
export function isEventTarget (value: unknown): value is EventTarget {
  return typeof EventTarget === 'function' && value instanceof EventTarget
}
