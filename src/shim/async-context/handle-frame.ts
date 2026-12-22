// What a handle of the shim's I/O keeps of the context it was made in, for the modules whose callbacks a later event of
// the platform calls (a Worker's message, a watcher's notice): without it such a callback runs at the root, or in the
// context of whoever caused the event. `held` (held.ts) is the same for a module that already imports the carrier; this
// one asks the realm for it, so a bundle that carries no context gains no carrier by using a child or a watcher.

import type { Carrier } from './carrier.js'
import { fromEventLoop } from '../uncaught.js'

export interface HandleFrame {
  /** Runs `fn` in the handle's context, with the hooks told `before` and `after`; what it throws is thrown on. */
  readonly run: <R>(fn: () => R) => R
  /** Runs `fn` as the handle's callback of the event loop: `run`, and what it throws is the process's uncaught exception. */
  readonly call: (fn: () => void) => void
  /** The handle is gone: the hooks are told `destroy`, once. */
  readonly end: () => void
}

const carrying = (): Carrier | undefined => (globalThis as unknown as { $oc$?: Carrier }).$oc$

/** Call where the handle is made. `type` is Node's provider name (`asyncWrapProviders`), for `createHook`'s `init`. */
export function handleFrame (type: string, resource: object): HandleFrame {
  const carrier = carrying()
  if (carrier === undefined) return { run: (fn) => fn(), call: (fn) => { fromEventLoop(fn) }, end () {} }
  const made = carrier.born(type, resource)
  // With no hook enabled `born` answers the running frame itself, which is no resource to destroy.
  let live = made !== carrier.current()
  const run = <R>(fn: () => R): R => carrier.scoped(made, fn)
  return {
    run,
    call: (fn) => { run(() => { fromEventLoop(fn) }) },
    end () {
      if (!live) return
      live = false
      carrier.bridge?.destroy(made.asyncId)
    }
  }
}

/** `fn`, to be called later in the context of this call: for a callback another caller's action sets off. */
export function boundHere<F> (fn: F): F {
  const carrier = carrying()
  if (carrier === undefined || typeof fn !== 'function') return fn
  const made = carrier.current()
  return function (this: unknown, ...args: unknown[]): unknown {
    return carrier.within(made, () => Reflect.apply(fn, this, args) as unknown)
  } as F
}

/** `fn` with the function it is given last bound to the context of each call, as Node binds `stream.finished`'s callback. */
export function bindingCallback<F extends (...args: never[]) => unknown> (fn: F): F {
  const bound = function (this: unknown, ...args: unknown[]): unknown {
    const last = args.length - 1
    if (last >= 0) args[last] = boundHere(args[last])
    return Reflect.apply(fn, this, args)
  }
  Object.defineProperties(bound, Object.getOwnPropertyDescriptors(fn))
  return bound as unknown as F
}

/**
 * For a stream that opens before it works: what is asked of it while it is `pending` runs from the context it was made
 * in, as Node runs it from the callback of its open. What is asked of an open stream runs in the asker's.
 */
export function openingFrame (): (stream: { readonly pending: boolean }, work: () => unknown) => void {
  const made = boundHere((work: () => unknown) => { void work() })
  return (stream, work) => { if (stream.pending) made(work); else void work() }
}
