// `util.aborted`, `util.transferableAbortSignal` and `util.transferableAbortController`, from Node 24.11.1's
// lib/internal/abort_controller.js, over the platform's `AbortSignal` and `AbortController`.
//
// `aborted(signal, resource)` settles when `signal` aborts, as long as `resource` is alive: nothing here holds `resource`
// but a `WeakRef`, and a listener whose resource was collected is taken off the signal. The listener runs
// whatever an earlier listener of the same event stops (events-resist.ts), as Node's does.
//
// A transferable signal is one Node can clone through a `MessagePort`. The platform's structured clone cannot carry an
// `AbortSignal`, so the mark is kept (`isTransferableAbortSignal`) and a `postMessage` of one still fails as the
// platform's does.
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
import { addResistingListener } from './events-resist.js'

const abortedGetter = typeof AbortSignal === 'undefined' ? undefined : Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get
const isPrototypeOf = Object.prototype.isPrototypeOf

/** The signals marked transferable: kept in a set that nothing can read, so a signal shows no trace of it. */
const transferable = new WeakSet<object>()

/** Whether `signal` is one `transferableAbortSignal` or `transferableAbortController` marked. */
export function isTransferableAbortSignal (signal: unknown): boolean {
  return typeof signal === 'object' && signal !== null && transferable.has(signal)
}

/** A listener still on its signal when its resource was collected: taken off then. */
interface Pending { readonly forget: WeakRef<() => void> }
const forgetPending = new FinalizationRegistry<Pending>(({ forget }) => {
  forget.deref()?.()
})
/** Keeps a signal's removers as long as the signal, which the registry's weak reference does not. */
const removers = new WeakMap<AbortSignal, Set<() => void>>()

/**
 * The listener of an `aborted` call, made where `resource` is not in scope: a closure keeps every variable its scope
 * holds, so one made next to the resource would keep the resource alive for as long as the signal keeps the listener.
 */
function resolveWhileAlive (held: WeakRef<object>, resolve: (event: unknown) => void): (event: Event) => void {
  return (event) => { if (held.deref() !== undefined) resolve(event) }
}

/** The promise `aborted` hands back for a signal that has not aborted: nothing in it holds `resource` but `held`. */
function whenAborted (signal: AbortSignal, resource: object): Promise<void> {
  return new Promise<void>((resolve) => {
    const listener = resolveWhileAlive(new WeakRef(resource), resolve as (event: unknown) => void)
    const forget = addResistingListener(signal, 'abort', listener)
    const kept = removers.get(signal) ?? new Set()
    removers.set(signal, kept.add(forget))
    forgetPending.register(resource, { forget: new WeakRef(forget) })
  })
}

/**
 * Node's `util.aborted(signal, resource)`: resolves, with the abort event, once `signal` aborts while `resource` is
 * alive; at once, with `undefined`, for a signal that is aborted already. A call that fails to validate rejects its
 * promise, as Node's does (it is an `async` function). It returns the promise rather than awaiting it, so that the
 * suspended call does not hold `resource` either.
 */
export async function aborted (signal: AbortSignal, resource: object): Promise<void> {
  if (!isPrototypeOf.call(AbortSignal.prototype, signal)) throw invalidArgType('signal', 'an instance of AbortSignal', signal)
  if (resource === null || (typeof resource !== 'object' && typeof resource !== 'function')) throw invalidArgType('resource', 'of type object', resource)
  if (signal.aborted) return
  return whenAborted(signal, resource)
}

/** Whether `signal` has the slot of an `AbortSignal`: a Proxy of one has not. */
function isSignal (signal: unknown): signal is AbortSignal {
  if (typeof signal !== 'object' || signal === null || abortedGetter === undefined) return false
  try {
    Reflect.apply(abortedGetter, signal, [])
    return true
  } catch {
    return false
  }
}

/** Node's `util.transferableAbortSignal(signal)`: `signal`, marked as one a `MessagePort` may carry. */
export function transferableAbortSignal (signal: AbortSignal): AbortSignal {
  if (!isSignal(signal)) throw invalidArgType('signal', 'an instance of AbortSignal', signal)
  transferable.add(signal)
  return signal
}

/** Node's `util.transferableAbortController()`: an `AbortController` whose signal is marked transferable. */
export function transferableAbortController (): AbortController {
  const controller = new AbortController()
  transferable.add(controller.signal)
  return controller
}
