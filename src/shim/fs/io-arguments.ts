// What `fs.read`, `fs.readSync`, `fs.write` and `fs.writeSync` make of the arguments they are given: every form Node 24
// takes (the positional one, an options object in place of `offset`, `length` and `position`, the buffer left out, a string
// to write), the defaults of each, and the checks in Node's own order and words (lib/fs.js). The calls themselves are in
// handle.ts; this file holds only the reading of the arguments, so the callback and the synchronous forms cannot read them
// differently. A leaf over arguments.ts: it knows no descriptor.

import { Buffer } from 'buffer'
import { encode } from '../encoding.js'
import { outOfRangeError } from '../arg-errors.js'
import {
  bytesOfView, invalidType, invalidValue, validatedFd, validateBuffer, validateEncodingOfData, validateFunction, validateInt32, validateInteger,
  validateObject
} from './arguments.js'

/** Where a read starts when the position is beyond what a number holds exactly: past the end of every file there is. */
export const PAST_EVERY_FILE = 'past every file'

export type ReadPosition = number | null | typeof PAST_EVERY_FILE

export interface ReadArguments {
  readonly fd: number
  /** The buffer as the caller gave it (or the one made for it): what the callback hears back. */
  readonly buffer: ArrayBufferView
  /** The bytes of `buffer`, to read into at `offset` for `length`. */
  readonly bytes: Uint8Array
  readonly offset: number
  /** 0 when there is nothing to read: the call answers 0 and asks nobody. */
  readonly length: number
  readonly position: ReadPosition
  readonly callback: ((...args: never[]) => unknown) | undefined
}

/** Node's `validateOffsetLengthRead`. */
export function validateOffsetLengthRead (offset: number, length: number, bufferLength: number): void {
  if (offset < 0) throw outOfRangeError('offset', '>= 0', offset)
  if (length < 0) throw outOfRangeError('length', '>= 0', length)
  if (offset + length > bufferLength) throw outOfRangeError('length', `<= ${bufferLength - offset}`, length)
}

/** Node's `validateOffsetLengthWrite`. */
export function validateOffsetLengthWrite (offset: number, length: number, byteLength: number): void {
  if (offset > byteLength) throw outOfRangeError('offset', `<= ${byteLength}`, offset)
  if (length > byteLength - offset) throw outOfRangeError('length', `<= ${byteLength - offset}`, length)
  if (length < 0) throw outOfRangeError('length', '>= 0', length)
  validateInt32(length, 'length', 0)
}

const MAX_BIGINT_POSITION = 2n ** 63n - 1n

/** A bigint as Node's out-of-range message prints it: digits grouped by `_` beyond 2^32, then `n`. */
function bigintText (value: bigint): string {
  const digits = String(value)
  const wide = value > 2n ** 32n || value < -(2n ** 32n)
  return `${wide ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, '_') : digits}n`
}

/** Node's `validatePosition`, answered as the position a read asks the file for: `null` for "where the descriptor is" (`-1`, or none given). */
export function readPosition (position: unknown, length: number): ReadPosition {
  if (position === undefined || position === null) return null
  if (typeof position === 'number') {
    validateInteger(position, 'position', -1)
    return position === -1 ? null : position
  }
  if (typeof position === 'bigint') {
    const largest = MAX_BIGINT_POSITION - BigInt(length)
    if (!(position >= -1n && position <= largest)) {
      throw Object.assign(new RangeError(`The value of "position" is out of range. It must be >= -1 && <= ${largest}. Received ${bigintText(position)}`), { code: 'ERR_OUT_OF_RANGE' })
    }
    if (position === -1n) return null
    return position <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(position) : PAST_EVERY_FILE
  }
  throw invalidType('position', 'of type bigint or integer', position)
}

interface ReadOptionsObject { offset?: unknown, length?: unknown, position?: unknown, buffer?: unknown }

/** The fields of an options object, each as the destructuring default of Node's code finds it: an absent field is `undefined`. */
export function fieldsOf (options: unknown): ReadOptionsObject {
  return (options ?? {}) as ReadOptionsObject
}

/** The 16 KiB buffer `fs.read` makes for a call that gave none. */
export function defaultBuffer (): ArrayBufferView {
  return Buffer.alloc(16384)
}

function finishRead (fd: number, buffer: unknown, rawOffset: unknown, rawLength: unknown, rawPosition: unknown, callback: unknown, forCallback: boolean): ReadArguments {
  validateBuffer(buffer)
  if (forCallback) validateFunction(callback, 'cb')
  let offset = 0
  if (rawOffset !== undefined && rawOffset !== null) {
    validateInteger(rawOffset, 'offset', 0)
    offset = rawOffset
  }
  const length = (rawLength as number) | 0
  const bytes = bytesOfView(buffer)
  const done = (position: ReadPosition, count: number): ReadArguments => ({
    fd, buffer, bytes, offset, length: count, position, callback: callback as ReadArguments['callback']
  })
  if (length === 0) return done(null, 0)
  if (buffer.byteLength === 0) throw invalidValue('buffer', buffer, 'is empty and cannot be written')
  validateOffsetLengthRead(offset, length, buffer.byteLength)
  return done(readPosition(rawPosition, length), length)
}

/**
 * `fs.read(fd, buffer, offset, length, position, callback)` and `fs.readSync(fd, buffer, offset, length, position)`, as Node
 * reads the arguments by how many it was given: `(fd, buffer, options, callback)`, `(fd, options, callback)` and
 * `(fd, callback)` (a 16 KiB buffer is made) for the callback form, `(fd, buffer, options)` and `(fd, buffer)` for both.
 * `args` is the whole argument list, descriptor first, so its length is Node's `arguments.length`.
 */
export function readArguments (args: readonly unknown[], forCallback: boolean): ReadArguments {
  const fd = validatedFd(args[0])
  let buffer = args[1]
  let offset = args[2]
  let length = args[3]
  let position = args[4]
  let callback = args[5]
  if (!forCallback) {
    validateBuffer(buffer)
    if (args.length <= 3 || typeof offset === 'object') {
      if (offset !== undefined) validateObject(offset, 'options', true)
      const given = fieldsOf(offset)
      offset = given.offset
      length = given.length ?? (buffer as ArrayBufferView).byteLength - ((given.offset as number | undefined) ?? 0)
      position = given.position
    }
    return finishRead(fd, buffer, offset, length, position, undefined, false)
  }
  if (args.length <= 4) {
    let params: unknown = null
    if (args.length === 4) {
      validateObject(offset, 'options', true)
      callback = length
      params = offset
    } else if (args.length === 3) {
      if (!ArrayBuffer.isView(buffer)) {
        params = buffer
        // Node's destructuring default: only a buffer that is `undefined` is made.
        buffer = fieldsOf(params).buffer === undefined ? defaultBuffer() : fieldsOf(params).buffer
      }
      callback = offset
    } else {
      callback = buffer
      buffer = defaultBuffer()
    }
    if (params !== undefined) validateObject(params, 'options', true)
    const given = fieldsOf(params)
    offset = given.offset
    length = given.length ?? ((buffer as ArrayBufferView | undefined)?.byteLength ?? Number.NaN) - ((given.offset as number | undefined) ?? 0)
    position = given.position
  }
  return finishRead(fd, buffer, offset, length, position, callback, true)
}

export interface WriteArguments {
  readonly fd: number
  /** What the caller gave: the buffer, or the string, which the callback hears back. */
  readonly given: ArrayBufferView | string
  readonly bytes: Uint8Array
  readonly offset: number
  readonly length: number
  /** A file position, or `null` for where the descriptor is. */
  readonly position: number | null
  readonly callback: ((...args: never[]) => unknown) | undefined
}

/** The position of a string write: a number is a position, anything else the descriptor's own. */
function numberOrNull (value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

/**
 * `fs.write(fd, buffer[, offset[, length[, position]]], callback)`, `fs.write(fd, buffer, options, callback)`,
 * `fs.write(fd, string[, position[, encoding]], callback)` and the synchronous `fs.writeSync` of the same, read as Node reads
 * them by what each argument turns out to be. `args` is the whole argument list, descriptor first.
 */
export function writeArguments (args: readonly unknown[], forCallback: boolean): WriteArguments {
  const fd = validatedFd(args[0])
  const buffer = args[1]
  const offsetOrOptions = args[2]
  let offset: unknown = offsetOrOptions
  let length: unknown = args[3]
  let position: unknown = args[4]
  let callback: unknown = args[5]
  if (ArrayBuffer.isView(buffer)) {
    if (forCallback) {
      callback ||= position || length || offset
      validateFunction(callback, 'cb')
    }
    if (typeof offset === 'object') {
      const given = fieldsOf(offsetOrOptions)
      offset = given.offset ?? 0
      length = given.length ?? buffer.byteLength - (offset as number)
      position = given.position ?? null
    }
    if (!forCallback && position === undefined) position = null
    if (offset === undefined || offset === null || (forCallback && typeof offset === 'function')) offset = 0
    else validateInteger(offset, 'offset', 0)
    if (typeof length !== 'number') length = buffer.byteLength - (offset as number)
    validateOffsetLengthWrite(offset as number, length as number, buffer.byteLength)
    return {
      fd, given: buffer, bytes: bytesOfView(buffer), offset: offset as number, length: length as number,
      position: numberOrNull(position), callback: callback as WriteArguments['callback']
    }
  }
  if (typeof buffer !== 'string') throw invalidType('buffer', 'of type string or an instance of Buffer, TypedArray, or DataView', buffer)
  let encoding: unknown
  if (forCallback) {
    if (typeof position !== 'function') {
      if (typeof offset === 'function') {
        position = offset
        offset = null
      } else {
        position = length
      }
      length = 'utf8'
    }
    encoding = length
    callback = position
    validateEncodingOfData(buffer, encoding)
    validateFunction(callback, 'cb')
  } else {
    encoding = length
    validateEncodingOfData(buffer, encoding)
  }
  const bytes = encode(buffer, typeof encoding === 'string' ? encoding : undefined)
  return {
    fd, given: buffer, bytes, offset: 0, length: bytes.length, position: numberOrNull(offset), callback: callback as WriteArguments['callback']
  }
}
