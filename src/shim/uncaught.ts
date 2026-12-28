// How a throw of the app's code reaches the process, as Node's uncaught exception.
//
// Node's I/O reaches a program through callbacks of its event loop. What such a callback throws, an 'error' emitted
// with no listener included (an EventEmitter throws it), is the process's uncaught exception: the process's
// 'uncaughtException' listeners hear it, and with none the program stops. The shim hears the browser through
// promises, and a throw inside a promise callback only rejects that promise: the page prints an unhandled rejection,
// and neither the app's 'uncaughtException' listener nor its window 'error' handler hears it.
//
// So every promise callback of the shim that runs the app's code (an emit, a stream's push or write callback, a
// callback the app passed) runs it through `fromEventLoop`, or through `queueFromEventLoop` to do the same on a later
// tick. It runs where it is, so the order of what happens is unchanged but for the ticks it queues (globals.ts, the
// tick queue); what it throws leaves the promise or the microtask and is
// thrown again from the realm's `process.nextTick`, which is where Node emits most of these errors too. The page's
// process reports a throw from there to an 'uncaughtException' listener, or else to the page's own error handling
// (`reportError`, window 'error'), as `globals.ts` says; Node's process, in a test, to its own listeners. A realm
// with no `process` throws it from a task of its own, the realm's uncaught error.

/** What `throwUncaught` reads of a realm: its `process`, as Node's and the page's both have it. */
export interface UncaughtRealm {
  readonly process?: {
    readonly nextTick?: (callback: () => void) => void
    readonly listenerCount?: (event: string) => number
    readonly hasUncaughtExceptionCaptureCallback?: () => boolean
  } | undefined
}

/** Whether the app takes its uncaught exceptions itself. With nothing to, Node's process ends at the throw, where a page goes on. */
export function uncaughtIsTaken (realm: UncaughtRealm = globalThis as UncaughtRealm): boolean {
  const process = realm.process
  return (process?.listenerCount?.('uncaughtException') ?? 0) > 0 || process?.hasUncaughtExceptionCaptureCallback?.() === true
}

/** Throws `error` where nothing can catch it: the process's uncaught exception, in a later tick. */
export function throwUncaught (error: unknown, realm: UncaughtRealm = globalThis as UncaughtRealm): void {
  const raise = (): never => { throw error }
  const nextTick = realm.process?.nextTick
  if (typeof nextTick === 'function') nextTick.call(realm.process, raise)
  else setTimeout(raise, 0)
}

/** What this module asks of the context carrier (async-context/carrier.ts), which a bundle holds only when it needs it. */
interface Carrying {
  readonly current: () => object
  readonly within: (frame: object, fn: () => void) => void
}

const carrying = (): Carrying | undefined => (globalThis as unknown as { $oc$?: Carrying }).$oc$

/** The context the running code is in, for a handle to keep and give each of its callbacks; undefined where none is carried. */
export function frameHere (): object | undefined { return carrying()?.current() }

/**
 * Runs `run` now, as Node runs a callback of its event loop (the ticks it queues run before the promise reactions it chains): in the context `held`, or else in the one the call is made
 * in, which ends with the callback, so what it enters stays with it. What it throws is `throwUncaught`, thrown in that
 * context, and stops `run` there. The ticks it queues run before the promise reactions it chains.
 */
export function fromEventLoop (run: () => void, held: object | undefined = frameHere()): void {
  const process = (globalThis as unknown as { process?: Record<symbol, (() => void) | undefined> }).process
  process?.[Symbol.for('orivon.process.event')]?.()
  const attempt = (): void => {
    try {
      run()
    } catch (error) {
      throwUncaught(error)
    }
  }
  const carrier = carrying()
  if (carrier === undefined || held === undefined) attempt()
  else carrier.within(held, attempt)
}

/** `run` on a later tick, for code that runs the app's: what Node does with `process.nextTick`, so a listener attached after an `await` is in place. What `run` throws is `throwUncaught`, not the window's 'error' alone. */
export function queueFromEventLoop (run: () => void): void {
  const process = (globalThis as unknown as UncaughtRealm).process
  if (typeof process?.nextTick === 'function') process.nextTick(() => { fromEventLoop(run) })
  else queueMicrotask(() => { fromEventLoop(run) })
}
