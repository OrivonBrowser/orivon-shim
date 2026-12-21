// `assert.partialDeepStrictEqual(actual, expected, message)`: passes when everything `expected` holds is in `actual`, compared
// strictly (a port of the method in Node 24.11.1's `lib/assert.js`, over `isPartialStrictEqual` of `deep-equal.ts`). It fails with
// an AssertionError of operator `partialDeepStrictEqual` and the instance's `diff` mode. Node 24.11.1 prints no experimental
// warning for it, and neither does this.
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

import { isPartialStrictEqual } from '../deep-equal.js'
import { AssertionError } from './assertion-error.js'
import { missingArgs } from './argument-errors.js'
import { diffOf } from './options.js'

export function partialDeepStrictEqual (this: unknown, actual?: unknown, expected?: unknown, message?: string | Error): void {
  if (arguments.length < 2) throw missingArgs('actual', 'expected')
  if (!isPartialStrictEqual(actual, expected)) {
    if (message instanceof Error) throw message
    throw new AssertionError({ actual, expected, message, operator: 'partialDeepStrictEqual', stackStartFn: partialDeepStrictEqual, diff: diffOf(this) })
  }
}
