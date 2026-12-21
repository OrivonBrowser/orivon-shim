// The errors and argument checks of Node's Buffer, worded as Node words them: ERR_INVALID_ARG_TYPE with its list of
// accepted types, ERR_OUT_OF_RANGE with the received value, ERR_BUFFER_OUT_OF_BOUNDS, ERR_UNKNOWN_ENCODING and the
// number validators `lib/buffer.js` runs before it touches a byte.

import { receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

/** What `kTypes` of Node's errors spell in lower case: the names that are types, where any other capitalised name is a class. */
const TYPE_NAMES = new Set(['string', 'function', 'number', 'object', 'Function', 'Object', 'boolean', 'bigint', 'symbol'])
const CLASS_NAME = /^([A-Z][a-z0-9]*)+$/

/** The `must be ...` part of an ERR_INVALID_ARG_TYPE message for one type name or a list of them, as Node folds it. */
function expectedText (expected: readonly string[]): string {
  const types: string[] = []
  const instances: string[] = []
  const other: string[] = []
  for (const name of expected) {
    if (TYPE_NAMES.has(name)) types.push(name.toLowerCase())
    else if (CLASS_NAME.test(name)) instances.push(name)
    else other.push(name)
  }
  if (instances.length > 0) {
    const at = types.indexOf('object')
    if (at !== -1) { types.splice(at, 1); instances.push('Object') }
  }
  let text = ''
  if (types.length > 0) {
    if (types.length > 2) text += `one of type ${types.slice(0, -1).join(', ')}, or ${types[types.length - 1]!}`
    else if (types.length === 2) text += `one of type ${types[0]!} or ${types[1]!}`
    else text += `of type ${types[0]!}`
    if (instances.length > 0 || other.length > 0) text += ' or '
  }
  if (instances.length > 0) {
    if (instances.length > 2) text += `an instance of ${instances.slice(0, -1).join(', ')}, or ${instances[instances.length - 1]!}`
    else text += `an instance of ${instances[0]!}${instances.length === 2 ? ` or ${instances[1]!}` : ''}`
    if (other.length > 0) text += ' or '
  }
  if (other.length > 0) {
    if (other.length > 2) text += `one of ${other.slice(0, -1).join(', ')}, or ${other[other.length - 1]!}`
    else if (other.length === 2) text += `one of ${other[0]!} or ${other[1]!}`
    else text += `${other[0]!.toLowerCase() !== other[0] ? 'an ' : ''}${other[0]!}`
  }
  return text
}

/** ERR_INVALID_ARG_TYPE: `The "name" argument must be ... Received ...`; a name ending in ` argument` stands for the whole phrase. */
export function invalidArgType (name: string, expected: string | readonly string[], actual: unknown): TypeError & { code: string } {
  const subject = name.endsWith(' argument') ? `The ${name} ` : `The "${name}" ${name.includes('.') ? 'property' : 'argument'} `
  const list = typeof expected === 'string' ? [expected] : expected
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `${subject}must be ${expectedText(list)}. ${receivedText(actual)}`)
}

/** A number or BigInt in an out-of-range message: groups of three digits beyond 2^32, `n` after a BigInt, `-0` for negative zero. */
function receivedNumber (input: unknown): string {
  const grouped = (digits: string): string => {
    const first = digits.startsWith('-') ? 1 : 0
    let out = ''
    let end = digits.length
    for (; end >= first + 4; end -= 3) out = `_${digits.slice(end - 3, end)}${out}`
    return `${digits.slice(0, end)}${out}`
  }
  if (typeof input === 'number' && Number.isInteger(input) && Math.abs(input) > 2 ** 32) return grouped(String(input))
  if (typeof input === 'bigint') return `${input > 2n ** 32n || input < -(2n ** 32n) ? grouped(String(input)) : String(input)}n`
  if (typeof input === 'number') return Object.is(input, -0) ? '-0' : String(input)
  return inspectLite(input)
}

/** ERR_OUT_OF_RANGE: `The value of "name" is out of range. It must be <range>. Received v`. */
export function outOfRange (name: string, range: string, input: unknown): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${receivedNumber(input)}`)
}

/** An ERR_OUT_OF_RANGE with no value to show: the native slice and write methods' `Index out of range`. */
export function indexOutOfRange (): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', 'Index out of range')
}

/** ERR_BUFFER_OUT_OF_BOUNDS, naming the argument when there is one. */
export function outOfBounds (name?: string): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', name === undefined ? 'Attempt to access memory outside buffer bounds' : `"${name}" is outside of buffer bounds`)
}

/** ERR_INVALID_BUFFER_SIZE, for swap16, swap32 and swap64. */
export function invalidBufferSize (multiple: string): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_INVALID_BUFFER_SIZE', `Buffer size must be a multiple of ${multiple}`)
}

/** ERR_UNKNOWN_ENCODING: `Unknown encoding: x`. */
export function unknownEncoding (encoding: unknown): TypeError & { code: string } {
  const shown = typeof encoding === 'object' && encoding !== null && hasBuiltInToString(encoding) ? inspectLite(encoding) : typeof encoding === 'symbol' ? encoding.toString() : typeof encoding === 'bigint' ? `${encoding}n` : Object.is(encoding, -0) ? '-0' : String(encoding)
  return codedError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${shown}`)
}

/** ERR_INVALID_ARG_VALUE: `The argument 'name' is invalid. Received v`, the value cut at 128 characters. */
export function invalidArgValue (name: string, value: unknown): TypeError & { code: string } {
  let shown = inspectLite(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' is invalid. Received ${shown}`)
}

/** A native method called on something that is not a buffer. */
export function notABuffer (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'argument must be a buffer')
}

/** A native write called with something that is not a string. */
export function notAString (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'argument must be a string')
}

/** True when `value` has no `toString` of its own and is an instance of a class the platform defines, so Node shows it with `inspect` rather than calling it. */
function hasBuiltInToString (value: object): boolean {
  if (Object.prototype.hasOwnProperty.call(value, 'toString')) return false
  let pointer: object | null = value
  while (pointer !== null && !Object.prototype.hasOwnProperty.call(pointer, 'constructor')) pointer = Object.getPrototypeOf(pointer) as object | null
  if (pointer === null) return true
  const ctor = Object.getOwnPropertyDescriptor(pointer, 'constructor')?.value as { name?: string } | undefined
  return typeof ctor === 'function' && typeof ctor.name === 'string' && Object.prototype.hasOwnProperty.call(globalThis, ctor.name)
}

/**
 * `util.inspect` for the few values an error here shows: a string in single quotes (double when it holds one),
 * a typed array in its bracket form, a buffer as `<Buffer ...>`, a primitive as its source text. Anything deeper is
 * the shape's name.
 */
export function inspectLite (value: unknown): string {
  if (typeof value === 'string') return quoted(value)
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'symbol') return value.toString()
  if (typeof value === 'function') return `[Function: ${value.name === '' ? '(anonymous)' : value.name}]`
  if (value === null || typeof value !== 'object') return Object.is(value, -0) ? '-0' : String(value)
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const view = value as unknown as ArrayLike<number | bigint>
    const name = value.constructor.name
    const items = Array.from({ length: Math.min(view.length, 100) }, (_, at) => (typeof view[at] === 'bigint' ? `${view[at] as bigint}n` : String(view[at])))
    const rest = view.length > 100 ? `, ... ${view.length - 100} more item${view.length - 100 > 1 ? 's' : ''}` : ''
    return name === 'Buffer' ? `<Buffer${items.length > 0 ? ' ' : ''}${items.slice(0, 50).map((item) => Number(item).toString(16).padStart(2, '0')).join(' ')}>` : `${name}(${view.length}) [${items.length > 0 ? ' ' : ''}${items.join(', ')}${rest}${items.length > 0 ? ' ' : ''}]`
  }
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[ ${value.map(inspectLite).join(', ')} ]`
  const name = (value as { constructor?: { name?: string } }).constructor?.name
  return name === undefined || name === 'Object' ? '{}' : `${name} {}`
}

/** What Node's `strEscape` replaces: control characters, the quote, the backslash, DEL to C1, and a surrogate with no partner. */
const ESCAPED = /[\x00-\x1f\x27\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** A string as `util.inspect` quotes it: single quotes, else double, else backticks, with the odd characters escaped. */
function quoted (value: string): string {
  let quote = "'"
  let escapeQuote = true
  if (value.includes("'")) {
    if (!value.includes('"')) { quote = '"'; escapeQuote = false } else if (!value.includes('`') && !value.includes('${')) { quote = '`'; escapeQuote = false }
  }
  const body = value.replace(ESCAPED, (char) => {
    const code = char.charCodeAt(0)
    if (char === "'") return escapeQuote ? "\\'" : char
    if (char === '\\') return '\\\\'
    if (code === 8) return '\\b'
    if (code === 9) return '\\t'
    if (code === 10) return '\\n'
    if (code === 12) return '\\f'
    if (code === 13) return '\\r'
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
    return `\\u${code.toString(16)}`
  })
  return `${quote}${body}${quote}`
}

// ---- the validators of internal/validators.js that Buffer runs ----

/** `validateNumber`: a number, and within `min` and `max` when they are given (NaN is out of any bound). */
export function validateNumber (value: unknown, name: string, min?: number, max?: number): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if ((min != null && value < min) || (max != null && value > max) || ((min != null || max != null) && Number.isNaN(value))) {
    throw outOfRange(name, `${min != null ? `>= ${min}` : ''}${min != null && max != null ? ' && ' : ''}${max != null ? `<= ${max}` : ''}`, value)
  }
}

/** `validateInteger`: an integer number within `min` and `max`, the safe-integer range by default. */
export function validateInteger (value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'string', value)
}

export function validateArray (value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw invalidArgType(name, 'Array', value)
}

export function validateBuffer (value: unknown, name = 'buffer'): asserts value is ArrayBufferView {
  if (!ArrayBuffer.isView(value)) throw invalidArgType(name, ['Buffer', 'TypedArray', 'DataView'], value)
}
