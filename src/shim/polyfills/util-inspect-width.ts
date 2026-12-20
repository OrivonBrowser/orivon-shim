// How many terminal columns a string takes, and the ANSI escape sequences it may hold: Node 24.11.1's `getStringWidth`
// (internal/util/inspect.js, its ICU branch), with ICU's width of a code point read from a table (util-inspect-width-table.ts)
// instead of a call. `inspect` uses the width to group array entries and to break long property values.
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

import { invalidArgType } from '../arg-errors.js'
import { hardenRegExp, RegExpPrototypeSymbolReplace, StringPrototypeCharCodeAt, StringPrototypeNormalize, StringPrototypeSlice } from './util-primordials.js'
import { WIDE, ZERO } from './util-inspect-width-table.js'

// Regex used for ansi escape code splitting
// Ref: https://github.com/chalk/ansi-regex/blob/f338e1814144efb950276aac84135ff86b72dc8e/index.js
// License: MIT by Sindre Sorhus <sindresorhus@gmail.com>
// Matches all ansi escape code sequences in a string
const ansi = hardenRegExp(new RegExp(
  '[\\u001B\\u009B][[\\]()#;?]*' +
  '(?:(?:(?:(?:;[-a-zA-Z\\d\\/\\#&.:=?%@~_]+)*' +
  '|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/\\#&.:=?%@~_]*)*)?' +
  '(?:\\u0007|\\u001B\\u005C|\\u009C))' +
  '|(?:(?:\\d{1,4}(?:;\\d{0,4})*)?' +
  '[\\dA-PR-TZcf-nq-uy=><~]))', 'g'
))

/** Remove all VT control characters. Use to estimate displayed string width. */
export function stripVTControlCharacters (str: string): string {
  if (typeof str !== 'string') throw invalidArgType('str', 'of type string', str)
  return RegExpPrototypeSymbolReplace(ansi, str, '')
}

/** Whether `code` falls in one of the sorted first-and-last pairs of `ranges`. */
function inRanges (ranges: readonly number[], code: number): boolean {
  let low = 0
  let high = ranges.length / 2 - 1
  while (low <= high) {
    const middle = (low + high) >>> 1
    if (code < ranges[middle * 2]!) high = middle - 1
    else if (code > ranges[middle * 2 + 1]!) low = middle + 1
    else return true
  }
  return false
}

/** ICU's width of a string: the sum over its code points, an unpaired surrogate counting as one column. */
function icuStringWidth (text: string): number {
  let width = 0
  for (let i = 0; i < text.length; i++) {
    let code = StringPrototypeCharCodeAt(text, i) as number
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = StringPrototypeCharCodeAt(text, i + 1) as number
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = (code - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000
        i++
      }
    }
    if (inRanges(WIDE, code)) width += 2
    else if (!inRanges(ZERO, code)) width += 1
  }
  return width
}

export function getStringWidth (str: string, removeControlChars = true): number {
  let width = 0

  if (removeControlChars) {
    str = stripVTControlCharacters(str)
  }
  for (let i = 0; i < str.length; i++) {
    // Try to avoid the table by first handling the ASCII portion of
    // the string. If it is fully ASCII, we skip the table.
    const code = StringPrototypeCharCodeAt(str, i) as number
    if (code >= 127) {
      width += icuStringWidth(StringPrototypeNormalize(StringPrototypeSlice(str, i), 'NFC') as string)
      break
    }
    width += code >= 32 ? 1 : 0
  }
  return width
}

export function isZeroWidthCodePoint (code: number): boolean {
  return code <= 0x1F || // C0 control codes
    (code >= 0x7F && code <= 0x9F) || // C1 control codes
    (code >= 0x300 && code <= 0x36F) || // Combining Diacritical Marks
    (code >= 0x200B && code <= 0x200F) || // Modifying Invisible Characters
    // Combining Diacritical Marks for Symbols
    (code >= 0x20D0 && code <= 0x20FF) ||
    (code >= 0xFE00 && code <= 0xFE0F) || // Variation Selectors
    (code >= 0xFE20 && code <= 0xFE2F) || // Combining Half Marks
    (code >= 0xE0100 && code <= 0xE01EF) // Variation Selectors
}
