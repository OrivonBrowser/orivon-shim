// `EventEmitter` as Node 24.11.1's `events` has it: the same function (callable without `new`, so
// `EventEmitter.call(this)` in a constructor works, as readable-stream does), the same `_events` / `_eventsCount` /
// `_maxListeners` and the same two own symbols on an instance, the same prototype methods, the same errors, and the
// three mechanisms that sit in `emit`: an 'error' with no listener throws Node's ERR_UNHANDLED_ERROR for a value that
// is not an Error, a promise a listener returns is caught when `captureRejections` is on and routed to the
// `Symbol.for('nodejs.rejection')` method or to 'error', and listeners of `EventEmitter.errorMonitor` hear every
// 'error' first.
//
// `errorMonitor` and the default of `captureRejections` are read off the function as they stand when an emitter is
// made or emits, so whichever part of the module defines them (events.ts) is the one the mechanism answers to.
//
// What Node's `events` does that a page cannot, and what is done instead:
// - A failed 'error' event carries Node's `kEnhanceStackBeforeInspector` hook; only Node's own fatal-exception report
//   reads it, so here it is a property nothing reads.
// - A leak warning goes through `process.emitWarning`, the page's.

import { inspect } from './util.js'
import { unhandledError, validateBoolean, validateFunction, validateNumber } from './events-validate.js'

type Listener = ((...args: unknown[]) => unknown) & { listener?: Listener }
type Slot = Listener | (Listener[] & { warned?: boolean }) | undefined
type Store = Record<string | symbol, Slot>

/** An emitter's own state, which `_events` and its siblings make visible in Node as well. */
interface Internals {
  _events: Store | undefined
  _eventsCount: number
  _maxListeners: number | undefined
  [kShapeMode]: boolean
  [kCapture]: boolean
  [kRejection]?: (error: unknown, type: string | symbol, ...args: unknown[]) => void
  emit: (type: string | symbol, ...args: unknown[]) => boolean
  on: (type: string | symbol, listener: Listener) => this
  addListener: (type: string | symbol, listener: Listener) => this
  once: (type: string | symbol, listener: Listener) => this
  prependListener: (type: string | symbol, listener: Listener) => this
  prependOnceListener: (type: string | symbol, listener: Listener) => this
  removeListener: (type: string | symbol, listener: Listener) => this
  off: (type: string | symbol, listener: Listener) => this
  removeAllListeners: (type?: string | symbol) => this
  listeners: (type: string | symbol) => Listener[]
  rawListeners: (type: string | symbol) => Listener[]
  listenerCount: (type: string | symbol, listener?: Listener) => number
  eventNames: () => Array<string | symbol>
  setMaxListeners: (n: number) => this
  getMaxListeners: () => number
  constructor: { name: string }
}

interface EmitterOptions { captureRejections?: boolean }

/** What the constructor, called or constructed, and its statics are. */
interface EmitterFunction {
  (this: Internals, options?: EmitterOptions): void
  new (options?: EmitterOptions): Internals
  EventEmitter: EmitterFunction
  prototype: Internals
  init: (this: Internals, options?: EmitterOptions) => void
  listenerCount: (emitter: Internals, type: string | symbol) => number
  defaultMaxListeners: number
  /** Defined by events.ts: the symbol a listener of it hears each 'error' on, and the default of the `captureRejections` option. */
  errorMonitor?: symbol
  captureRejections?: boolean
}

const kCapture = Symbol('kCapture')
const kShapeMode = Symbol('shapeMode')
/** Node's `Symbol.for('nodejs.rejection')`: the method an emitter may have to take the rejection of a listener's promise. */
const kRejection = Symbol.for('nodejs.rejection')
const kEnhanceStackBeforeInspector = Symbol('kEnhanceStackBeforeInspector')

/**
 * Creates a new `EventEmitter` instance.
 * Its statics are assigned below, so what `Function#length` and the name say is what Node's function says.
 */
function EventEmitter (this: Internals, options?: EmitterOptions): void {
  Emitter.init.call(this, options)
}
const Emitter = EventEmitter as unknown as EmitterFunction

// Backwards-compat with node 0.10.x
Emitter.EventEmitter = Emitter

// orivon:locked-global -- the target is the emitter's own prototype, never a page global
Object.defineProperty(Emitter.prototype, kCapture, { value: false, writable: true, enumerable: false })

Emitter.prototype._events = undefined
Emitter.prototype._eventsCount = 0
Emitter.prototype._maxListeners = undefined

// By default EventEmitters will print a warning if more than 10 listeners are added to one. This is a useful default
// which helps finding memory leaks.
let defaultMaxListeners = 10

// orivon:locked-global -- the target is the emitter's own constructor, never a page global
Object.defineProperty(Emitter, 'defaultMaxListeners', {
  enumerable: true,
  get: function () {
    return defaultMaxListeners
  },
  set: function (arg: unknown) {
    validateNumber(arg, 'defaultMaxListeners', 0)
    defaultMaxListeners = arg
  }
})

// If you're updating this function definition, please also update any re-definitions, such as the one in the Domain module.
Emitter.init = function (this: Internals, options?: EmitterOptions) {
  if (this._events === undefined || this._events === (Object.getPrototypeOf(this) as Internals)._events) {
    this._events = { __proto__: null } as unknown as Store
    this._eventsCount = 0
    this[kShapeMode] = false
  } else {
    this[kShapeMode] = true
  }

  this._maxListeners ||= undefined

  if (options?.captureRejections) {
    validateBoolean(options.captureRejections, 'options.captureRejections')
    this[kCapture] = Boolean(options.captureRejections)
  } else {
    // Assigning the kCapture property directly saves an expensive prototype lookup in a very sensitive hot path.
    this[kCapture] = Emitter.prototype[kCapture] || Emitter.captureRejections === true
  }
}

function addCatch (that: Internals, promise: unknown, type: string | symbol, args: unknown[]): void {
  if (!that[kCapture]) return

  // Handle Promises/A+ spec, then could be a getter that throws on second use.
  try {
    const then = (promise as { then?: unknown }).then

    if (typeof then === 'function') {
      then.call(promise, undefined, function (error: unknown) {
        // The callback is called with nextTick to avoid a follow-up rejection from this promise.
        globalThis.process.nextTick(emitUnhandledRejectionOrErr, that, error, type, args)
      })
    }
  } catch (error) {
    that.emit('error', error)
  }
}

function emitUnhandledRejectionOrErr (ee: Internals, error: unknown, type: string | symbol, args: unknown[]): void {
  if (typeof ee[kRejection] === 'function') {
    ee[kRejection](error, type, ...args)
  } else {
    // We have to disable the capture rejections mechanism, otherwise we might end up in an infinite loop.
    const prev = ee[kCapture]

    // If the error handler throws, it is not catchable and it will end up in 'uncaughtException'. We restore the
    // previous value of kCapture in case the uncaughtException is present and the exception is handled.
    try {
      ee[kCapture] = false
      ee.emit('error', error)
    } finally {
      ee[kCapture] = prev
    }
  }
}

/** Increases the max listeners of the event emitter. */
Emitter.prototype.setMaxListeners = function setMaxListeners (this: Internals, n: number) {
  validateNumber(n, 'setMaxListeners', 0)
  this._maxListeners = n
  return this
} as never

function _getMaxListeners (that: Internals): number {
  if (that._maxListeners === undefined) return Emitter.defaultMaxListeners
  return that._maxListeners
}

/** Returns the current max listener value for the event emitter. */
Emitter.prototype.getMaxListeners = function getMaxListeners (this: Internals) {
  return _getMaxListeners(this)
} as never

/** What Node's inspector shows of an uncaught 'error' event: where the error was made, then where it was emitted. */
function enhanceStackTrace (this: Internals, error: Error, own: { stack?: string }): string {
  let ctorInfo = ''
  try {
    const { name } = this.constructor
    if (name !== 'EventEmitter') ctorInfo = ` on ${name} instance`
  } catch {
    // Continue regardless of error.
  }
  const sep = `\nEmitted 'error' event${ctorInfo} at:\n`

  // Node 24.11.1 looks for the lines the two stacks share and gets nothing back to fold them by, so it folds none.
  const ownStack = String(own.stack).split('\n').slice(1)

  return `${String(error.stack)}${sep}${ownStack.join('\n')}`
}

/** Synchronously calls each of the listeners registered for the event. */
Emitter.prototype.emit = function emit (this: Internals, type: string | symbol, ...args: unknown[]): boolean {
  let doError = (type === 'error')

  const events = this._events
  if (events !== undefined) {
    const monitor = Emitter.errorMonitor
    if (doError && monitor !== undefined && events[monitor] !== undefined) this.emit(monitor, ...args)
    doError &&= events.error === undefined
  } else if (!doError) return false

  // If there is no 'error' event listener then throw.
  if (doError) {
    let er: unknown
    if (args.length > 0) er = args[0]
    if (er instanceof Error) {
      try {
        const capture: { stack?: string } = {}
        Error.captureStackTrace(capture, Emitter.prototype.emit)
        // orivon:locked-global -- the target is the error being thrown, never a page global
        Object.defineProperty(er, kEnhanceStackBeforeInspector, {
          value: enhanceStackTrace.bind(this, er, capture),
          configurable: true
        })
      } catch {
        // Continue regardless of error.
      }

      // Note: The comments on the `throw` lines are intentional, they show up in Node's output if this results in an
      // unhandled exception.
      throw er // Unhandled 'error' event
    }

    let stringifiedEr: unknown
    try {
      stringifiedEr = inspect(er)
    } catch {
      stringifiedEr = er
    }

    // At least give some kind of context to the user
    const err = unhandledError(stringifiedEr)
    ;(err as { context?: unknown }).context = er
    throw err // Unhandled 'error' event
  }

  const handler = (events as Store)[type]

  if (handler === undefined) return false

  if (typeof handler === 'function') {
    const result = handler.apply(this, args)

    // We check if result is undefined first because that is the most common case so we do not pay any perf penalty
    if (result !== undefined && result !== null) {
      addCatch(this, result, type, args)
    }
  } else {
    const len = handler.length
    const listeners = arrayClone(handler)
    for (let i = 0; i < len; ++i) {
      const result = (listeners[i] as Listener).apply(this, args)

      // We check if result is undefined first because that is the most common case so we do not pay any perf penalty.
      // This code is duplicated because extracting it away would make it non-inlineable.
      if (result !== undefined && result !== null) {
        addCatch(this, result, type, args)
      }
    }
  }

  return true
}

/** `[EventEmitter]`, `[Foo]`: how Node's inspector names an object it will not open (`depth: -1`). */
function bracketed (target: object): string {
  for (let holder: object | null = target; holder !== null; holder = Object.getPrototypeOf(holder) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(holder, 'constructor')
    const ctor = descriptor?.value as { name?: unknown, prototype?: unknown } | undefined
    if (typeof ctor === 'function' && typeof ctor.name === 'string' && ctor.name !== '' && target instanceof (ctor as unknown as new () => unknown)) {
      const tag = (target as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag]
      return typeof tag === 'string' && tag !== '' && tag !== ctor.name ? `[${ctor.name} [${tag}]]` : `[${ctor.name}]`
    }
  }
  return '[Object: null prototype]'
}

function _addListener (target: Internals, type: string | symbol, listener: Listener, prepend: boolean): Internals {
  let m
  let events
  let existing

  validateFunction(listener, 'listener')

  events = target._events
  if (events === undefined) {
    events = target._events = { __proto__: null } as unknown as Store
    target._eventsCount = 0
  } else {
    // To avoid recursion in the case that type === "newListener"! Before adding it to the listeners, first emit "newListener".
    if (events.newListener !== undefined) {
      target.emit('newListener', type, listener.listener ?? listener)

      // Re-assign `events` because a newListener handler could have caused the this._events to be assigned to a new object
      events = target._events as Store
    }
    existing = events[type]
  }

  if (existing === undefined) {
    // Optimize the case of one listener. Don't need the extra array object.
    events[type] = listener
    ++target._eventsCount
  } else {
    if (typeof existing === 'function') {
      // Adding the second element, need to change to array.
      existing = events[type] =
        prepend ? [listener, existing] : [existing, listener]
      // If we've already got an array, just append.
    } else if (prepend) {
      existing.unshift(listener)
    } else {
      existing.push(listener)
    }

    // Check for listener leak
    m = _getMaxListeners(target)
    const list = existing as Listener[] & { warned?: boolean }
    if (m > 0 && list.length > m && list.warned !== true) {
      list.warned = true
      // No error code for this since it is a Warning
      const w = Object.assign(new Error(
        `Possible EventEmitter memory leak detected. ${list.length} ${String(type)} listeners ` +
        `added to ${bracketed(target)}. MaxListeners is ${m}. Use emitter.setMaxListeners() to increase limit`
      ), { name: 'MaxListenersExceededWarning', emitter: target, type, count: list.length })
      globalThis.process.emitWarning(w)
    }
  }

  return target
}

/** Adds a listener to the event emitter. */
Emitter.prototype.addListener = function addListener (this: Internals, type: string | symbol, listener: Listener) {
  return _addListener(this, type, listener, false)
} as never

Emitter.prototype.on = Emitter.prototype.addListener

/** Adds the `listener` function to the beginning of the listeners array. */
Emitter.prototype.prependListener = function prependListener (this: Internals, type: string | symbol, listener: Listener) {
  return _addListener(this, type, listener, true)
} as never

interface OnceState { fired: boolean, wrapFn: Listener | undefined, target: Internals, type: string | symbol, listener: Listener }

function onceWrapper (this: OnceState, ...args: unknown[]): unknown {
  if (!this.fired) {
    this.target.removeListener(this.type, this.wrapFn as Listener)
    this.fired = true
    if (args.length === 0) return this.listener.call(this.target)
    return this.listener.apply(this.target, args)
  }
  return undefined
}

function _onceWrap (target: Internals, type: string | symbol, listener: Listener): Listener {
  const state: OnceState = { fired: false, wrapFn: undefined, target, type, listener }
  const wrapped = onceWrapper.bind(state) as Listener
  wrapped.listener = listener
  state.wrapFn = wrapped
  return wrapped
}

/** Adds a one-time `listener` function to the event emitter. */
Emitter.prototype.once = function once (this: Internals, type: string | symbol, listener: Listener) {
  validateFunction(listener, 'listener')

  this.on(type, _onceWrap(this, type, listener))
  return this
} as never

/** Adds a one-time `listener` function to the beginning of the listeners array. */
Emitter.prototype.prependOnceListener = function prependOnceListener (this: Internals, type: string | symbol, listener: Listener) {
  validateFunction(listener, 'listener')

  this.prependListener(type, _onceWrap(this, type, listener))
  return this
} as never

/** Removes the specified `listener` from the listeners array. */
Emitter.prototype.removeListener = function removeListener (this: Internals, type: string | symbol, listener: Listener) {
  validateFunction(listener, 'listener')

  const events = this._events
  if (events === undefined) return this

  const list = events[type]
  if (list === undefined) return this

  if (list === listener || (list as Listener).listener === listener) {
    this._eventsCount -= 1

    if (this[kShapeMode]) {
      events[type] = undefined
    } else if (this._eventsCount === 0) {
      this._events = { __proto__: null } as unknown as Store
    } else {
      delete events[type]
      if (events.removeListener !== undefined) { this.emit('removeListener', type, (list as Listener).listener || listener) }
    }
  } else if (typeof list !== 'function') {
    let position = -1

    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] === listener || (list[i] as Listener).listener === listener) {
        position = i
        break
      }
    }

    if (position < 0) return this

    if (position === 0) list.shift()
    else {
      spliceOne(list, position)
    }

    if (list.length === 1) events[type] = list[0] as Listener

    if (events.removeListener !== undefined) this.emit('removeListener', type, listener)
  }

  return this
} as never

Emitter.prototype.off = Emitter.prototype.removeListener

/** Removes all listeners from the event emitter. (Only removes listeners for a specific event name if specified as `type`). */
Emitter.prototype.removeAllListeners = function removeAllListeners (this: Internals, type?: string | symbol) {
  const events = this._events
  if (events === undefined) return this

  // Not listening for removeListener, no need to emit
  if (events.removeListener === undefined) {
    if (arguments.length === 0) {
      this._events = { __proto__: null } as unknown as Store
      this._eventsCount = 0
    } else if (events[type as string | symbol] !== undefined) {
      if (--this._eventsCount === 0) this._events = { __proto__: null } as unknown as Store
      else delete events[type as string | symbol]
    }
    this[kShapeMode] = false
    return this
  }

  // Emit removeListener for all listeners on all events
  if (arguments.length === 0) {
    for (const key of Reflect.ownKeys(events)) {
      if (key === 'removeListener') continue
      this.removeAllListeners(key)
    }
    this.removeAllListeners('removeListener')
    this._events = { __proto__: null } as unknown as Store
    this._eventsCount = 0
    this[kShapeMode] = false
    return this
  }

  const listeners = events[type as string | symbol]

  if (typeof listeners === 'function') {
    this.removeListener(type as string, listeners)
  } else if (listeners !== undefined) {
    // LIFO order
    for (let i = listeners.length - 1; i >= 0; i--) {
      this.removeListener(type as string, listeners[i] as Listener)
    }
  }

  return this
} as never

function _listeners (target: Internals, type: string | symbol, unwrap: boolean): Listener[] {
  const events = target._events

  if (events === undefined) return []

  const evlistener = events[type]
  if (evlistener === undefined) return []

  if (typeof evlistener === 'function') return unwrap ? [evlistener.listener || evlistener] : [evlistener]

  return unwrap ? unwrapListeners(evlistener) : arrayClone(evlistener)
}

/** Returns a copy of the array of listeners for the event name specified as `type`. */
Emitter.prototype.listeners = function listeners (this: Internals, type: string | symbol) {
  return _listeners(this, type, true)
} as never

/** Returns a copy of the array of listeners and wrappers for the event name specified as `type`. */
Emitter.prototype.rawListeners = function rawListeners (this: Internals, type: string | symbol) {
  return _listeners(this, type, false)
} as never

/** Returns the number of listeners listening to the event name specified as `type`. Only the prototype's takes a listener. */
Emitter.listenerCount = function (emitter: Internals, type: string | symbol) {
  if (typeof emitter.listenerCount === 'function') {
    return emitter.listenerCount(type)
  }
  return listenerCount.call(emitter, type)
}

Emitter.prototype.listenerCount = listenerCount

/** Returns the number of listeners listening to event name specified as `type`, of `listener` alone when it is given. */
function listenerCount (this: Internals, type: string | symbol, listener?: Listener): number {
  const events = this._events

  if (events !== undefined) {
    const evlistener = events[type]

    if (typeof evlistener === 'function') {
      if (listener != null) {
        return listener === evlistener || listener === evlistener.listener ? 1 : 0
      }

      return 1
    } else if (evlistener !== undefined) {
      if (listener != null) {
        let matching = 0

        for (let i = 0, l = evlistener.length; i < l; i++) {
          if (evlistener[i] === listener || (evlistener[i] as Listener).listener === listener) {
            matching++
          }
        }

        return matching
      }

      return evlistener.length
    }
  }

  return 0
}

/** Returns an array listing the events for which the emitter has registered listeners. */
Emitter.prototype.eventNames = function eventNames (this: Internals) {
  return this._eventsCount > 0 ? Reflect.ownKeys(this._events as Store) : []
} as never

function arrayClone<T> (arr: T[]): T[] {
  // At least since V8 8.3, this implementation is faster than the previous which always used a simple for-loop
  switch (arr.length) {
    case 2: return [arr[0] as T, arr[1] as T]
    case 3: return [arr[0] as T, arr[1] as T, arr[2] as T]
    case 4: return [arr[0] as T, arr[1] as T, arr[2] as T, arr[3] as T]
    case 5: return [arr[0] as T, arr[1] as T, arr[2] as T, arr[3] as T, arr[4] as T]
    case 6: return [arr[0] as T, arr[1] as T, arr[2] as T, arr[3] as T, arr[4] as T, arr[5] as T]
  }
  return arr.slice()
}

function unwrapListeners (arr: Listener[]): Listener[] {
  const ret = arrayClone(arr)
  for (let i = 0; i < ret.length; ++i) {
    const orig = (ret[i] as Listener).listener
    if (typeof orig === 'function') ret[i] = orig
  }
  return ret
}

/** Removes the element at `index` and closes the gap: `splice` without the array it returns. */
function spliceOne (list: unknown[], index: number): void {
  for (; index + 1 < list.length; index++) list[index] = list[index + 1]
  list.pop()
}

export { Emitter as EventEmitter, kCapture }
export type { EmitterFunction, EmitterOptions }
