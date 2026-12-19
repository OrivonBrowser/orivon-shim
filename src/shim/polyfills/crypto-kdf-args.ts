// The argument checks of `crypto.hkdf`, `scrypt` and `argon2`: Node's validators (`validateInteger`, `validateUint32`,
// `getArrayBufferOrView` and the rest of lib/internal/validators and lib/internal/crypto/util) with the messages Node's
// errors carry, so that an app which branches on `error.code` or prints `error.message` sees what Node would give.
// The `Received ...` tail is Node's too, including what `util.inspect` makes of a string, a symbol or a bigint.

import { codedError } from '../node-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'

type Coded<E extends Error> = E & { code: string }

/** The names `ERR_INVALID_ARG_TYPE` writes as `of type <name>` where it writes the others as `an instance of <name>`. */
const PRIMITIVE_NAMES: ReadonlySet<string> = new Set(['string', 'function', 'number', 'object', 'Function', 'Object', 'boolean', 'bigint', 'symbol'])
const CLASS_NAME = /^([A-Z][a-z0-9]*)+$/

/** The quote `inspect` puts round a string: a single quote unless the text has one, then a double quote, then a backtick. */
function quoteOf (text: string): string {
  if (!text.includes("'")) return "'"
  if (!text.includes('"')) return '"'
  return !text.includes('`') && !text.includes('${') ? '`' : "'"
}

/** `inspect` of a string, as Node writes it: `\n` and the other control characters escaped, the quote of `quoteOf`. */
function quoteString (text: string): string {
  const quote = quoteOf(text)
  const escaped = text.replace(/[\x00-\x1f\x27\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, (char) => {
    switch (char) {
      case '\b': return '\\b'
      case '\t': return '\\t'
      case '\n': return '\\n'
      case '\f': return '\\f'
      case '\r': return '\\r'
      case '\\': return '\\\\'
      case "'": return quote === "'" ? "\\'" : char
    }
    const code = char.charCodeAt(0)
    return code >= 0xd800 && code <= 0xdfff ? `\\u${code.toString(16)}` : `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
  })
  return `${quote}${escaped}${quote}`
}

/** What Node writes after `Received` in an `ERR_INVALID_ARG_TYPE` message. */
function receivedOf (value: unknown): string {
  if (value === undefined || value === null) return String(value)
  if (typeof value === 'function') return `function ${value.name}`
  if (typeof value === 'object') {
    const made = (value as { constructor?: { name?: unknown } }).constructor
    if (made !== undefined && made !== null && 'name' in made) return `an instance of ${String(made.name)}`
    return Reflect.getPrototypeOf(value) === null ? `[Object: null prototype]${Reflect.ownKeys(value).length === 0 ? ' {}' : ''}` : 'an instance of Object'
  }
  let shown: string
  if (typeof value === 'string') {
    // Past 28 characters the text is cut to 25 and an ellipsis; a text with a single quote in what is left is written as JSON.
    const text = value.length > 28 ? `${value.slice(0, 25)}...` : value
    shown = text.includes("'") ? JSON.stringify(text) : `'${text}'`
  } else if (typeof value === 'bigint') shown = `${value}n`
  else if (Object.is(value, -0)) shown = '-0'
  else shown = String(value)
  return `type ${typeof value} (${shown})`
}

/** Node's `ERR_INVALID_ARG_TYPE` phrase for a list of type names: `of type string or an instance of Buffer, TypedArray, or DataView`. */
function expectedOf (names: readonly string[]): string {
  const types: string[] = []
  const instances: string[] = []
  for (const name of names) {
    if (PRIMITIVE_NAMES.has(name)) types.push(name.toLowerCase())
    else if (CLASS_NAME.test(name)) instances.push(name)
  }
  if (instances.length > 0) {
    const at = types.indexOf('object')
    if (at !== -1) {
      types.splice(at, 1)
      instances.push('Object')
    }
  }
  let phrase = ''
  if (types.length > 0) {
    if (types.length > 2) phrase += `one of type ${types.slice(0, -1).join(', ')}, or ${types[types.length - 1]}`
    else if (types.length === 2) phrase += `one of type ${types[0]} or ${types[1]}`
    else phrase += `of type ${types[0]}`
    if (instances.length > 0) phrase += ' or '
  }
  if (instances.length > 2) phrase += `an instance of ${instances.slice(0, -1).join(', ')}, or ${instances[instances.length - 1]}`
  else if (instances.length > 0) phrase += `an instance of ${instances.join(' or ')}`
  return phrase
}

/** `The "name" argument must be of type ...`: a name with a dot is a property of an options object, and Node says so. */
export function argTypeError (name: string, types: readonly string[], value: unknown): Coded<TypeError> {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be ${expectedOf(types)}. Received ${receivedOf(value)}`)
}

/** `1234567890123` as `1_234_567_890_123`, cut by the same loop as Node's, which also puts one inside `1e+21`. */
function withSeparators (digits: string): string {
  let out = ''
  let at = digits.length
  const start = digits.startsWith('-') ? 1 : 0
  for (; at >= start + 4; at -= 3) out = `_${digits.slice(at - 3, at)}${out}`
  return `${digits.slice(0, at)}${out}`
}

/** `The value of "name" is out of range. It must be <range>. Received n`. */
export function outOfRange (name: string, range: string, value: number): Coded<RangeError> {
  const received = Number.isInteger(value) && Math.abs(value) > 2 ** 32 ? withSeparators(String(value)) : Object.is(value, -0) ? '-0' : String(value)
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${received}`)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw argTypeError(name, ['string'], value)
}

export function validateFunction (value: unknown, name: string): asserts value is (...args: never[]) => unknown {
  if (typeof value !== 'function') throw argTypeError(name, ['Function'], value)
}

/** An object that is neither `null` nor an array nor a function. */
export function validateObject (value: unknown, name: string): asserts value is Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw argTypeError(name, ['Object'], value)
}

export function validateInteger (value: unknown, name: string, min: number = Number.MIN_SAFE_INTEGER, max: number = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (typeof value !== 'number') throw argTypeError(name, ['number'], value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

export function validateInt32 (value: unknown, name: string, min = -2147483648, max = 2147483647): asserts value is number {
  if (typeof value !== 'number') throw argTypeError(name, ['number'], value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

export function validateUint32 (value: unknown, name: string, positive = false): asserts value is number {
  if (typeof value !== 'number') throw argTypeError(name, ['number'], value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  const min = positive ? 1 : 0
  if (value < min || value > 4_294_967_295) throw outOfRange(name, `>= ${min} && <= 4294967295`, value)
}

/** `ERR_INVALID_ARG_VALUE`: the argument is of the right type and not one of the values. */
export function validateOneOf (value: string, name: string, allowed: readonly string[]): void {
  if (allowed.includes(value)) return
  let shown = quoteString(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  const kind = name.includes('.') ? 'property' : 'argument'
  throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${kind} '${name}' must be one of: ${allowed.map((each) => `'${each}'`).join(', ')}. Received ${shown}`)
}

/** `Option "N" cannot be used in combination with option "cost"`. */
export function incompatibleOptions (first: string, second: string): Coded<TypeError> {
  return codedError(TypeError, 'ERR_INCOMPATIBLE_OPTION_PAIR', `Option "${first}" cannot be used in combination with option "${second}"`)
}

const encoder = new TextEncoder()

/** The bytes of a string as UTF-8, a view's own window of its buffer, or a whole buffer: a copy, so a later write by the app changes nothing. */
function copyOfBytes (value: string | ArrayBuffer | SharedArrayBuffer | ArrayBufferView): Uint8Array<ArrayBuffer> {
  if (typeof value === 'string') return encoder.encode(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
  return new Uint8Array(value).slice()
}

/** Node's `getArrayBufferOrView(value, name)`: a string, an ArrayBuffer or a view, as bytes. */
export function bytesOf (value: unknown, name: string): Uint8Array<ArrayBuffer> {
  if (typeof value === 'string' || isAnyArrayBuffer(value) || ArrayBuffer.isView(value)) return copyOfBytes(value as string | ArrayBuffer | ArrayBufferView)
  throw argTypeError(name, ['string', 'ArrayBuffer', 'Buffer', 'TypedArray', 'DataView'], value)
}

/** Node's `validateByteSource(value, name)`, the check `hkdf` makes of its salt and info: the same values, worded in another order. */
export function byteSourceOf (value: unknown, name: string): Uint8Array<ArrayBuffer> {
  if (typeof value === 'string' || isAnyArrayBuffer(value) || ArrayBuffer.isView(value)) return copyOfBytes(value as string | ArrayBuffer | ArrayBufferView)
  throw argTypeError(name, ['string', 'ArrayBuffer', 'TypedArray', 'DataView', 'Buffer'], value)
}

/** A secret `KeyObject`, told by what it says of itself: `type` is `secret` and `export()` gives its bytes. */
function isSecretKeyObject (value: unknown): value is { export: () => ArrayBufferView } {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'secret' && typeof (value as { export?: unknown }).export === 'function'
}

/** The input key material of `hkdf`: what Node's `prepareKey` takes, a secret `KeyObject` as well as bytes. */
export function inputKeyOf (value: unknown): Uint8Array<ArrayBuffer> {
  if (isSecretKeyObject(value)) return copyOfBytes(value.export())
  if (typeof value === 'string' || isAnyArrayBuffer(value) || ArrayBuffer.isView(value)) return copyOfBytes(value as string | ArrayBuffer | ArrayBufferView)
  throw argTypeError('ikm', ['string', 'SecretKeyObject', 'ArrayBuffer', 'TypedArray', 'DataView', 'Buffer'], value)
}
