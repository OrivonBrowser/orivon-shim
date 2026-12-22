// `querystring` module target (module-map.ts): Node 24.11.1's lib/querystring.js, so the legacy
// application/x-www-form-urlencoded rules (repeated keys become arrays, '+' is a space, a malformed escape is kept rather
// than thrown, a separator may be longer than a character) are Node's own and not the platform's URLSearchParams. Node's
// primordials are written as the globals they name, its `Buffer` is this package's, and `internal/querystring` is
// `internal-querystring.ts`.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { Buffer } from './buffer.js'
import { encodeStr, isHexTable } from './internal-querystring.js'
import { nodeModule } from './module-proxy.js'
import { pinNames } from '../pin-names.js'

export type ParsedUrlQuery = Record<string, string | string[]>

interface ParseOptions { maxKeys?: number, decodeURIComponent?: (text: string) => string }
interface StringifyOptions { encodeURIComponent?: (text: string) => string }

/** The Buffer this package hands out, which is not the type of the platform's own. */
type ShimBuffer = InstanceType<typeof Buffer>

/** The value of a hex digit's character code, or -1: Node's `unhexTable`. */
function hexValue (code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x41 && code <= 0x46) return code - 0x37
  if (code >= 0x61 && code <= 0x66) return code - 0x57
  return -1
}

/**
 * Node's `querystring.unescapeBuffer`: percent-escapes decoded to bytes, `+` a space when `decodeSpaces`. A malformed escape
 * stays as its characters, and a character past U+00FF is cut to its low byte, as Node's own does.
 */
export function unescapeBuffer (s: string, decodeSpaces?: boolean): ShimBuffer {
  const out = Buffer.allocUnsafe(s.length)
  let index = 0
  let outIndex = 0
  const maxLength = s.length - 2
  // Whether some hex escape has been decoded: if none, the buffer is as long as the string.
  let hasHex = false
  while (index < s.length) {
    let currentChar = String.prototype.charCodeAt.call(s, index)
    if (currentChar === 43 /* '+' */ && decodeSpaces) {
      out[outIndex++] = 32
      index++
      continue
    }
    if (currentChar === 37 /* '%' */ && index < maxLength) {
      currentChar = String.prototype.charCodeAt.call(s, ++index)
      const hexHigh = hexValue(currentChar)
      if (!(hexHigh >= 0)) {
        out[outIndex++] = 37
        continue
      }
      const hexLow = hexValue(String.prototype.charCodeAt.call(s, ++index))
      if (!(hexLow >= 0)) {
        out[outIndex++] = 37
        index--
      } else {
        hasHex = true
        currentChar = hexHigh * 16 + hexLow
      }
    }
    out[outIndex++] = currentChar
    index++
  }
  return hasHex ? out.subarray(0, outIndex) as ShimBuffer : out
}

/** The decoder for the bytes `unescapeBuffer` makes: UTF-8, a byte sequence that is not UTF-8 shown as U+FFFD and a leading U+FEFF kept, as `Buffer.prototype.toString` shows them. */
let utf8Decoder: TextDecoder | undefined

/** `decodeURIComponent`, and for a malformed escape the bytes `unescapeBuffer` makes of it, read as UTF-8. */
function qsUnescape (s: string, decodeSpaces?: boolean): string {
  try {
    return decodeURIComponent(s)
  } catch {
    utf8Decoder ??= new TextDecoder('utf-8', { ignoreBOM: true })
    return utf8Decoder.decode(QueryString.unescapeBuffer(s, decodeSpaces))
  }
}

// These characters do not need escaping when generating query strings:
// ! - . _ ~
// ' ( ) *
// digits
// alpha (uppercase)
// alpha (lowercase)
const noEscape = new Int8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 0 - 15
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // 16 - 31
  0, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 1, 1, 0, // 32 - 47
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, // 48 - 63
  0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, // 64 - 79
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1, // 80 - 95
  0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, // 96 - 111
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 0 // 112 - 127
])

/** `querystring.escape()` replaces `encodeURIComponent()`: the same bytes, and a refusal of a surrogate with no partner that is Node's. */
function qsEscape (str: unknown): string {
  let text: string
  if (typeof str !== 'string') {
    if (typeof str === 'object') text = String(str)
    else text = (str as string) + ''
  } else {
    text = str
  }
  return encodeStr(text, noEscape)
}

function stringifyPrimitive (v: unknown): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return '' + v
  if (typeof v === 'bigint') return '' + v
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return ''
}

function encodeStringified (v: unknown, encode: (text: string) => string): string {
  if (typeof v === 'string') return v.length ? encode(v) : ''
  if (typeof v === 'number' && Number.isFinite(v)) {
    // Values >= 1e21 automatically switch to scientific notation which requires
    // escaping due to the inclusion of a '+' in the output
    return Math.abs(v) < 1e21 ? '' + v : encode('' + v)
  }
  if (typeof v === 'bigint') return '' + v
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return ''
}

function encodeStringifiedCustom (v: unknown, encode: (text: string) => string): string {
  return encode(stringifyPrimitive(v))
}

/** The `application/x-www-form-urlencoded` text of an object: each key and value, an array's values one after another. */
function stringify (obj?: unknown, sep?: string, eq?: string, options?: StringifyOptions): string {
  sep ||= '&'
  eq ||= '='

  let encode: (text: string) => string = QueryString.escape
  if (options && typeof options.encodeURIComponent === 'function') {
    encode = options.encodeURIComponent
  }
  const convert = encode === qsEscape ? encodeStringified : encodeStringifiedCustom

  if (obj !== null && typeof obj === 'object') {
    const keys = Object.keys(obj)
    const len = keys.length
    let fields = ''
    for (let i = 0; i < len; ++i) {
      const k = keys[i] as string
      const v = (obj as Record<string, unknown>)[k]
      let ks = convert(k, encode)
      ks += eq

      if (Array.isArray(v)) {
        const vlen = v.length
        if (vlen === 0) continue
        if (fields) fields += sep
        for (let j = 0; j < vlen; ++j) {
          if (j) fields += sep
          fields += ks
          fields += convert(v[j], encode)
        }
      } else {
        if (fields) fields += sep
        fields += ks
        fields += convert(v, encode)
      }
    }
    return fields
  }
  return ''
}

function charCodes (str: string): number[] {
  if (str.length === 0) return []
  if (str.length === 1) return [str.charCodeAt(0)]
  const ret = new Array<number>(str.length)
  for (let i = 0; i < str.length; ++i) ret[i] = str.charCodeAt(i)
  return ret
}
const defSepCodes = [38] // &
const defEqCodes = [61] // =

function addKeyVal (obj: ParsedUrlQuery, key: string, value: string, keyEncoded: boolean, valEncoded: boolean, decode: (text: string) => string): void {
  if (key.length > 0 && keyEncoded) key = decodeStr(key, decode)
  if (value.length > 0 && valEncoded) value = decodeStr(value, decode)

  const curValue = obj[key]
  if (curValue === undefined) {
    obj[key] = value
  } else if ((curValue as string[]).pop) {
    // A simple Array-specific property check is enough here to
    // distinguish from a string value and is faster and still safe
    // since we are generating all of the values being assigned.
    (curValue as string[])[curValue.length] = value
  } else {
    obj[key] = [curValue as string, value]
  }
}

/** Parses a key/value string: repeated keys gather in an array, `+` is a space, and at most `maxKeys` (1000 by default, 0 for no limit) pairs are read. */
function parse (qs?: string, sep?: string, eq?: string, options?: ParseOptions): ParsedUrlQuery {
  const obj = { __proto__: null } as unknown as ParsedUrlQuery

  if (typeof qs !== 'string' || qs.length === 0) {
    return obj
  }

  const sepCodes = (!sep ? defSepCodes : charCodes(String(sep)))
  const eqCodes = (!eq ? defEqCodes : charCodes(String(eq)))
  const sepLen = sepCodes.length
  const eqLen = eqCodes.length

  let pairs = 1000
  if (options && typeof options.maxKeys === 'number') {
    // -1 is used in place of a value like Infinity for meaning
    // "unlimited pairs" because of additional checks V8 (at least as of v5.4)
    // has to do when using variables that contain values like Infinity. Since
    // `pairs` is always decremented and checked explicitly for 0, -1 works
    // effectively the same as Infinity, while providing a significant
    // performance boost.
    pairs = (options.maxKeys > 0 ? options.maxKeys : -1)
  }

  let decode: (text: string) => string = QueryString.unescape
  if (options && typeof options.decodeURIComponent === 'function') {
    decode = options.decodeURIComponent
  }
  const customDecode = (decode !== qsUnescape)

  let lastPos = 0
  let sepIdx = 0
  let eqIdx = 0
  let key = ''
  let value = ''
  let keyEncoded = customDecode
  let valEncoded = customDecode
  const plusChar = (customDecode ? '%20' : ' ')
  let encodeCheck = 0
  for (let i = 0; i < qs.length; ++i) {
    const code = qs.charCodeAt(i)

    // Try matching key/value pair separator (e.g. '&')
    if (code === sepCodes[sepIdx]) {
      if (++sepIdx === sepLen) {
        // Key/value pair separator match!
        const end = i - sepIdx + 1
        if (eqIdx < eqLen) {
          // We didn't find the (entire) key/value separator
          if (lastPos < end) {
            // Treat the substring as part of the key instead of the value
            key += qs.slice(lastPos, end)
          } else if (key.length === 0) {
            // We saw an empty substring between separators
            if (--pairs === 0) return obj
            lastPos = i + 1
            sepIdx = eqIdx = 0
            continue
          }
        } else if (lastPos < end) {
          value += qs.slice(lastPos, end)
        }

        addKeyVal(obj, key, value, keyEncoded, valEncoded, decode)

        if (--pairs === 0) return obj
        keyEncoded = valEncoded = customDecode
        key = value = ''
        encodeCheck = 0
        lastPos = i + 1
        sepIdx = eqIdx = 0
      }
    } else {
      sepIdx = 0
      // Try matching key/value separator (e.g. '=') if we haven't already
      if (eqIdx < eqLen) {
        if (code === eqCodes[eqIdx]) {
          if (++eqIdx === eqLen) {
            // Key/value separator match!
            const end = i - eqIdx + 1
            if (lastPos < end) key += qs.slice(lastPos, end)
            encodeCheck = 0
            lastPos = i + 1
          }
          continue
        } else {
          eqIdx = 0
          if (!keyEncoded) {
            // Try to match an (valid) encoded byte once to minimize unnecessary
            // calls to string decoding functions
            if (code === 37/* % */) {
              encodeCheck = 1
              continue
            } else if (encodeCheck > 0) {
              if (isHexTable[code] === 1) {
                if (++encodeCheck === 3) keyEncoded = true
                continue
              } else {
                encodeCheck = 0
              }
            }
          }
        }
        if (code === 43/* + */) {
          if (lastPos < i) key += qs.slice(lastPos, i)
          key += plusChar
          lastPos = i + 1
          continue
        }
      }
      if (code === 43/* + */) {
        if (lastPos < i) value += qs.slice(lastPos, i)
        value += plusChar
        lastPos = i + 1
      } else if (!valEncoded) {
        // Try to match an (valid) encoded byte (once) to minimize unnecessary
        // calls to string decoding functions
        if (code === 37/* % */) {
          encodeCheck = 1
        } else if (encodeCheck > 0) {
          if (isHexTable[code] === 1) {
            if (++encodeCheck === 3) valEncoded = true
          } else {
            encodeCheck = 0
          }
        }
      }
    }
  }

  // Deal with any leftover key or value data
  if (lastPos < qs.length) {
    if (eqIdx < eqLen) key += qs.slice(lastPos)
    else if (sepIdx < sepLen) value += qs.slice(lastPos)
  } else if (eqIdx === 0 && key.length === 0) {
    // We ended on an empty substring
    return obj
  }

  addKeyVal(obj, key, value, keyEncoded, valEncoded, decode)

  return obj
}

/** Runs the decoder, and when it throws, decodes the text as `unescape` does, with `+` a space. */
function decodeStr (s: string, decoder: (text: string) => string): string {
  try {
    return decoder(s)
  } catch {
    return (QueryString.unescape as (text: string, decodeSpaces?: boolean) => string)(s, true)
  }
}

export { qsEscape as escape, qsUnescape as unescape, parse, parse as decode, stringify, stringify as encode }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/querystring.js'

// `parse`, `stringify` and `decodeStr` read `escape` and `unescape` from this object, so an app that assigns its own
// replacement to the module's `escape` or `unescape` changes what they use, as it does in Node.
const QueryString = nodeModule('querystring', {
  unescapeBuffer,
  // `unescape()` is a JS global, so a different local name
  unescape: qsUnescape,

  // `escape()` is a JS global, so a different local name
  escape: qsEscape,

  stringify,
  encode: stringify,

  parse,
  decode: parse
})

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(QueryString, {
  decode: 'parse',
  encode: 'stringify',
  escape: 'qsEscape',
  parse: 'parse',
  stringify: 'stringify',
  unescape: 'qsUnescape',
  unescapeBuffer: 'unescapeBuffer'
})
