// Node 24.11.1's `internal/querystring`: the percent-encoder `querystring.escape` and the legacy `url.parse` and
// `url.format` share, and the table of hex digits `querystring.parse` reads. Node's primordials are written as the methods
// they call.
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

export const hexTable: string[] = []
for (let i = 0; i < 256; ++i) hexTable[i] = '%' + (i < 16 ? '0' : '') + i.toString(16).toUpperCase()

/** Node's internal/querystring `encodeStr`: the UTF-8 percent-encoding of `str` but for the characters the table lets through. */
export function encodeStr (str: string, noEscapeTable: ArrayLike<number>): string {
  const len = str.length
  if (len === 0) return ''

  let out = ''
  let lastPos = 0
  let i = 0

  outer:
  for (; i < len; i++) {
    let c = str.charCodeAt(i)

    // ASCII
    while (c < 0x80) {
      if (noEscapeTable[c] !== 1) {
        if (lastPos < i) out += str.slice(lastPos, i)
        lastPos = i + 1
        out += hexTable[c]
      }

      if (++i === len) break outer

      c = str.charCodeAt(i)
    }

    if (lastPos < i) out += str.slice(lastPos, i)

    // Multi-byte characters ...
    if (c < 0x800) {
      lastPos = i + 1
      out += hexTable[0xC0 | (c >> 6)]! + hexTable[0x80 | (c & 0x3F)]!
      continue
    }
    if (c < 0xD800 || c >= 0xE000) {
      lastPos = i + 1
      out += hexTable[0xE0 | (c >> 12)]! + hexTable[0x80 | ((c >> 6) & 0x3F)]! + hexTable[0x80 | (c & 0x3F)]!
      continue
    }
    // Surrogate pair
    ++i

    if (i >= len) throw codedError(URIError, 'ERR_INVALID_URI', 'URI malformed')

    const c2 = str.charCodeAt(i) & 0x3FF

    lastPos = i + 1
    c = 0x10000 + (((c & 0x3FF) << 10) | c2)
    out += hexTable[0xF0 | (c >> 18)]! + hexTable[0x80 | ((c >> 12) & 0x3F)]! + hexTable[0x80 | ((c >> 6) & 0x3F)]! + hexTable[0x80 | (c & 0x3F)]!
  }
  if (lastPos === 0) return str
  if (lastPos < len) return out + str.slice(lastPos)
  return out
}

/** 1 for a character code that is a hex digit, 0 for any other: Node's `isHexTable`. */
export const isHexTable: Int8Array = new Int8Array(256)
for (let code = 0; code < 256; code++) {
  isHexTable[code] = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66) ? 1 : 0
}
