// The emitter every Electron object in this folder is (`seams.ts` says which, and what a neighbour may rely on).
// It is Node's `EventEmitter` as far as an app can tell; tests/emitter.test.ts runs each case on both and holds the
// answers equal. Three things differ on purpose: the listeners are kept under a symbol no key of the object shows;
// no warning is printed when an event passes the listener limit; and a `removeListener` listener is always given
// the function the app registered, where Node gives its own wrapper for a `once` listener that has just run on an
// event with other listeners.

import type { Emitter, EventName, Listener } from './seams.js'

interface Entry {
  readonly listener: Listener
  readonly once: boolean
  /** A `once` entry already called, which an emit that started before it was removed must skip. */
  fired: boolean
}

type Events = Map<EventName, Entry[]>

// An ordinary property and not a private field: `this` is a Proxy when a member is called through the wrapper that
// refuses unknown members (`unimplemented.ts`), and a Proxy has no private fields. A read or a write on the Proxy
// lands on the object behind it, so both sides share one table. Under a symbol, so `Object.keys`, `for in` and
// `JSON.stringify` of an Electron object show the object's own members and nothing of the emitter.
const EVENTS = Symbol('orivon.electron.events')
const LIMIT = Symbol('orivon.electron.listenerLimit')
const WATCHER = Symbol('orivon.electron.listenerWatcher')

/** What the shim is told of an emitter's listeners. It is kept beside the table and not as a listener in it, so an app's `removeAllListeners` cannot take it away. */
export interface ListenerWatcher {
  /** Before a listener of `event` is added. */
  adding?: (event: EventName) => void
  /** After listeners of `event` are removed. */
  removed?: (event: EventName) => void
}

interface Holder { [EVENTS]?: Events, [LIMIT]?: number, [WATCHER]?: ListenerWatcher[] }

export function watchListeners (emitter: object, watcher: ListenerWatcher): void {
  const holder = emitter as Holder
  holder[WATCHER] = [...holder[WATCHER] ?? [], watcher]
}

function watchers (emitter: object): ListenerWatcher[] { return (emitter as Holder)[WATCHER] ?? [] }


/** The table of `emitter`, made on first use so an object that never ran the constructor works too. */
function eventsOf (emitter: object): Events {
  const holder = emitter as Holder
  let events = holder[EVENTS]
  if (events === undefined) {
    events = new Map()
    holder[EVENTS] = events
  }
  return events
}

/** Node's wording for a value of the wrong type, as far as a listener argument meets it. */
function received (value: unknown): string {
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'object') return `an instance of ${(value as object).constructor?.name ?? 'Object'}`
  const text = typeof value === 'string' ? `'${value}'` : String(value)
  return `type ${typeof value} (${text})`
}

function checkListener (listener: unknown): asserts listener is Listener {
  if (typeof listener === 'function') return
  const error = new TypeError(`The "listener" argument must be of type function. Received ${received(listener)}`)
  throw Object.assign(error, { code: 'ERR_INVALID_ARG_TYPE' })
}

function unhandled (value: unknown): Error {
  if (value instanceof Error) return value
  let shown: string
  try { shown = typeof value === 'string' ? `'${value}'` : JSON.stringify(value) ?? String(value) } catch { shown = String(value) }
  return Object.assign(new Error(`Unhandled error. (${shown})`), { code: 'ERR_UNHANDLED_ERROR', context: value })
}

/** Adds one listener, last or first. `newListener` is emitted before it is in, so a listener of that event which adds one for the same event goes ahead of it. */
function add<T extends EventEmitter> (emitter: T, event: EventName, listener: Listener, once: boolean, first: boolean): T {
  checkListener(listener)
  const events = eventsOf(emitter)
  if (events.has('newListener')) emitter.emit('newListener', event, listener)
  for (const watcher of watchers(emitter)) watcher.adding?.(event)
  const entry: Entry = { listener, once, fired: false }
  const list = events.get(event)
  if (list === undefined) events.set(event, [entry])
  else if (first) list.unshift(entry)
  else list.push(entry)
  return emitter
}

/** Removes the entry at `at`, then tells `removeListener` when something listens for it. */
function take (emitter: EventEmitter, event: EventName, list: Entry[], at: number): void {
  const events = eventsOf(emitter)
  const [entry] = list.splice(at, 1)
  if (list.length === 0 && events.get(event) === list) events.delete(event)
  for (const watcher of watchers(emitter)) watcher.removed?.(event)
  if (entry !== undefined && events.has('removeListener')) emitter.emit('removeListener', event, entry.listener)
}

// Every member reaches the table through a function above and never through a private member of the class, for
// the reason the table is a property: `this` may be a Proxy, or an object the constructor never ran on.
export class EventEmitter implements Emitter {
  on (event: EventName, listener: Listener): this { return add(this, event, listener, false, false) }
  addListener (event: EventName, listener: Listener): this { return add(this, event, listener, false, false) }
  once (event: EventName, listener: Listener): this { return add(this, event, listener, true, false) }
  prependListener (event: EventName, listener: Listener): this { return add(this, event, listener, false, true) }
  prependOnceListener (event: EventName, listener: Listener): this { return add(this, event, listener, true, true) }

  off (event: EventName, listener: Listener): this { return this.removeListener(event, listener) }

  removeListener (event: EventName, listener: Listener): this {
    checkListener(listener)
    const list = eventsOf(this).get(event)
    if (list === undefined) return this
    for (let at = list.length - 1; at >= 0; at--) {
      if ((list[at] as Entry).listener !== listener) continue
      take(this, event, list, at)
      break
    }
    return this
  }

  /** `which` is a rest parameter because Node tells `removeAllListeners()` from `removeAllListeners(undefined)`: the second names an event nobody uses. */
  removeAllListeners (...which: [event?: EventName]): this {
    const events = eventsOf(this)
    const event = which[0] as EventName
    if (!events.has('removeListener')) {
      const gone = which.length === 0 ? [...events.keys()] : events.has(event) ? [event] : []
      for (const name of gone) events.delete(name)
      for (const name of gone) for (const watcher of watchers(this)) watcher.removed?.(name)
      return this
    }
    if (which.length === 0) {
      for (const name of [...events.keys()]) if (name !== 'removeListener') this.removeAllListeners(name)
      return this.removeAllListeners('removeListener')
    }
    const list = events.get(event)
    while (list !== undefined && list.length > 0) take(this, event, list, list.length - 1)
    return this
  }

  emit (event: EventName, ...args: unknown[]): boolean {
    const list = eventsOf(this).get(event)
    if (list === undefined || list.length === 0) {
      if (event === 'error') throw unhandled(args[0])
      return false
    }
    for (const entry of [...list]) {
      if (entry.once) {
        if (entry.fired) continue
        entry.fired = true
        const current = eventsOf(this).get(event)
        const at = current === undefined ? -1 : current.indexOf(entry)
        if (current !== undefined && at !== -1) take(this, event, current, at)
      }
      entry.listener.apply(this, args)
    }
    return true
  }

  listenerCount (event: EventName): number { return eventsOf(this).get(event)?.length ?? 0 }
  listeners (event: EventName): Listener[] { return (eventsOf(this).get(event) ?? []).map((entry) => entry.listener) }
  eventNames (): EventName[] { return [...eventsOf(this).keys()] }

  /** Kept and answered, never acted on: there is no leak warning to raise. */
  setMaxListeners (limit: number): this {
    if (typeof limit !== 'number') {
      const error = new TypeError(`The "setMaxListeners" argument must be of type number. Received ${received(limit)}`)
      throw Object.assign(error, { code: 'ERR_INVALID_ARG_TYPE' })
    }
    if (limit < 0 || Number.isNaN(limit)) {
      const error = new RangeError(`The value of "setMaxListeners" is out of range. It must be >= 0. Received ${String(limit)}`)
      throw Object.assign(error, { code: 'ERR_OUT_OF_RANGE' })
    }
    ;(this as Holder)[LIMIT] = limit
    return this
  }

  getMaxListeners (): number { return (this as Holder)[LIMIT] ?? 10 }
}
