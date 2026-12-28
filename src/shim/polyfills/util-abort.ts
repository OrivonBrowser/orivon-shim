// `util.aborted`, `util.transferableAbortSignal` and `util.transferableAbortController`, from Node 24.11.1's
// lib/internal/abort_controller.js, over the platform's `AbortSignal` and `AbortController`.
//
// `aborted(signal, resource)` settles when `signal` aborts, as long as `resource` is alive: the resource holds what
// resolves the promise and the signal holds only a `WeakRef` to it, so a callback that uses the resource keeps neither
// alive; a listener whose resource was collected is taken off the signal. The listener runs
// whatever an earlier listener of the same event stops (events-resist.ts), as Node's does.
//
// A transferable signal is one Node can clone through a `MessagePort`. The platform's structured clone cannot carry an
// `AbortSignal`, so the mark is kept (`../transferable-signal.ts`), and the shim's own `MessagePort`, `Worker` and
// `postMessageToThread` carry a marked signal (`../worker/signal-transfer.ts`). The platform's `structuredClone` and the
// page's own `postMessage` still refuse it.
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
import { isAbortSignal, isTransferableAbortSignal, markTransferableAbortSignal } from '../transferable-signal.js'
import { addResistingListener } from './events-resist.js'

const isPrototypeOf = Object.prototype.isPrototypeOf

export { isTransferableAbortSignal }

type Listener = (event: Event) => void

/** A listener still on its signal when its resource was collected: taken off then. */
interface Pending { readonly forget: WeakRef<() => void>, readonly kept: WeakRef<Set<() => void>> }
const forgetPending = new FinalizationRegistry<Pending>(({ forget, kept }) => {
  const remove = forget.deref()
  if (remove === undefined) return
  remove()
  kept.deref()?.delete(remove)
})
/** Keeps a signal's removers as long as the signal, which the registry's weak reference does not. */
const removers = new WeakMap<AbortSignal, Set<() => void>>()
/** What resolves each pending `aborted` of a resource: as long as the resource, and no longer. */
const waiting = new WeakMap<object, Set<Listener>>()

/**
 * The listener of an `aborted` call, made where `resource` is not in scope: a closure keeps every variable its scope
 * holds.
 */
function resolveWhileAlive (held: WeakRef<object>, resolve: (event: unknown) => void): Listener {
  const listener: Listener = (event) => {
    const resource = held.deref()
    if (resource === undefined) return
    waiting.get(resource)?.delete(listener)
    resolve(event)
  }
  return listener
}

/** Puts on `signal` a listener that holds only `held`, and hands back what takes it off and the set it is noted in. */
function listenWeakly (signal: AbortSignal, held: WeakRef<Listener>): Pending {
  const kept = removers.get(signal) ?? new Set<() => void>()
  removers.set(signal, kept)
  const forget: () => void = addResistingListener(signal, 'abort', (event) => {
    kept.delete(forget)
    held.deref()?.(event)
  })
  kept.add(forget)
  return { forget: new WeakRef(forget), kept: new WeakRef(kept) }
}

/** The promise `aborted` hands back for a signal that has not aborted: the signal holds nothing of `resource`'s. */
function whenAborted (signal: AbortSignal, resource: object): Promise<void> {
  return new Promise<void>((resolve) => {
    const listener = resolveWhileAlive(new WeakRef(resource), resolve as (event: unknown) => void)
    const listeners = waiting.get(resource) ?? new Set<Listener>()
    waiting.set(resource, listeners.add(listener))
    forgetPending.register(resource, listenWeakly(signal, new WeakRef(listener)))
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

/** Node's `util.transferableAbortSignal(signal)`: `signal`, marked as one a `MessagePort` may carry. */
export function transferableAbortSignal (signal: AbortSignal): AbortSignal {
  if (!isAbortSignal(signal)) throw invalidArgType('signal', 'an instance of AbortSignal', signal)
  markTransferableAbortSignal(signal)
  return signal
}

/** Node's `util.transferableAbortController()`: an `AbortController` whose signal is marked transferable. */
export function transferableAbortController (): AbortController {
  const controller = new AbortController()
  markTransferableAbortSignal(controller.signal)
  return controller
}
