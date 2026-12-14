// How a throw of the app's code reaches the process, as Node's uncaught exception.
//
// Node's I/O reaches a program through callbacks of its event loop. What such a callback throws, an 'error' emitted
// with no listener included (an EventEmitter throws it), is the process's uncaught exception: the process's
// 'uncaughtException' listeners hear it, and with none the program stops. The shim hears the browser through
// promises, and a throw inside a promise callback only rejects that promise: the page prints an unhandled rejection,
// and neither the app's 'uncaughtException' listener nor its window 'error' handler hears it.
//
// So every promise callback of the shim that runs the app's code (an emit, a stream's push or write callback, a
// callback the app passed) runs it through `fromEventLoop`, and so does a microtask the shim queues to do the same
// later (`queueFromEventLoop`): the page reports a throw of a microtask to the window's 'error' event only. It runs
// where it is, so the order of what happens is unchanged; what it throws leaves the promise or the microtask and is
// thrown again from the realm's `process.nextTick`, which is where Node emits most of these errors too. The page's
// process reports a throw from there to an 'uncaughtException' listener, or else to the page's own error handling
// (`reportError`, window 'error'), as `globals.ts` says; Node's process, in a test, to its own listeners. A realm
// with no `process` throws it from a task of its own, the realm's uncaught error.

/** What `throwUncaught` reads of a realm: its `process`, as Node's and the page's both have it. */
export interface UncaughtRealm {
  readonly process?: { readonly nextTick?: (callback: () => void) => void } | undefined
}

/** Throws `error` where nothing can catch it: the process's uncaught exception, in a later tick. */
export function throwUncaught (error: unknown, realm: UncaughtRealm = globalThis as UncaughtRealm): void {
  const raise = (): never => { throw error }
  const nextTick = realm.process?.nextTick
  if (typeof nextTick === 'function') nextTick.call(realm.process, raise)
  else setTimeout(raise, 0)
}

/** Runs `run` now, as Node runs a callback of its event loop: what it throws is `throwUncaught`, and stops `run` there. */
export function fromEventLoop (run: () => void): void {
  try {
    run()
  } catch (error) {
    throwUncaught(error)
  }
}

/** `queueMicrotask(run)` for code that runs the app's: what `run` throws is `throwUncaught`, not the window's 'error' alone. */
export function queueFromEventLoop (run: () => void): void {
  queueMicrotask(() => { fromEventLoop(run) })
}
