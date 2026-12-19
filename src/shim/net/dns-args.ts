// The argument errors of `dns` that arg-errors.ts has no builder for: ERR_INVALID_ARG_VALUE, worded as Node words it
// (`The argument 'dnsOrder' must be one of: 'verbatim', 'ipv4first', 'ipv6first'. Received 'x'`).

import { codedError } from '../node-errors.js'

/** A string as Node's `inspect` prints it: single quotes, or double (then backticks) when the text holds one. */
function quoted (text: string): string {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
  if (!text.includes("'")) return `'${escaped}'`
  if (!text.includes('"')) return `"${escaped}"`
  if (!text.includes('`') && !text.includes('${')) return `\`${escaped}\``
  return `'${escaped.replace(/'/g, "\\'")}'`
}

/**
 * `inspect(value)` for the `Received` tail of a message: exact for a primitive, a function and an empty object or
 * array, and one level deep for the rest (`{ a: 1 }`, `[ 1, 2 ]`, with `[Object]` and `[Array]` below that).
 */
export function inspected (value: unknown, depth = 0): string {
  if (typeof value === 'string') return quoted(value)
  if (typeof value === 'bigint') return `${String(value)}n`
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  if (typeof value === 'function') {
    if (/^class\b/.test(Function.prototype.toString.call(value))) return `[class ${value.name === '' ? '(anonymous)' : value.name}]`
    return value.name === '' ? '[Function (anonymous)]' : `[Function: ${value.name}]`
  }
  if (typeof value !== 'object' || value === null) return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return depth > 0 ? '[Array]' : `[ ${value.map((item) => inspected(item, depth + 1)).join(', ')} ]`
  }
  const keys = Object.keys(value)
  if (keys.length === 0) return '{}'
  if (depth > 0) return '[Object]'
  return `{ ${keys.map((key) => `${key}: ${inspected((value as Record<string, unknown>)[key], depth + 1)}`).join(', ')} }`
}

/** `The argument 'name' <reason>. Received ...`; a name with a dot in it is a property (`options.order`). */
export function invalidArgValue (name: string, reason: string, value: unknown): TypeError & { code: string } {
  const shown = inspected(value)
  const tail = shown.length > 128 ? `${shown.slice(0, 128)}...` : shown
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${tail}`)
}

/** Node's validateOneOf for a string choice. */
export function validateOneOf<T extends string> (value: unknown, name: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw invalidArgValue(name, `must be one of: ${allowed.map((each) => `'${each}'`).join(', ')}`, value)
  return value as T
}
