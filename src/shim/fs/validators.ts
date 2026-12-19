// The checks Node makes of an argument before it does anything (`internal/validators`, `getValidatedPath`), worded as
// Node words them, for the calls that follow their order (watch-file.ts, blob.ts, utf8-stream.ts). Node names an
// argument `"x" argument` and an option `"options.x" property`: a name with a dot is a property.

import { codedError } from '../node-errors.js'
import { outOfRangeError, receivedText } from '../arg-errors.js'
import { pathText, type PathLike } from './errors.js'

function wrongType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be ${expected}. ${receivedText(value)}`)
}

/** A value as Node prints it in an `Received ...` tail of ERR_INVALID_ARG_VALUE: a string quoted, a number as it is, a Buffer as its bytes. */
function shown (value: unknown): string {
  if (typeof value === 'string') return `'${value.replaceAll('\0', '\\x00')}'`
  if (value instanceof Uint8Array) return `<Buffer ${[...value].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}>`
  return String(value)
}

/** `ERR_INVALID_ARG_VALUE`: `The argument 'name' <reason>. Received ...`, a property where the name has a dot. */
export function invalidValue<C extends new (message: string) => Error> (Ctor: C, name: string, reason: string, value: unknown): InstanceType<C> & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(Ctor, 'ERR_INVALID_ARG_VALUE', `The ${kind} '${name}' ${reason}. Received ${shown(value)}`)
}

/**
 * Node's `getValidatedPath(path, name)`: a string, a `Buffer` or a `file:` URL, with no null byte. The argument comes
 * back as it came, so a later error quotes the path as the app wrote it.
 */
export function validatedPath (path: unknown, name = 'path'): PathLike {
  if (typeof path !== 'string' && !(path instanceof Uint8Array) && !(path instanceof URL)) {
    throw wrongType(name, 'of type string or an instance of Buffer or URL', path)
  }
  if (pathText(path).includes('\0')) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' must be a string, Uint8Array, or URL without null bytes. Received ${shown(path instanceof URL ? pathText(path) : path)}`)
  }
  return path
}

export function validateFunction (value: unknown, name: string): void {
  if (typeof value !== 'function') throw wrongType(name, 'of type function', value)
}

export function validateString (value: unknown, name: string): void {
  if (typeof value !== 'string') throw wrongType(name, 'of type string', value)
}

export function validateBoolean (value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw wrongType(name, 'of type boolean', value)
}

/** An object that is neither `null` nor an array (Node's `validateObject` with no flags). */
export function validateObject (value: unknown, name: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrongType(name, 'of type object', value)
}

/** An unsigned 32-bit integer: a number, whole, from 0 to 4294967295. */
export function validateUint32 (value: unknown, name: string): void {
  if (typeof value !== 'number') throw wrongType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < 0 || value > 0xffffffff) throw outOfRangeError(name, '>= 0 && <= 4294967295', value)
}

export function validateOneOf (value: unknown, name: string, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) {
    throw invalidValue(TypeError, name, `must be one of: ${allowed.map((one) => `'${one}'`).join(', ')}`, value)
  }
}
