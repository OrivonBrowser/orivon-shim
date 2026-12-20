// Node 24.11.1's `util.diff` (lib/internal/util/diff.js): the edits that turn the second string, or list of strings,
// into the first, as `[operation, value]` entries (-1 deletes, 0 keeps, 1 inserts), over the line diff `assert` also
// prints (myers-diff.ts). Node's primordials are written as the methods they call, and its validators as this
// package's argument errors.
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
import { myersDiff, type DiffEntry } from './myers-diff.js'

function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

function validateInput (value: unknown, name: string): void {
  if (!Array.isArray(value)) {
    validateString(value, name)
    return
  }

  for (let i = 0; i < value.length; i++) validateString(value[i], `${name}[${i}]`)
}

/**
 * The differences between two strings or two lists of strings: an array of `[operation, value]` entries, with the
 * operation -1 to delete the value, 0 to keep it and 1 to insert it. Equal values (the same string, or the same list)
 * have none.
 */
export function diff (actual: string | string[], expected: string | string[]): DiffEntry[] {
  if (actual === expected) return []

  validateInput(actual, 'actual')
  validateInput(expected, 'expected')

  // Node's diff of two empty inputs is `undefined`, which its `reverse` call then refuses.
  if (actual.length + expected.length === 0) throw new TypeError('Cannot convert undefined or null to object')

  return myersDiff(actual, expected).reverse()
}
