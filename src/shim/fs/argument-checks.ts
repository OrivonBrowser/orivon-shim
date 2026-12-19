// The checks Node makes of an argument before it does anything, worded as Node words them: a path (`getValidatedPath`),
// an integer in a range (`validateInteger`) and a callback (`makeCallback`, named `cb`). The calls that follow their
// order (ownership.ts, truncate.ts, statfs.ts, hard-links.ts, disposable.ts, exists.ts) share them.

import { codedError } from '../node-errors.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { pathText, type PathLike } from './errors.js'

/** The largest user or group id Node accepts: `kMaxUserId`, 2^32 - 1. */
const MAX_OWNER = 0xffffffff

/** A Buffer as Node prints it in a message: `<Buffer 61 00 62>`. */
function bufferText (bytes: Uint8Array): string {
  return `<Buffer ${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}>`
}

/**
 * Node's `getValidatedPath(path, name)`: a string, a `Buffer` or a `file:` URL, with no null byte. `name` is how the
 * error calls the argument (`path`, `existingPath`, `newPath`, `prefix`). The argument comes back as it came, so a
 * later error quotes the path as the app wrote it.
 */
export function validatedPath (path: unknown, name = 'path'): PathLike {
  if (typeof path !== 'string' && !(path instanceof Uint8Array) && !(path instanceof URL)) {
    throw invalidArgType(name, 'of type string or an instance of Buffer or URL', path)
  }
  const text = pathText(path)
  if (text.includes('\0')) {
    const shown = typeof path === 'string' ? `'${path.replaceAll('\0', '\\x00')}'` : path instanceof Uint8Array ? bufferText(path) : `'${text.replaceAll('\0', '\\x00')}'`
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' must be a string, Uint8Array, or URL without null bytes. Received ${shown}`)
  }
  return path
}

/** Node's `validateInteger(value, name, min, max)`: a number, an integer, in the range. */
export function validatedInteger (value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${min} && <= ${max}`, value)
  return value
}

/** A user or group id: an integer from -1 (leave it as it is) up to 2^32 - 1. */
export function validatedOwner (value: unknown, name: 'uid' | 'gid'): number {
  return validatedInteger(value, name, -1, MAX_OWNER)
}

/** The callback of a call that takes one, which Node names `cb`; checked before anything else is. */
export function callbackArgument<Callback extends (...args: never[]) => void> (callback: unknown): Callback {
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  return callback as Callback
}
