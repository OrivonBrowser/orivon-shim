// What is put in place of the promise functions, and of an async generator's next, return and throw, while a storage
// holds a store or a hook is enabled, and only then (async-hooks-timers.ts places them beside the timers). Native async
// functions stay native; the transform carries their context. These carry it through what calls a function for later.

import { carrier } from './carrier.js'
import type { Frame, Replacement } from './carrier.js'

type Fn = (this: unknown, ...args: unknown[]) => unknown

/** What the two reactions of one `then` share: the resource the derived promise is, known once that promise is made. */
interface Derived {
  frame: Frame
  /** Set while a hook hears of the derived promise. */
  settled?: () => void
}

/** A reaction of a `then` run in the frame of the code that called `then`. */
function reaction (derived: Derived, fn: unknown, passing: boolean): unknown {
  if (typeof fn !== 'function') return fn
  return function (value: unknown): unknown {
    return carrier.scoped(derived.frame, () => {
      try {
        return carrier.t((fn as Fn)(value))
      } catch (error) {
        // A rejection that only passes through keeps the frame it failed in.
        if (!passing) carrier.failed(error)
        throw error
      } finally {
        derived.settled?.()
      }
    })
  }
}

// What the engine does with a reaction that is not a function, one turn each, so a hook hears the derived promise settle.
const passValue = (value: unknown): unknown => value
const passReason = (reason: unknown): never => { throw reason }

/** `init`, `promiseResolve` and, once collected, `destroy` for a promise a static made already settled. */
function settledAtBirth (made: unknown): void {
  const bridge = carrier.hooking()
  if (bridge === undefined || typeof made !== 'object' || made === null) return
  const { asyncId } = carrier.born('PROMISE', made)
  carrier.promiseIds.set(made, asyncId)
  bridge.collect(made, asyncId)
  bridge.resolve(asyncId)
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
        const derived: Derived = { frame: carrier.current() }
        const bridge = carrier.hooking()
        const hooked = bridge !== undefined
        const fulfilled = hooked && typeof onFulfilled !== 'function' ? passValue : onFulfilled
        const rejected = hooked && typeof onRejected !== 'function' ? passReason : onRejected
        const made = Reflect.apply(original, this, [reaction(derived, fulfilled, fulfilled === passValue), reaction(derived, rejected, rejected === passReason)]) as object
        if (bridge === undefined) return made
        carrier.parents.set(made, this as object)
        derived.frame = carrier.born('PROMISE', made, trigger ?? derived.frame.asyncId)
        const { asyncId } = derived.frame
        carrier.promiseIds.set(made, asyncId)
        bridge.collect(made, asyncId)
        derived.settled = () => { carrier.bridge?.resolve(asyncId) }
        return made
      }
    },
    {
      target: Promise,
      name: 'resolve',
      wrap: (original, on) => function resolve (this: unknown, value: unknown): unknown {
        if (!on() || this !== Promise) return Reflect.apply(original, this, [value])
        const made = Reflect.apply(original, this, [carrier.t(value)])
        if (made !== value) settledAtBirth(made)
        return made
      }
    },
    {
      target: Promise,
      name: 'reject',
      wrap: (original, on) => function reject (this: unknown, reason: unknown): unknown {
        if (!on()) return Reflect.apply(original, this, [reason])
        carrier.failed(reason)
        const made = Reflect.apply(original, this, [reason])
        if (this === Promise) settledAtBirth(made)
        return made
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
