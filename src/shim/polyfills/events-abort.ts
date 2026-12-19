// `events.addAbortListener` and the AbortError `events.on` rejects with. The listener is a plain `abort` listener of the
// platform's AbortSignal: Node adds it with an internal option that keeps it from `stopImmediatePropagation()` of an
// earlier listener, and the platform has no such option.

import { invalidType, validateAbortSignal, validateFunction } from './events-validate.js'

/** `Symbol.dispose` where the realm has it, else a symbol nothing looks for. */
const dispose: typeof Symbol.dispose = typeof Symbol.dispose === 'symbol' ? Symbol.dispose : Symbol('Symbol.dispose') as typeof Symbol.dispose

/** Node's AbortError: `name`, `code` and `cause` as `signal`-driven cancellation raises it. */
export class AbortError extends Error {
  code: string

  constructor (message = 'The operation was aborted', options?: { cause?: unknown }) {
    if (options !== undefined && (options === null || typeof options !== 'object')) throw invalidType('options', 'of type object', options)
    super(message, options)
    this.code = 'ABORT_ERR'
    this.name = 'AbortError'
  }
}

export interface AbortListenerDisposable { [Symbol.dispose]: () => void }

/** Runs `listener` when `signal` aborts, at once (in a microtask) when it already has; the result removes it. */
export function addAbortListener (signal: AbortSignal | undefined, listener: () => void): AbortListenerDisposable {
  if (signal === undefined) throw invalidType('signal', 'an instance of AbortSignal', signal)
  validateAbortSignal(signal, 'signal')
  validateFunction(listener, 'listener')

  let removeEventListener: (() => void) | undefined
  if (signal.aborted) {
    queueMicrotask(() => { listener() })
  } else {
    signal.addEventListener('abort', listener, { once: true })
    removeEventListener = () => { signal.removeEventListener('abort', listener) }
  }
  return {
    __proto__: null,
    [dispose] () { removeEventListener?.() }
  } as AbortListenerDisposable
}
