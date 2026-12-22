// Which context a handle's events run in, as Node's resources keep it: a socket the context it was made in, a server the
// one it listened in, a request the one that made it. No promise chain carries that here, since a pooled socket or a
// kept listener outlives the code that started reading it, so each handle keeps its own and runs its events there.

import { frameHere } from '../uncaught.js'

interface Carrying {
  readonly current: () => object
  readonly within: <R>(frame: object, fn: () => R) => R
  readonly inFailureFrame: <R>(reason: unknown, fn: () => R) => R
}

const carrying = (): Carrying | undefined => (globalThis as unknown as { $oc$?: Carrying }).$oc$

/** A handle's `[kAsyncReset]()` moves its events to the context of that call, as Node's agent does to a socket it reuses. */
export const kAsyncReset: unique symbol = Symbol('asyncReset')

/** The context of code nothing made: what a connection the browser accepted is read in, as libuv's accept leaves it. */
export function rootFrame (): object | undefined {
  const carrier = carrying()
  // No reason failed for `null`, so this is the frame a failure of nobody's runs in: the root.
  return carrier?.inFailureFrame(null, carrier.current)
}

/** Runs `fn` in `held`, or where it is when nothing is carried. What it throws is the caller's. */
export function inFrame<R> (held: object | undefined, fn: () => R): R {
  const carrier = carrying()
  return carrier === undefined || held === undefined ? fn() : carrier.within(held, fn)
}

/**
 * `callback` run in the context of this call: for a write or end callback, which a stream calls from the write before it
 * when it buffers, and that write may be another caller's. Anything that is no function is returned as it is, for the
 * stream to judge.
 */
export function inThisFrame<F> (callback: F): F {
  const made = frameHere()
  if (made === undefined || typeof callback !== 'function') return callback
  return function (this: unknown, ...args: unknown[]): unknown {
    return inFrame(made, () => Reflect.apply(callback, this, args) as unknown)
  } as F
}
