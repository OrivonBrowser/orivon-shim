// `events.addAbortListener`. The listener is one that an earlier listener's `stopImmediatePropagation()` does not stop
// (events-resist.ts), as Node's is.

import { addResistingListener } from './events-resist.js'
import { invalidArgType, validateAbortSignal, validateFunction } from './events-validate.js'

/** `Symbol.dispose` where the realm has it, else a symbol nothing looks for. */
const dispose: typeof Symbol.dispose = typeof Symbol.dispose === 'symbol' ? Symbol.dispose : Symbol('Symbol.dispose') as typeof Symbol.dispose

export interface AbortListenerDisposable { [Symbol.dispose]: () => void }

/** Runs `listener` when `signal` aborts, at once (in a microtask) when it already has; the result removes it. */
export function addAbortListener (signal: AbortSignal | undefined, listener: () => void): AbortListenerDisposable {
  if (signal === undefined) throw invalidArgType('signal', 'AbortSignal', signal)
  validateAbortSignal(signal, 'signal')
  validateFunction(listener, 'listener')

  let removeEventListener: (() => void) | undefined
  if (signal.aborted) {
    queueMicrotask(() => { listener() })
  } else {
    removeEventListener = addResistingListener(signal, 'abort', listener)
  }
  return {
    __proto__: null,
    [dispose] () { removeEventListener?.() }
  } as AbortListenerDisposable
}
