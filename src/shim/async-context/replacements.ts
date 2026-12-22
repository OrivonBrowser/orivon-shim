// What is put in place of the promise functions, and of an async generator's next, return and throw, while a storage
// holds a store or a hook is enabled, and only then (async-hooks-timers.ts places them beside the timers). Native async
// functions stay native; the transform carries their context. These carry it through what calls a function for later.

import { carrier } from './carrier.js'
import type { Frame, Replacement } from './carrier.js'

type Fn = (this: unknown, ...args: unknown[]) => unknown

/** A reaction of a `then` run in the frame of the code that called `then`. */
function reaction (held: Frame, fn: unknown): unknown {
  if (typeof fn !== 'function') return fn
  return function (value: unknown): unknown {
    return carrier.scoped(held, () => {
      try {
        return carrier.t((fn as Fn)(value))
      } catch (error) {
        carrier.failed(error)
        throw error
      }
    })
  }
}

export function replacements (): Replacement[] {
  const promise = Promise.prototype
  const generator = Object.getPrototypeOf(async function * () {}.prototype) as object
  return [
    {
      target: promise,
      name: 'then',
      wrap: (original, on) => function then (this: unknown, onFulfilled: unknown, onRejected: unknown): unknown {
        if (!on()) return Reflect.apply(original, this, [onFulfilled, onRejected])
        const trigger = typeof this === 'object' && this !== null ? carrier.promiseIds.get(this) : undefined
        const held = carrier.born('PROMISE', {}, trigger ?? carrier.current().asyncId)
        const made = Reflect.apply(original, this, [reaction(held, onFulfilled), reaction(held, onRejected)]) as object
        if (held !== carrier.current()) carrier.promiseIds.set(made, held.asyncId)
        return made
      }
    },
    {
      target: Promise,
      name: 'resolve',
      wrap: (original, on) => function resolve (this: unknown, value: unknown): unknown {
        return Reflect.apply(original, this, [on() && this === Promise ? carrier.t(value) : value])
      }
    },
    {
      target: Promise,
      name: 'reject',
      wrap: (original, on) => function reject (this: unknown, reason: unknown): unknown {
        if (on()) carrier.failed(reason)
        return Reflect.apply(original, this, [reason])
      }
    },
    ...['next', 'return', 'throw'].map((name): Replacement => ({
      target: generator,
      name,
      wrap: (original) => function (this: unknown, ...args: unknown[]): unknown {
        return carrier.resuming(this, name, () => Reflect.apply(original, this, args))
      }
    }))
  ]
}
