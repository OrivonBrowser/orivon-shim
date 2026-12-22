// `events.once`: a promise for the next time an emitter (or an EventTarget) emits an event, as Node 24.11.1 makes it.
// An `async` function, so every refusal is a rejection. It resolves with the array of the event's arguments, rejects
// with the argument of an 'error' event the emitter emits first (an EventEmitter only: an EventTarget's 'error' is an
// event like any other), and rejects with an AbortError when `options.signal` is aborted, at once if it already was.
//
// The listeners it puts on an `EventTarget` and on its `signal` are ones an earlier listener's
// `stopImmediatePropagation()` does not stop (events-resist.ts), as Node's are.

import { addResistingListener } from './events-resist.js'
import { AbortError, invalidArgType, validateAbortSignal, validateObject } from './events-validate.js'

/** What `once` calls on its emitter, whichever of the two interfaces it has. */
interface Target {
  on?: (name: string | symbol, listener: (...args: unknown[]) => void) => unknown
  once?: (name: string | symbol, listener: (...args: unknown[]) => void) => unknown
  removeListener?: (name: string | symbol, listener: (...args: unknown[]) => void) => unknown
  addEventListener?: (name: string | symbol, listener: (...args: unknown[]) => void, options?: object) => void
  removeEventListener?: (name: string | symbol, listener: (...args: unknown[]) => void, options?: object) => void
}
type Handler = (...args: unknown[]) => void

const kEmptyObject = Object.freeze({ __proto__: null }) as { signal?: AbortSignal }

function eventTargetAgnosticRemoveListener (emitter: Target, name: string | symbol, listener: Handler, flags?: object): void {
  if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(name, listener)
  } else if (typeof emitter.removeEventListener === 'function') {
    emitter.removeEventListener(name, listener, flags)
  } else {
    throw invalidArgType('emitter', 'EventEmitter', emitter)
  }
}

function eventTargetAgnosticAddListener (emitter: Target, name: string | symbol, listener: Handler, flags?: { once?: boolean }): void {
  if (typeof emitter.on === 'function') {
    if (flags?.once === true) {
      (emitter.once as NonNullable<Target['once']>)(name, listener)
    } else {
      emitter.on(name, listener)
    }
  } else if (typeof emitter.addEventListener === 'function') {
    emitter.addEventListener(name, listener, flags)
  } else {
    throw invalidArgType('emitter', 'EventEmitter', emitter)
  }
}

/**
 * Creates a `Promise` that is fulfilled when the emitter emits the given event.
 */
export async function once (emitter: Target, name: string | symbol, options: { signal?: AbortSignal } = kEmptyObject): Promise<unknown[]> {
  validateObject(options, 'options')
  const { signal } = options
  validateAbortSignal(signal, 'options.signal')
  if (signal?.aborted === true) { throw new AbortError(undefined, { cause: signal.reason }) }
  // Not awaited: an async function that returns a promise takes the ticks Node's does, which a test of ordering sees.
  return new Promise((resolve, reject) => {
    let forgetAbort: (() => void) | undefined
    let forgetEvent: (() => void) | undefined
    const errorListener = (err: unknown): void => {
      emitter.removeListener!(name, resolver)
      forgetAbort?.()
      reject(err)
    }
    const resolver = (...args: unknown[]): void => {
      if (typeof emitter.removeListener === 'function') {
        emitter.removeListener('error', errorListener)
      }
      forgetAbort?.()
      resolve(args)
    }

    if (typeof emitter.on !== 'function' && typeof emitter.addEventListener === 'function') {
      forgetEvent = addResistingListener(emitter, name as string, resolver)
    } else {
      eventTargetAgnosticAddListener(emitter, name, resolver, { __proto__: null, once: true } as { once: boolean })
    }
    if (name !== 'error' && typeof emitter.once === 'function') {
      // EventTarget does not have `error` event semantics like Node EventEmitters, we listen to `error` events only on EventEmitters.
      emitter.once('error', errorListener)
    }
    function abortListener (): void {
      if (forgetEvent !== undefined) forgetEvent()
      else eventTargetAgnosticRemoveListener(emitter, name, resolver)
      eventTargetAgnosticRemoveListener(emitter, 'error', errorListener)
      reject(new AbortError(undefined, { cause: signal?.reason }))
    }
    if (signal != null) {
      forgetAbort = addResistingListener(signal, 'abort', abortListener)
    }
  })
}
