// `assert.CallTracker`: a port of Node 24.11.1's `lib/internal/assert/calltracker.js`. `calls(fn, exact)` wraps a function
// in a Proxy that records every call, `verify()` throws one AssertionError when a wrapped function ran a different number
// of times than it was told to, `report()` lists the same mismatches as plain objects, `getCalls(fn)` and `reset(fn)` read
// and clear a wrapped function's record. The deprecation warning (DEP0173) is `assert.ts`'s, which wraps this class.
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

import { AssertionError } from './assertion-error.js'
import { invalidArgValue, unavailableDuringExit, validateUint32 } from './argument-errors.js'

const noop = Function.prototype as (...args: unknown[]) => unknown

interface CallReport {
  readonly message: string
  readonly actual: number
  readonly expected: number
  readonly operator: string
  readonly stack: Error
}

class CallTrackerContext {
  #expected: number
  #calls: unknown[] = []
  #name: string
  #stackTrace: Error

  constructor ({ expected, stackTrace, name }: { expected: number, stackTrace: Error, name: string }) {
    this.#expected = expected
    this.#stackTrace = stackTrace
    this.#name = name
  }

  track (thisArg: unknown, args: readonly unknown[]): void {
    const argsClone = Object.freeze(args.slice())
    this.#calls.push(Object.freeze({ thisArg, arguments: argsClone }))
  }

  get delta (): number {
    return this.#calls.length - this.#expected
  }

  reset (): void {
    this.#calls = []
  }

  getCalls (): readonly unknown[] {
    return Object.freeze(this.#calls.slice())
  }

  report (): CallReport | undefined {
    if (this.delta !== 0) {
      const message = `Expected the ${this.#name} function to be executed ${this.#expected} time(s) but was executed ${this.#calls.length} time(s).`
      return { message, actual: this.#calls.length, expected: this.#expected, operator: this.#name, stack: this.#stackTrace }
    }
    return undefined
  }
}

export class CallTracker {
  #callChecks = new Set<CallTrackerContext>()
  #trackedFunctions = new WeakMap<object, CallTrackerContext>()

  #getTrackedFunction (tracked: unknown): CallTrackerContext {
    const context = this.#trackedFunctions.get(tracked as object)
    if (context === undefined) throw invalidArgValue('tracked', tracked, 'is not a tracked function')
    return context
  }

  reset (tracked?: unknown): void {
    if (tracked === undefined) {
      this.#callChecks.forEach((check) => { check.reset() })
      return
    }
    this.#getTrackedFunction(tracked).reset()
  }

  getCalls (tracked?: unknown): readonly unknown[] {
    return this.#getTrackedFunction(tracked).getCalls()
  }

  calls (fn?: unknown, expected: unknown = 1): unknown {
    if ((globalThis.process as { _exiting?: unknown } | undefined)?._exiting) throw unavailableDuringExit()
    if (typeof fn === 'number') {
      expected = fn
      fn = noop
    } else if (fn === undefined) {
      fn = noop
    }

    validateUint32(expected, 'expected', true)

    const target = fn as (...args: unknown[]) => unknown
    const context = new CallTrackerContext({
      expected,
      stackTrace: new Error(),
      name: target.name || 'calls'
    })
    // A handler with no prototype: a trap it does not name is never looked up on `Object.prototype`.
    const handler = Object.assign(Object.create(null) as ProxyHandler<typeof target>, {
      apply (fn: typeof target, thisArg: unknown, argList: unknown[]): unknown {
        context.track(thisArg, argList)
        return Reflect.apply(fn, thisArg, argList)
      }
    })
    const tracked = new Proxy(target, handler)
    this.#callChecks.add(context)
    this.#trackedFunctions.set(tracked, context)
    return tracked
  }

  report (): CallReport[] {
    const errors: CallReport[] = []
    for (const context of this.#callChecks) {
      const message = context.report()
      if (message !== undefined) errors.push(message)
    }
    return errors
  }

  verify (): void {
    const errors = this.report()
    if (errors.length === 0) return
    const message = errors.length === 1 ? errors[0]!.message : 'Functions were not called the expected number of times'
    throw new AssertionError({ message, details: errors })
  }
}
