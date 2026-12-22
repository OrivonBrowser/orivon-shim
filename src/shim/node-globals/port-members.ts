// The members Node's global `MessagePort` and `BroadcastChannel` have and a page's lack, added to the platform's own
// classes where they are missing, never replacing one. `on` and its partners are Node's `NodeEventTarget`
// (lib/internal/event_target.js): a listener of `message` or `messageerror` gets the value and not the event, one added
// twice is added once, and `on('message')` starts the port. `ref`, `unref` and `hasRef` keep what Node reports: a page
// has no event loop to hold open.
//
// The page's port fires no `close` on the end that closed it, so a port given a `close` listener gets a `close` of its
// own (an own property of that object alone) which calls the platform's and then dispatches the event. The other end's
// `close` is the platform's own to fire.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'

type Listener = ((value: unknown) => unknown) | { handleEvent: (value: unknown) => unknown }
interface Entry { readonly run: EventListener, readonly once: boolean }
interface State {
  readonly lists: Map<string, Map<Listener, Entry>>
  /** What `ref()` or `unref()` last said; undefined before either. */
  refd: boolean | undefined
  closed: boolean
  maxListeners: number
}

const states = new WeakMap<object, State>()
/** The argument `emit` was given, for the event it dispatches under a type that carries no value of its own. */
const emitted = new WeakMap<Event, unknown>()

const VALUE_TYPES: ReadonlySet<string> = new Set(['message', 'messageerror'])

function stateOf (target: object): State {
  let state = states.get(target)
  if (state === undefined) states.set(target, state = { lists: new Map(), refd: undefined, closed: false, maxListeners: 10 })
  return state
}

/** The platform's own `close`, taken off the port when it is first asked to tell of it. */
function watchClose (port: EventTarget): void {
  const own = port as unknown as { close?: () => void }
  const platform = own.close
  if (typeof platform !== 'function' || Object.hasOwn(port, 'close')) return
  const close = function close (this: unknown, callback?: unknown): void {
    const state = stateOf(port)
    if (typeof callback === 'function') add(port, 'close', callback as Listener, true)
    Reflect.apply(platform, port, [])
    if (state.closed) return
    state.closed = true
    setTimeout(() => { port.dispatchEvent(new Event('close')) }, 0)
  }
  // orivon:locked-global -- `port` is one port object a program subscribed to, never a page global
  Object.defineProperty(port, 'close', { value: close, writable: true, enumerable: false, configurable: true })
}

function add (target: EventTarget, type: unknown, listener: unknown, once: boolean): void {
  // Node warns and does nothing for these.
  if (listener === undefined || listener === null) return
  if (typeof listener !== 'function' && typeof listener !== 'object') throw invalidArgType('listener', 'an instance of EventListener', listener)
  const name = String(type)
  const state = stateOf(target)
  let list = state.lists.get(name)
  if (list === undefined) state.lists.set(name, list = new Map())
  const known = listener as Listener
  if (list.has(known)) return
  const run = (event: Event): void => {
    if (once) remove(target, name, known)
    const value = emitted.has(event) ? emitted.get(event) : VALUE_TYPES.has(name) ? (event as MessageEvent).data as unknown : event
    if (typeof known === 'function') Reflect.apply(known, target, [value])
    else known.handleEvent(value)
  }
  list.set(known, { run, once })
  if (name === 'close') watchClose(target)
  target.addEventListener(name, run)
  if (VALUE_TYPES.has(name)) (target as unknown as { start?: () => void }).start?.()
}

function remove (target: EventTarget, type: unknown, listener: unknown): void {
  const name = String(type)
  const list = states.get(target)?.lists.get(name)
  const entry = list?.get(listener as Listener)
  if (entry === undefined) return
  list!.delete(listener as Listener)
  if (list!.size === 0) states.get(target)!.lists.delete(name)
  target.removeEventListener(name, entry.run)
}

const count = (target: object, type: unknown): number => states.get(target)?.lists.get(String(type))?.size ?? 0

const eventTargetMembers = {
  on (this: EventTarget, type: unknown, listener: unknown) { add(this, type, listener, false); return this },
  addListener (this: EventTarget, type: unknown, listener: unknown) { add(this, type, listener, false); return this },
  once (this: EventTarget, type: unknown, listener: unknown) { add(this, type, listener, true); return this },
  off (this: EventTarget, type: unknown, listener: unknown) { remove(this, type, listener); return this },
  removeListener (this: EventTarget, type: unknown, listener: unknown) { remove(this, type, listener); return this },
  removeAllListeners (this: EventTarget, type?: unknown) {
    const lists = states.get(this)?.lists
    for (const name of type === undefined ? Array.from(lists?.keys() ?? []) : [String(type)]) {
      for (const listener of Array.from(lists?.get(name)?.keys() ?? [])) remove(this, name, listener)
    }
    return this
  },
  emit (this: EventTarget, type: unknown, arg?: unknown): boolean {
    if (typeof type !== 'string') throw invalidArgType('type', 'of type string', type)
    const had = count(this, type) > 0
    const event = VALUE_TYPES.has(type) ? new MessageEvent(type, { data: arg }) : new Event(type)
    if (!VALUE_TYPES.has(type)) emitted.set(event, arg)
    this.dispatchEvent(event)
    return had
  },
  eventNames (this: EventTarget) { return Array.from(states.get(this)?.lists.keys() ?? []) },
  listenerCount (this: EventTarget, type: unknown) { return count(this, type) },
  setMaxListeners (this: EventTarget, n: unknown): void {
    if (typeof n !== 'number') throw invalidArgType('n', 'of type number', n)
    if (!(n >= 0)) throw outOfRangeError('n', '>= 0', n)
    stateOf(this).maxListeners = n
  },
  getMaxListeners (this: EventTarget): number { return states.get(this)?.maxListeners ?? 10 }
}

const portMembers = {
  ...eventTargetMembers,
  ref (this: EventTarget): void { watchClose(this); const state = stateOf(this); if (!state.closed) state.refd = true },
  unref (this: EventTarget): void { watchClose(this); stateOf(this).refd = false },
  hasRef (this: object): boolean {
    const state = states.get(this)
    if (state?.closed === true) return false
    const listening = count(this, 'message') > 0 || (this as { onmessage?: unknown }).onmessage != null
    return state?.refd ?? listening
  }
}

const channelMembers = {
  ref (this: object) { return this },
  unref (this: object) { return this }
}

function addMissing (prototype: object, members: object): void {
  for (const [name, value] of Object.entries(members)) {
    if (name in prototype) continue
    // orivon:locked-global -- `prototype` is a platform class's prototype, given a member it lacks with the attributes a class method has
    Object.defineProperty(prototype, name, { value, writable: true, enumerable: false, configurable: true })
  }
}

/** Adds Node's members to these two classes, where each exists and lacks them. */
export function addPortMembers (Port: { prototype: object } | undefined, Channel: { prototype: object } | undefined): void {
  if (Port !== undefined) addMissing(Port.prototype, portMembers)
  if (Channel !== undefined) addMissing(Channel.prototype, channelMembers)
}
