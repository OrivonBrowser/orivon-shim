// `util.deprecate`, from Node 24.11.1's lib/internal/util.js: a function that warns, through `process.emitWarning`, the first
// time it is called. With a `code` the warning is given once for that code however many functions carry it; without one it
// is given once for each wrapper. `process.noDeprecation` is read at every call, so a wrapper called while it is set
// warns the first time it is called after it is cleared. The wrapper keeps the original's prototype chain, `prototype`
// and `length`, and constructs the original with its own `new.target`.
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

const ReflectApply = Reflect.apply
const ReflectConstruct = Reflect.construct

/** The codes that have warned: one warning for each, whichever function carried it first. */
const codesWarned = new Set<string>()

/**
 * The function a wrapper calls to warn: it warns once. The warning goes through `process.emitWarning` as it stands when
 * the wrapper is called, with the arguments Node gives it except the constructor that cuts the stack (a page's stack is
 * not read for it).
 */
function warningEmitter (code: string | undefined, message: string): () => void {
  let warned = false
  return () => {
    if (warned) return
    warned = true
    if (code === 'ExperimentalWarning') {
      globalThis.process.emitWarning(message, code)
    } else if (code !== undefined) {
      if (!codesWarned.has(code)) {
        globalThis.process.emitWarning(message, 'DeprecationWarning', code)
        codesWarned.add(code)
      }
    } else {
      globalThis.process.emitWarning(message, 'DeprecationWarning')
    }
  }
}

/**
 * Node's `util.deprecate(fn, message[, code[, useEmitSync[, modifyPrototype]]])`. `useEmitSync` has no meaning here: a
 * warning is emitted by `process.emitWarning`, whenever that does. `modifyPrototype` false leaves the wrapper a plain
 * function with a length of its own.
 */
export function deprecate<T extends (...args: never[]) => unknown> (fn: T, message: string, code?: string, _useEmitSync?: boolean, modifyPrototype = true): T {
  if (code !== undefined && typeof code !== 'string') throw invalidArgType('code', 'of type string', code)
  const emitDeprecationWarning = warningEmitter(code, message)

  function deprecated (this: unknown, ...args: unknown[]): unknown {
    if (!globalThis.process.noDeprecation) emitDeprecationWarning()
    if (new.target !== undefined) return ReflectConstruct(fn, args, new.target)
    return ReflectApply(fn, this, args)
  }
  // Node's name, which a bundle would otherwise change.
  Object.defineProperty(deprecated, 'name', { value: 'deprecated', configurable: true })

  if (modifyPrototype) {
    // The wrapper keeps the prototype chain of `fn`: a function that inherits from another is still that function's kind.
    Object.setPrototypeOf(deprecated, fn)
    // Set rather than inherited, so that calling the unwrapped constructor gives an instance of the wrapped one.
    if (fn.prototype) deprecated.prototype = fn.prototype
    Object.defineProperty(deprecated, 'length', { ...Object.getOwnPropertyDescriptor(fn, 'length') })
  }

  return deprecated as unknown as T
}
