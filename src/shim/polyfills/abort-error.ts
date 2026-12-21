// Node's `AbortError` (lib/internal/errors.js): a regular `Error` subclass with `.code` and `.name`, which is not the
// platform's `DOMException`. `timers/promises` rejects with it when a `signal` aborts, and `cause` carries the signal's
// reason.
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

export class AbortError extends Error {
  declare code: string

  constructor (message = 'The operation was aborted', options: { cause?: unknown } | undefined = undefined) {
    if (options !== undefined && typeof options !== 'object') throw invalidArgType('options', 'of type object', options)
    super(message, options)
    this.code = 'ABORT_ERR'
    this.name = 'AbortError'
  }
}

// A bundler renames a class that collides with another of the same name (an app's own, or events') and a minifier
// shortens every one, so the name is set where Node's reads it: `constructor.name` and the head of `util.inspect`.
// orivon:locked-global -- the class this module defines, never a page global; a class declaration's `name` is read-only and configurable, and stays so
Object.defineProperty(AbortError, 'name', { value: 'AbortError' })
