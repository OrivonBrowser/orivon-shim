// Node 24.11.1's `util.MIMEType` and `util.MIMEParams` (lib/internal/mime.js): a MIME type parsed by the WHATWG MIME
// Sniffing rules, with `type`, `subtype`, `essence` and a `params` collection that parses lazily, the first time it is
// read. Node's primordials are written as the methods they call, and its internal error as this module's own.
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

import { codedError } from '../node-errors.js'

/** `The MIME syntax for a <production> in "<text>" is invalid`, with ` at <index>` when the rule found the character. */
function invalidMimeSyntax (production: string, text: string, invalidIndex: number): TypeError & { code: string } {
  const at = invalidIndex !== -1 ? ` at ${invalidIndex}` : ''
  return codedError(TypeError, 'ERR_INVALID_MIME_SYNTAX', `The MIME syntax for a ${production} in "${text}" is invalid${at}`)
}

const NOT_HTTP_TOKEN_CODE_POINT = /[^!#$%&'*+\-.^_`|~A-Za-z0-9]/g
const NOT_HTTP_QUOTED_STRING_CODE_POINT = /[^\t\u0020-~\u0080-\u00FF]/g

const END_BEGINNING_WHITESPACE = /[^\r\n\t ]|$/

/**
 * The index where the HTTP whitespace (`\r`, `\n`, `\t`, space) that ends `text` begins, or `text.length` when it ends in none.
 * Read back from the end: a pattern `/[\r\n\t ]*$/` run from every start position takes time quadratic in a run of whitespace.
 */
function startOfEndingWhitespace (text: string): number {
  let index = text.length
  while (index > 0) {
    const code = text.charCodeAt(index - 1)
    if (code !== 0x20 && code !== 0x09 && code !== 0x0A && code !== 0x0D) break
    index--
  }
  return index
}

function toASCIILower (str: string): string {
  let result = ''
  for (let i = 0; i < str.length; i++) {
    const char = str[i]!

    result += char >= 'A' && char <= 'Z' ? char.toLowerCase() : char
  }
  return result
}

const SOLIDUS = '/'
const SEMICOLON = ';'

function parseTypeAndSubtype (str: string): [type: string, subtype: string, position: number] {
  // Skip only HTTP whitespace from start
  let position = str.search(END_BEGINNING_WHITESPACE)
  // read until '/'
  const typeEnd = str.indexOf(SOLIDUS, position)
  const trimmedType = typeEnd === -1 ? str.slice(position) : str.slice(position, typeEnd)
  const invalidTypeIndex = trimmedType.search(NOT_HTTP_TOKEN_CODE_POINT)
  if (trimmedType === '' || invalidTypeIndex !== -1 || typeEnd === -1) {
    throw invalidMimeSyntax('type', str, invalidTypeIndex)
  }
  // skip type and '/'
  position = typeEnd + 1
  const type = toASCIILower(trimmedType)
  // read until ';'
  const subtypeEnd = str.indexOf(SEMICOLON, position)
  const rawSubtype = subtypeEnd === -1 ? str.slice(position) : str.slice(position, subtypeEnd)
  position += rawSubtype.length
  if (subtypeEnd !== -1) {
    // skip ';'
    position += 1
  }
  const trimmedSubtype = rawSubtype.slice(0, startOfEndingWhitespace(rawSubtype))
  const invalidSubtypeIndex = trimmedSubtype.search(NOT_HTTP_TOKEN_CODE_POINT)
  if (trimmedSubtype === '' || invalidSubtypeIndex !== -1) {
    throw invalidMimeSyntax('subtype', str, invalidSubtypeIndex)
  }
  const subtype = toASCIILower(trimmedSubtype)
  return [type, subtype, position]
}

const EQUALS_SEMICOLON_OR_END = /[;=]|$/
const QUOTED_VALUE_PATTERN = /^(?:([\\]$)|[\\][\s\S]|[^"])*(?:(")|$)/u

function removeBackslashes (str: string): string {
  let ret = ''
  // We stop at str.length - 1 because we want to look ahead one character.
  let i
  for (i = 0; i < str.length - 1; i++) {
    const c = str[i]
    if (c === '\\') {
      i++
      ret += str[i]
    } else {
      ret += c
    }
  }
  // We add the last character if we didn't skip to it.
  if (i === str.length - 1) {
    ret += str[i]
  }
  return ret
}

function escapeQuoteOrSolidus (str: string): string {
  let result = ''
  for (let i = 0; i < str.length; i++) {
    const char = str[i]
    result += (char === '"' || char === '\\') ? `\\${char}` : char
  }
  return result
}

const encode = (value: string): string => {
  if (value.length === 0) return '""'
  const encode = value.search(NOT_HTTP_TOKEN_CODE_POINT) !== -1
  if (!encode) return value
  const escaped = escapeQuoteOrSolidus(value)
  return `"${escaped}"`
}

// Both are defined onto the prototypes below, as Node defines them: the iterator is `entries`, and `toJSON` is `toString`.
export interface MIMEParams {
  [Symbol.iterator] (): Generator<[string, string]>
  toJSON (): string
}
export interface MIMEType {
  toJSON (): string
}

/** The parameters of a MIME type, in the order they were set (`;charset=utf-8` is `charset` -> `utf-8`). */
export class MIMEParams {
  #data = new Map<string, string>()
  // We set the flag the MIMEParams instance as processed on initialization
  // to defer the parsing of a potentially large string.
  #processed = true
  #string: string | null = null

  /**
   * Used to instantiate a MIMEParams object within the MIMEType class and
   * to allow it to be parsed lazily. It makes the instance with `new this()`, called on `MIMEParams`: a class that names
   * itself in its body is renamed by a bundler that keeps no names (`_MIMEParams`).
   */
  static instantiateMimeParams (this: new () => MIMEParams, str: string): MIMEParams {
    const instance = new this()
    instance.#string = str
    instance.#processed = false
    return instance
  }

  delete (name: unknown): void {
    this.#parse()
    this.#data.delete(name as string)
  }

  get (name: unknown): string | null {
    this.#parse()
    const data = this.#data
    if (data.has(name as string)) {
      return data.get(name as string)!
    }
    return null
  }

  has (name: unknown): boolean {
    this.#parse()
    return this.#data.has(name as string)
  }

  set (name: unknown, value: unknown): void {
    this.#parse()
    const data = this.#data
    const nameText = `${name}`
    const valueText = `${value}`
    const invalidNameIndex = nameText.search(NOT_HTTP_TOKEN_CODE_POINT)
    if (nameText.length === 0 || invalidNameIndex !== -1) {
      throw invalidMimeSyntax('parameter name', nameText, invalidNameIndex)
    }
    const invalidValueIndex = valueText.search(NOT_HTTP_QUOTED_STRING_CODE_POINT)
    if (invalidValueIndex !== -1) {
      throw invalidMimeSyntax('parameter value', valueText, invalidValueIndex)
    }
    data.set(nameText, valueText)
  }

  * entries (): Generator<[string, string]> {
    this.#parse()
    yield * this.#data.entries()
  }

  * keys (): Generator<string> {
    this.#parse()
    yield * this.#data.keys()
  }

  * values (): Generator<string> {
    this.#parse()
    yield * this.#data.values()
  }

  toString (): string {
    this.#parse()
    let ret = ''
    for (const { 0: key, 1: value } of this.#data) {
      const encoded = encode(value)
      // Ensure they are separated
      if (ret.length) ret += ';'
      ret += `${key}=${encoded}`
    }
    return ret
  }

  // Used to act as a friendly class to stringifying stuff
  // not meant to be exposed to users, could inject invalid values
  #parse (): void {
    if (this.#processed) return // already parsed
    const paramsMap = this.#data
    let position = 0
    const str = this.#string!
    const endOfSource = startOfEndingWhitespace(str.slice(position)) + position
    while (position < endOfSource) {
      // Skip any whitespace before parameter
      position += str.slice(position).search(END_BEGINNING_WHITESPACE)
      // Read until ';' or '='
      const afterParameterName = str.slice(position).search(EQUALS_SEMICOLON_OR_END) + position
      const parameterString = toASCIILower(str.slice(position, afterParameterName))
      position = afterParameterName
      // If we found a terminating character
      if (position < endOfSource) {
        // Safe to use because we never do special actions for surrogate pairs
        const char = str.charAt(position)
        // Skip the terminating character
        position += 1
        // Ignore parameters without values
        if (char === ';') {
          continue
        }
      }
      // If we are at end of the string, it cannot have a value
      if (position >= endOfSource) break
      // Safe to use because we never do special actions for surrogate pairs
      const char = str.charAt(position)
      let parameterValue: string
      if (char === '"') {
        // Handle quoted-string form of values
        // skip '"'
        position += 1
        // Find matching closing '"' or end of string
        //   use $1 to see if we terminated on unmatched '\'
        //   use $2 to see if we terminated on a matching '"'
        //   so we can skip the last char in either case
        const insideMatch = QUOTED_VALUE_PATTERN.exec(str.slice(position))!
        position += insideMatch[0].length
        // Skip including last character if an unmatched '\' or '"' during
        // unescape
        const inside = insideMatch[1] || insideMatch[2]
          ? insideMatch[0].slice(0, -1)
          : insideMatch[0]
        // Unescape '\' quoted characters
        parameterValue = removeBackslashes(inside)
        // If we did have an unmatched '\' add it back to the end
        if (insideMatch[1]) parameterValue += '\\'
      } else {
        // Handle the normal parameter value form
        const valueEnd = str.indexOf(SEMICOLON, position)
        const rawValue = valueEnd === -1 ? str.slice(position) : str.slice(position, valueEnd)
        position += rawValue.length
        const trimmedValue = rawValue.slice(0, startOfEndingWhitespace(rawValue))
        // Ignore parameters without values
        if (trimmedValue === '') continue
        parameterValue = trimmedValue
      }
      if (
        parameterString !== '' &&
        parameterString.search(NOT_HTTP_TOKEN_CODE_POINT) === -1 &&
        parameterValue.search(NOT_HTTP_QUOTED_STRING_CODE_POINT) === -1 &&
        !paramsMap.has(parameterString)
      ) {
        paramsMap.set(parameterString, parameterValue)
      }
      position++
    }
    this.#data = paramsMap
    this.#processed = true
  }
}
const MIMEParamsStringify = MIMEParams.prototype.toString
// orivon:locked-global -- the prototype of a class this module defines, never a page global; Node gives the iterator and `toJSON` these descriptors
Object.defineProperty(MIMEParams.prototype, Symbol.iterator, {
  configurable: true,
  value: MIMEParams.prototype.entries,
  writable: true
})
// orivon:locked-global -- the prototype of a class this module defines, never a page global; Node gives the iterator and `toJSON` these descriptors
Object.defineProperty(MIMEParams.prototype, 'toJSON', {
  configurable: true,
  value: MIMEParamsStringify,
  writable: true
})

const { instantiateMimeParams: instantiateOnMimeParams } = MIMEParams
Reflect.deleteProperty(MIMEParams, 'instantiateMimeParams')
const instantiateMimeParams = (str: string): MIMEParams => Reflect.apply(instantiateOnMimeParams, MIMEParams, [str]) as MIMEParams

/** A MIME type: `type/subtype` and its parameters, normalised the way the WHATWG MIME Sniffing standard says. */
export class MIMEType {
  #type: string
  #subtype: string
  #parameters: MIMEParams
  constructor (string: unknown) {
    const text = `${string}`
    const data = parseTypeAndSubtype(text)
    this.#type = data[0]
    this.#subtype = data[1]
    this.#parameters = instantiateMimeParams(text.slice(data[2]))
  }

  get type (): string {
    return this.#type
  }

  set type (v: unknown) {
    const text = `${v}`
    const invalidTypeIndex = text.search(NOT_HTTP_TOKEN_CODE_POINT)
    if (text.length === 0 || invalidTypeIndex !== -1) {
      throw invalidMimeSyntax('type', text, invalidTypeIndex)
    }
    this.#type = toASCIILower(text)
  }

  get subtype (): string {
    return this.#subtype
  }

  set subtype (v: unknown) {
    const text = `${v}`
    const invalidSubtypeIndex = text.search(NOT_HTTP_TOKEN_CODE_POINT)
    if (text.length === 0 || invalidSubtypeIndex !== -1) {
      throw invalidMimeSyntax('subtype', text, invalidSubtypeIndex)
    }
    this.#subtype = toASCIILower(text)
  }

  get essence (): string {
    return `${this.#type}/${this.#subtype}`
  }

  get params (): MIMEParams {
    return this.#parameters
  }

  toString (): string {
    let ret = `${this.#type}/${this.#subtype}`
    const paramStr = Reflect.apply(MIMEParamsStringify, this.#parameters, []) as string
    if (paramStr.length) ret += `;${paramStr}`
    return ret
  }
}
// orivon:locked-global -- the prototype of a class this module defines, never a page global; Node gives `toJSON` these descriptors
Object.defineProperty(MIMEType.prototype, 'toJSON', {
  configurable: true,
  value: MIMEType.prototype.toString,
  writable: true
})
