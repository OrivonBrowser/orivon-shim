// The argument checks the `events` statics make, worded as Node words them (ERR_INVALID_ARG_TYPE, ERR_OUT_OF_RANGE):
// a dotted name (`options.signal`) is a property of an argument, a bare one is an argument.

import { receivedText, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

/** `The "name" argument must be <expected>. Received ...`, or `property` for a dotted name. */
export function invalidType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be ${expected}. ${receivedText(value)}`)
}

/** The message of an argument that has to be an emitter or a target. */
export function invalidEmitter (name: string, value: unknown): TypeError & { code: string } {
  return invalidType(name, 'an instance of EventEmitter or EventTarget', value)
}

export function validateBoolean (value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw invalidType(name, 'of type boolean', value)
}

export function validateFunction (value: unknown, name: string): void {
  if (typeof value !== 'function') throw invalidType(name, 'of type function', value)
}

export function validateString (value: unknown, name: string): void {
  if (typeof value !== 'string') throw invalidType(name, 'of type string', value)
}

/** A plain object: not null, not an array, not a function. */
export function validateObject (value: unknown, name: string): void {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidType(name, 'of type object', value)
}

/** A number of at least `min`; NaN is out of range, as it is in Node. */
export function validateNumber (value: unknown, name: string, min: number): void {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (value < min || Number.isNaN(value)) throw outOfRangeError(name, `>= ${min}`, value)
}

/** An integer from `min` to `max`. */
export function validateInteger (value: unknown, name: string, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${min} && <= ${max}`, value)
}

/** An absent signal passes; anything else must look like one (an object with an `aborted`). */
export function validateAbortSignal (signal: unknown, name: string): void {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) {
    throw invalidType(name, 'an instance of AbortSignal', signal)
  }
}

/** Whether `value` is a platform EventTarget, the one kind of target the page has. */
export function isEventTarget (value: unknown): value is EventTarget {
  return typeof EventTarget === 'function' && value instanceof EventTarget
}
