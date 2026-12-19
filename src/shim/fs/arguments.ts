// The checks Node makes of the arguments of `fs` calls before it does anything, worded as Node words them, for the
// calls that take options, a mode, a descriptor or a buffer: `readFile`, `appendFile`, `mkdir`, `mkdtemp`, `rm`,
// `rmdir`, `open`, `read` and `write`. Each function here is Node's own check of the same name (lib/internal/fs/utils.js,
// lib/internal/validators.js), measured against the Node running the tests (tests/arguments.test.ts). A leaf: it imports
// no other fs file, so core.ts, handle.ts and fs.ts can all share it.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { outOfRangeError, receivedText } from '../arg-errors.js'

const MAX_UINT32 = 4294967295
const MAX_INT32 = 2147483647

/** Node's words name a bare name an argument and a dotted one (`options.recursive`) a property. */
function kindOf (name: string): 'argument' | 'property' {
  return name.includes('.') ? 'property' : 'argument'
}

/** `The "name" argument must be <expected>. Received ...`, or `property` for a dotted name. */
export function invalidType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kindOf(name)} must be ${expected}. ${receivedText(value)}`)
}

/** A value as the second half of ERR_INVALID_ARG_VALUE shows it: a string quoted, anything else as it prints. */
function inspected (value: unknown): string {
  if (typeof value === 'string') return value.includes("'") && !value.includes('"') ? `"${value}"` : `'${value}'`
  if (ArrayBuffer.isView(value) && value.byteLength === 0) {
    // The one view an argument check shows is an empty one, which Node prints in its own forms (util.inspect).
    const kind = value.constructor?.name ?? 'Uint8Array'
    if (kind === 'Buffer') return '<Buffer >'
    if (kind === 'DataView') return 'DataView { byteLength: 0, byteOffset: 0, buffer: ArrayBuffer { [Uint8Contents]: <>, byteLength: 0 } }'
    return `${kind}(0) []`
  }
  if (typeof value === 'object' && value !== null) {
    try { return JSON.stringify(value) } catch { return String(value) }
  }
  return typeof value === 'bigint' ? `${String(value)}n` : String(value)
}

/** `The argument 'name' <reason>. Received <value>`: Node's ERR_INVALID_ARG_VALUE. */
export function invalidValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${kindOf(name)} '${name}' ${reason}. Received ${inspected(value)}`)
}

/** Node's `ERR_UNKNOWN_ENCODING`: what a read or write with `encoding: 'buffer'` ends in. */
export function unknownEncoding (encoding: string): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${encoding}`)
}

/** Node's AbortError for an aborted call, carrying the signal's reason as its cause. */
export function abortError (signal: { readonly reason?: unknown } | undefined): Error & { code: string } {
  const error = new Error('The operation was aborted', { cause: signal?.reason })
  error.name = 'AbortError'
  return Object.assign(error, { code: 'ABORT_ERR' })
}

export function validateInteger (value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${min} && <= ${max}`, value)
}

export function validateInt32 (value: unknown, name: string, min = -2147483648, max = MAX_INT32): asserts value is number {
  validateInteger(value, name, min, max)
}

export function validateUint32 (value: unknown, name: string): asserts value is number {
  validateInteger(value, name, 0, MAX_UINT32)
}

export function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw invalidType(name, 'of type boolean', value)
}

export function validateFunction (value: unknown, name: string): asserts value is (...args: never[]) => unknown {
  if (typeof value !== 'function') throw invalidType(name, 'of type function', value)
}

/** Node's `validateObject` without `null` and arrays, which it refuses unless asked to allow `null`. */
export function validateObject (value: unknown, name: string, allowNullable = false): void {
  if ((value === null && allowNullable) || (typeof value === 'object' && value !== null && !Array.isArray(value))) return
  throw invalidType(name, 'of type object', value)
}

export function validateAbortSignal (signal: unknown, name: string): void {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) {
    throw invalidType(name, 'an instance of AbortSignal', signal)
  }
}

/** Node's `parseFileMode`: a uint32, or a string of octal digits, `fallback` standing in for a missing one. */
export function parseFileMode (value: unknown, name: string, fallback?: number): number {
  let mode = value ?? fallback
  if (typeof mode === 'string') {
    if (!/^[0-7]+$/.test(mode)) throw invalidValue(name, mode, 'must be a 32-bit unsigned integer or an octal string')
    mode = Number.parseInt(mode, 8)
  }
  validateUint32(mode, name)
  return mode
}

/** Node's `getValidatedFd`: an int32 that is not negative (`-0` is `0`). */
export function validatedFd (fd: unknown, name = 'fd'): number {
  if (Object.is(fd, -0)) return 0
  validateInt32(fd, name, 0)
  return fd
}

/** An integer Node takes as a descriptor: any int32, as `isInt32` says. */
export function isDescriptor (value: unknown): value is number {
  return typeof value === 'number' && value === (value | 0)
}

/** A path argument's own check of a buffer: `Buffer`, a typed array or a `DataView`. */
export function validateBuffer (buffer: unknown, name = 'buffer'): asserts buffer is ArrayBufferView {
  if (!ArrayBuffer.isView(buffer)) throw invalidType(name, 'an instance of Buffer, TypedArray, or DataView', buffer)
}

/** The bytes a view covers, as one `Uint8Array` over the same memory (a `DataView` or an `Int32Array` is its bytes, not its elements). */
export function bytesOfView (view: ArrayBufferView): Uint8Array {
  return view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

/** Node's `assertEncoding`: any encoding `Buffer` knows (and `base64url`, which the page's `buffer` package lacks), or `buffer`, which a read or write then refuses as unknown. */
export function assertEncoding (encoding: unknown): void {
  if (encoding === 'buffer' || !encoding) return
  if (typeof encoding === 'string' && (Buffer.isEncoding(encoding) || encoding.toLowerCase() === 'base64url')) return
  throw invalidValue('encoding', encoding, 'is invalid encoding')
}

/** Node's `getOptions`: a missing options is `defaults`, a string is the encoding, an object stays as given; anything else is refused. */
export function getOptions<Options extends object> (options: unknown, defaults: Options): Options & { encoding?: string | null, signal?: AbortSignal } {
  if (options === undefined || options === null || typeof options === 'function') return defaults
  let given: Record<string, unknown>
  if (typeof options === 'string') given = { ...defaults, encoding: options }
  else if (typeof options === 'object') given = options as Record<string, unknown>
  else throw invalidType('options', 'one of type string or object', options)
  assertEncoding(given.encoding)
  if (given.signal !== undefined) validateAbortSignal(given.signal, 'options.signal')
  return given as Options
}

/** Whether a flag that opened a file lets it be read: `r`, or any with `+`; a number by its access mode. */
export function flagReads (flags: string | number): boolean {
  if (typeof flags === 'number') return (flags & 3) !== 1
  return flags.startsWith('r') || flags.includes('+')
}

/** `process.emitWarning`, once: a warning Node prints the first time a call is made in a way it is going to remove. */
export function warnedOnce (): (message: string, type?: string, code?: string) => void {
  let warned = false
  return (message, type, code) => {
    if (warned) return
    warned = true
    const emit = (globalThis as { process?: { emitWarning?: (message: string, type?: string, code?: string) => void } }).process?.emitWarning
    if (typeof emit === 'function') emit.call((globalThis as { process?: unknown }).process, message, type, code)
  }
}

/** `mkdir`'s options as Node reads them: a bare number or string is the mode, an object holds `recursive` and `mode`. */
export function mkdirOptions (options: unknown, promise = false): { readonly recursive: boolean, readonly mode: number } {
  if (promise) {
    const given = typeof options === 'number' || typeof options === 'string' ? { mode: options } : (options ?? {}) as { recursive?: unknown, mode?: unknown }
    const recursive = given.recursive ?? false
    validateBoolean(recursive, 'options.recursive')
    return { recursive, mode: parseFileMode(given.mode, 'mode', 0o777) }
  }
  let mode = 0o777
  let recursive = false
  if (typeof options === 'number' || typeof options === 'string') {
    mode = parseFileMode(options, 'mode')
  } else if (typeof options === 'object' && options !== null) {
    const given = options as { recursive?: unknown, mode?: unknown }
    if (given.recursive !== undefined) {
      validateBoolean(given.recursive, 'options.recursive')
      recursive = given.recursive
    }
    if (given.mode !== undefined) mode = parseFileMode(given.mode, 'options.mode')
  }
  return { recursive, mode }
}

export interface RemovalOptions { readonly recursive: boolean, readonly force: boolean, readonly maxRetries: number, readonly retryDelay: number }

/** Node's `validateRmdirOptions`, with `force` for `rm`: every field checked, the defaults of a missing one filled in. */
export function removalOptions (options: unknown, withForce: boolean): RemovalOptions {
  const defaults = { recursive: false, force: false, maxRetries: 0, retryDelay: 100 }
  if (options === undefined) return defaults
  validateObject(options, 'options')
  const merged = { ...defaults, ...(options as Partial<RemovalOptions>) }
  validateBoolean(merged.recursive, 'options.recursive')
  validateInt32(merged.retryDelay, 'options.retryDelay', 0)
  validateUint32(merged.maxRetries, 'options.maxRetries')
  if (withForce) validateBoolean(merged.force, 'options.force')
  return merged
}

/** Node's check of a `hex` string's length, the one encoding a write refuses for the data it is given. */
export function validateEncodingOfData (data: string, encoding: unknown): void {
  if (typeof encoding === 'string' && encoding.toLowerCase() === 'hex' && data.length % 2 !== 0) {
    throw invalidValue('encoding', encoding, `is invalid for data of length ${data.length}`)
  }
}
