// Which context a handle's events run in, as Node's resources keep it: a socket the context it was made in, a server the
// one it listened in, a request the one that made it. No promise chain carries that here, since a pooled socket or a
// kept listener outlives the code that started reading it, so each handle keeps its own and runs its events there.
// While a `createHook` hook is enabled a handle is also a resource of its own, under Node's provider name: `born` tells
// `init`, running in it tells `before` and `after`, and `gone` tells `destroy`. With no hook enabled `born` answers the
// running context itself. The carrier is read from the realm, so a bundle that carries no context gains none.

import { frameHere, fromEventLoop } from '../uncaught.js'

interface Carried { readonly asyncId: number }

interface Carrying {
  readonly current: () => Carried
  readonly within: <R>(frame: object, fn: () => R) => R
  readonly scoped: <R>(frame: object, fn: () => R) => R
  readonly born: (type: string, resource: object, trigger?: number) => Carried
  readonly bridge?: { readonly destroy: (asyncId: number) => void } | undefined
  readonly inFailureFrame: <R>(reason: unknown, fn: () => R) => R
}

const carrying = (): Carrying | undefined => (globalThis as unknown as { $oc$?: Carrying }).$oc$

/** The context of code nothing made: what a connection the browser accepted is read in, as libuv's accept leaves it. */
export function rootFrame (): object | undefined {
  const carrier = carrying()
  // No reason failed for `null`, so this is the frame a failure of nobody's runs in: the root.
  return carrier?.inFailureFrame(null, carrier.current)
}

/** Runs `fn` in `held`, or where it is when nothing is carried. What it throws is the caller's. */
export function inFrame<R> (held: object | undefined, fn: () => R): R {
  const carrier = carrying()
  return carrier === undefined || held === undefined ? fn() : carrier.scoped(held, fn)
}

/** `fn` as a callback of the event loop run in `held`: what it throws is the process's uncaught exception. */
export function callIn (held: object | undefined, fn: () => void): void {
  if (carrying() === undefined || held === undefined) fromEventLoop(fn)
  else inFrame(held, () => { fromEventLoop(fn) })
}

/** The resources `born` made while a hook was enabled, and `gone` has not ended. */
const live = new WeakSet<object>()

/**
 * The context of a handle of `type` made by the running code, or by the code of `at`. `trigger` is the handle that made
 * it, when that is not the running code.
 */
export function born (type: string, resource: object, trigger?: object, at?: object): object | undefined {
  const carrier = carrying()
  if (carrier === undefined) return undefined
  const cause = (trigger as Carried | undefined)?.asyncId ?? carrier.current().asyncId
  const make = (): Carried => {
    const before = carrier.current()
    const made = carrier.born(type, resource, cause)
    if (made !== before) live.add(made)
    return made
  }
  return at === undefined ? make() : carrier.within(at, make)
}

/** The handle `held` stands for is gone: the hooks are told `destroy`, once. */
export function gone (held: object | undefined): void {
  if (held !== undefined && live.delete(held)) carrying()?.bridge?.destroy((held as Carried).asyncId)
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
