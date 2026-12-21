// `util.callbackify`, from Node 24.11.1's lib/util.js: a function that returns a promise becomes one that takes a callback
// last. A rejection with a falsy reason reaches the callback as an `ERR_FALSY_VALUE_REJECTION` error holding it as `reason`
// (a `null` would read as success), `this` is kept for the call and the callback, the callback runs on the next tick, and
// the new function is `<name>Callbackified` with the original's properties and a length one longer.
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

import { invalidArgType, receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

const ReflectApply = Reflect.apply

/** The two arguments Node checks: `original`, worded as an argument, and `last argument`, which Node words as a sentence of its own. */
function notAFunction (what: 'original' | 'last argument', value: unknown): TypeError & { code: string } {
  if (what === 'original') return invalidArgType('original', 'of type function', value)
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The last argument must be of type function. ${receivedText(value)}`)
}

function captureStackTrace (error: Error, above: unknown): void {
  (Error as unknown as { captureStackTrace?: (target: object, above?: unknown) => void }).captureStackTrace?.(error, above)
}

/** What a callback is handed when its promise rejected with a falsy `reason`: `null` would read as "no error". */
function falsyRejection (reason: unknown): Error & { code: string, reason: unknown } {
  const error = codedError(Error, 'ERR_FALSY_VALUE_REJECTION', 'Promise was rejected with falsy value') as Error & { code: string, reason: unknown }
  error.reason = reason
  captureStackTrace(error, onRejected)
  return error
}

function onRejected (reason: unknown, callback: (error: unknown) => void): void {
  // `!reason` guard inspired by bluebird (Ref: https://goo.gl/t5IS6M).
  callback(reason ? reason : falsyRejection(reason))
}

/** Node's `util.callbackify(original)`. */
export function callbackify (original: (...args: never[]) => unknown): (...args: unknown[]) => void {
  if (typeof original !== 'function') throw notAFunction('original', original)

  // The promise is not returned: a caller would take it for the callback's own outcome, and a callback that throws
  // does not reject it.
  function callbackified (this: unknown, ...args: unknown[]): void {
    const maybeCallback = args.pop()
    if (typeof maybeCallback !== 'function') throw notAFunction('last argument', maybeCallback)
    const callback = (maybeCallback as (...rest: unknown[]) => void).bind(this)
    // In true node style the callback runs on `nextTick`, with all the implications for the stack and uncaught errors.
    ;(ReflectApply(original, this, args) as Promise<unknown>)
      .then((value) => { globalThis.process.nextTick(callback, null, value) },
        (rejection: unknown) => { globalThis.process.nextTick(onRejected, rejection, callback) })
  }

  const descriptors = Object.getOwnPropertyDescriptors(original) as Record<string, PropertyDescriptor>
  // `length` and `name` can be made something other than a number and a string: only what is one is changed.
  if (typeof (descriptors.length as PropertyDescriptor).value === 'number') (descriptors.length as { value: number }).value++
  if (typeof (descriptors.name as PropertyDescriptor).value === 'string') (descriptors.name as { value: string }).value += 'Callbackified'
  // Null-prototype descriptors, so that a change to `Object.prototype` is not read as an attribute.
  for (const descriptor of Object.values(descriptors)) Object.setPrototypeOf(descriptor, null)
  // orivon:locked-global -- `callbackified` is the function an app is handed, never a page global; it takes `original`'s own descriptors as they are, as Node does
  Object.defineProperties(callbackified, descriptors)
  return callbackified
}
