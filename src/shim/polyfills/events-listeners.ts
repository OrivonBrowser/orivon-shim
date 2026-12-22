// What `events` reads and sets about the listeners of an emitter or an EventTarget: `getEventListeners`,
// `getMaxListeners` and the static `setMaxListeners`.
//
// A platform EventTarget keeps its listeners where a page cannot read them and has no leak warning, so for one of
// them: `getEventListeners` answers an empty list, `setMaxListeners` keeps the count on the target under Node's own
// symbol and `getMaxListeners` reads it back (an AbortSignal that was given none reads 0, as Node's does, and any
// other target the default), and no warning is ever raised for a target.

import { EventEmitter } from './events-emitter.js'
import { invalidArgType, isEventTarget, validateNumber } from './events-validate.js'

/** Where Node keeps the number of listeners an EventTarget tolerates, and whether it has warned. */
export const kMaxEventTargetListeners = Symbol('events.maxEventTargetListeners')
export const kMaxEventTargetListenersWarned = Symbol('events.maxEventTargetListenersWarned')

const LISTENERS_SLOT: unique symbol = Symbol.for('orivon.events.listeners') as never

interface Counted { _maxListeners?: number | undefined, getMaxListeners: () => number }
type Slots = Record<symbol, unknown> & { [LISTENERS_SLOT]?: (target: unknown, type: string | symbol) => unknown[] }

/** The count an emitter tolerates: its own, else the default shared by every emitter. */
function maxOf (that: Counted): number {
  if (that._maxListeners === undefined) return EventEmitter.defaultMaxListeners
  return that._maxListeners
}

/** Returns a copy of the array of listeners for the event name specified as `type`. */
export function getEventListeners (emitterOrTarget: unknown, type: string | symbol): unknown[] {
  const target = emitterOrTarget as { listeners?: (type: string | symbol) => unknown[] }
  // First check if EventEmitter.
  if (typeof target.listeners === 'function') return target.listeners(type)
  // A bundle whose code names `getEventListeners` records them from its start (event-target-listeners.ts).
  if (isEventTarget(emitterOrTarget)) return (globalThis as unknown as Slots)[LISTENERS_SLOT]?.(emitterOrTarget, type) ?? []
  throw invalidArgType('emitter', ['EventEmitter', 'EventTarget'], emitterOrTarget)
}

/** Returns the max listeners set. */
export function getMaxListeners (emitterOrTarget: unknown): number {
  const target = emitterOrTarget as (Counted & Slots) | null | undefined
  if (typeof target?.getMaxListeners === 'function') return maxOf(target)
  const kept = target?.[kMaxEventTargetListeners]
  if (typeof kept === 'number') return kept
  if (isEventTarget(emitterOrTarget)) return typeof AbortSignal === 'function' && emitterOrTarget instanceof AbortSignal ? 0 : EventEmitter.defaultMaxListeners
  throw invalidArgType('emitter', ['EventEmitter', 'EventTarget'], emitterOrTarget)
}

/** A function passed on as it is: given as an argument, a function expression stays anonymous, as Node's `setMaxListeners` is. */
const anonymous = <F extends (...args: never[]) => unknown>(fn: F): F => fn

/** Sets the max listeners: of each target given, or the default of every emitter when none is. */
export const setMaxListeners = anonymous(function (n: number = EventEmitter.defaultMaxListeners, ...eventTargets: unknown[]): void {
  validateNumber(n, 'setMaxListeners', 0)
  if (eventTargets.length === 0) {
    EventEmitter.defaultMaxListeners = n
    return
  }
  for (let i = 0; i < eventTargets.length; i++) {
    const target = eventTargets[i] as { setMaxListeners?: (n: number) => void } & Slots
    if (isEventTarget(target)) {
      target[kMaxEventTargetListeners] = n
      target[kMaxEventTargetListenersWarned] = false
    } else if (typeof target.setMaxListeners === 'function') {
      target.setMaxListeners(n)
    } else {
      throw invalidArgType('eventTargets', ['EventEmitter', 'EventTarget'], target)
    }
  }
})
