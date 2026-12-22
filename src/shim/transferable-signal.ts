// The signals `util.transferableAbortSignal` and `util.transferableAbortController` mark as ones a `MessagePort` may carry,
// and whether a value is an `AbortSignal` at all. A leaf module, as `untransferable.ts` is: `polyfills/util-abort.ts` marks,
// and `worker/signal-transfer.ts` reads the mark when a message or a transfer list names a signal.
//
// The marks are kept in a set on the realm's global object, so every bundle's copy of this module in one realm reads the
// same ones: an app's `util` marks a signal and the runtime's `MessagePort` carries it. Nothing on the signal shows the mark.

const REGISTRY_SYMBOL = Symbol.for('orivon.transferable-abort-signals')

interface SignalRegistry {
  readonly signals: WeakSet<object>
  /** False until anything is marked, so a program that never marks one pays nothing for the walk of each message. */
  any: boolean
}

const registry = ((globalThis as Record<symbol, SignalRegistry | undefined>)[REGISTRY_SYMBOL] ??= { signals: new WeakSet(), any: false }) as SignalRegistry

const abortedGetter = typeof AbortSignal === 'undefined' ? undefined : Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get

/** Whether `signal` has the slot of an `AbortSignal`: a Proxy of one has not. */
export function isAbortSignal (signal: unknown): signal is AbortSignal {
  if (typeof signal !== 'object' || signal === null || abortedGetter === undefined) return false
  try {
    Reflect.apply(abortedGetter, signal, [])
    return true
  } catch {
    return false
  }
}

/** Marks `signal` as one a `MessagePort` may carry. */
export function markTransferableAbortSignal (signal: AbortSignal): void {
  registry.signals.add(signal)
  registry.any = true
}

/** Whether `signal` is one `transferableAbortSignal` or `transferableAbortController` marked, or one that arrived through a port. */
export function isTransferableAbortSignal (signal: unknown): boolean {
  return typeof signal === 'object' && signal !== null && registry.signals.has(signal)
}

/** Whether any signal was marked in this realm. */
export function anySignalMarked (): boolean {
  return registry.any
}
