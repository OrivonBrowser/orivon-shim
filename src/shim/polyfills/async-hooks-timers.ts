// The page's timer functions, wrapped so a callback runs as the resource that scheduled it: `setTimeout` and
// `setInterval` (a `Timeout`), `setImmediate` (an `Immediate`), `process.nextTick` (a `TickObject`) and
// `queueMicrotask` (a `Microtask`). A wrapper emits `init` for the resource, runs the callback in the context the
// scheduling code had (its `AsyncLocalStorage` stores) under its own async id, with `before` and `after` around it,
// and emits `destroy` after a one-shot's callback and on `clear*`. That is what lets an enabled hook see these
// resources and a store survive them.
//
// The wrappers are plain assignments on the global object and on `process`, made only while something needs them:
// the first enabled hook that holds a callback, or the first `AsyncLocalStorage` that stores a value. Nothing is
// replaced at import. They come off when the last such need ends, each only if the global still holds the wrapper
// (what another party installed since stays, and the wrapper left under it passes every call straight through).
// A function an app took before they went on (`const { setTimeout } = globalThis`) is never seen, and neither are
// the calls the shim makes on the originals it holds itself (globals.ts); `require('timers')` and `require('process')`
// read the globals at call time, so they are.

import { replacements } from '../async-context/replacements.js'
import { carrier } from '../async-context/carrier.js'
import { currentFrame, emitDestroy, emitInit, isTracked, newAsyncId, runInScope, untracked, watchHooks } from './async-hooks-registry.js'
import { AsyncResource } from './async-resource.js'

type Fn = (this: unknown, ...args: unknown[]) => unknown

/** What a wrapper remembers of a timer or an immediate it made. */
interface Tracked {
  readonly asyncId: number
  /** True once `destroy` was emitted: a one-shot after its callback, or any timer once cleared. */
  destroyed: boolean
}

const objectRecords = new WeakMap<object, Tracked>()
const primitiveRecords = new Map<unknown, Tracked>()

function recordOf (handle: unknown): Tracked | undefined {
  return typeof handle === 'object' && handle !== null ? objectRecords.get(handle) : primitiveRecords.get(handle)
}

function keep (handle: unknown, record: Tracked): void {
  if (typeof handle === 'object' && handle !== null) objectRecords.set(handle, record)
  else primitiveRecords.set(handle, record)
}

/** Ends the record: `destroy` goes out once, and a handle that is a number is forgotten. */
function end (handle: unknown, record: Tracked): void {
  if (record.destroyed) return
  record.destroyed = true
  if (typeof handle !== 'object' || handle === null) primitiveRecords.delete(handle)
  emitDestroy(record.asyncId)
}

interface Install {
  /** False once the wrappers came off but could not be removed: a wrapper that stays passes every call through. */
  on: boolean
}

/** The wrapper of a function that takes a callback and answers a handle, for `setTimeout`, `setInterval` and `setImmediate`. */
function scheduler (original: Fn, install: Install, type: 'Timeout' | 'Immediate', repeats: boolean): Fn {
  return function (this: unknown, callback: unknown, ...rest: unknown[]): unknown {
    if (!install.on || !isTracked() || typeof callback !== 'function') return Reflect.apply(original, this, [callback, ...rest])
    const asyncId = newAsyncId()
    const { stores, asyncId: triggerId } = currentFrame()
    const record: Tracked = { asyncId, destroyed: false }
    let resource: object = {}
    let handle: unknown
    const run = function (this: unknown, ...args: unknown[]): unknown {
      try {
        return runInScope(stores, asyncId, triggerId, resource, () => Reflect.apply(callback, this, args))
      } finally {
        if (!repeats) end(handle, record)
      }
    }
    handle = Reflect.apply(original, this, [run, ...rest])
    if (typeof handle === 'object' && handle !== null) resource = handle
    keep(handle, record)
    emitInit(asyncId, type, triggerId, resource)
    return handle
  }
}

/** The wrapper of `clearTimeout`, `clearInterval` and `clearImmediate`: the timer is gone, so its resource is destroyed. */
function canceller (original: Fn, install: Install): Fn {
  return function (this: unknown, handle?: unknown): unknown {
    const record = install.on ? recordOf(handle) : undefined
    const result = Reflect.apply(original, this, [handle])
    if (record !== undefined) end(handle, record)
    return result
  }
}

function nextTickWrapper (original: Fn, install: Install): Fn {
  return function (this: unknown, callback: unknown, ...args: unknown[]): unknown {
    if (!install.on || !isTracked() || typeof callback !== 'function') return Reflect.apply(original, this, [callback, ...args])
    const asyncId = newAsyncId()
    const { stores, asyncId: triggerId } = currentFrame()
    const tick = { callback, args: args.length > 0 ? args : undefined }
    const run = (): void => {
      try {
        runInScope(stores, asyncId, triggerId, tick, () => Reflect.apply(callback, undefined, args))
      } finally {
        emitDestroy(asyncId)
      }
    }
    // The shim's own nextTick queues a microtask through the global: that one is the same tick, not a second resource.
    const result = untracked(() => Reflect.apply(original, this, [run]))
    emitInit(asyncId, 'TickObject', triggerId, tick)
    return result
  }
}

function microtaskWrapper (original: Fn, install: Install): Fn {
  return function (this: unknown, callback: unknown): unknown {
    if (!install.on || !isTracked() || typeof callback !== 'function') return Reflect.apply(original, this, [callback])
    const resource = Object.assign(new AsyncResource('Microtask', { requireManualDestroy: true }), { callback })
    return Reflect.apply(original, this, [(): void => {
      resource.runInAsyncScope(() => {
        try {
          Reflect.apply(callback, undefined, [])
        } finally {
          resource.emitDestroy()
        }
      })
    }])
  }
}

/** A wrapper that looks like what it wraps: the name, the length and the properties an app reads off it (`util.promisify.custom`). */
function lookLike (wrapper: Fn, original: Fn): Fn {
  Object.assign(wrapper, original)
  Object.defineProperty(wrapper, 'name', { value: original.name, configurable: true })
  Object.defineProperty(wrapper, 'length', { value: original.length, configurable: true })
  return wrapper
}

/** An object whose functions are replaced by name: the global object, or `process`. */
type Holder = Record<string, unknown>

interface Placed {
  readonly target: Holder
  readonly name: string
  readonly original: Fn
  readonly wrapper: Fn
}

let install: Install | undefined
let placed: Placed[] = []

function place (target: Holder | undefined, name: string, wrap: (original: Fn, install: Install) => Fn, now: Install): void {
  const original = target?.[name]
  if (target === undefined || typeof original !== 'function') return
  const wrapper = lookLike(wrap(original as Fn, now), original as Fn)
  try {
    target[name] = wrapper
  } catch {
    return
  }
  placed.push({ target, name, original: original as Fn, wrapper })
}

function putOn (): void {
  const now: Install = { on: true }
  install = now
  const globals = globalThis as unknown as Holder
  place(globals, 'setTimeout', (original, ours) => scheduler(original, ours, 'Timeout', false), now)
  place(globals, 'setInterval', (original, ours) => scheduler(original, ours, 'Timeout', true), now)
  place(globals, 'setImmediate', (original, ours) => scheduler(original, ours, 'Immediate', false), now)
  place(globals, 'clearTimeout', canceller, now)
  place(globals, 'clearInterval', canceller, now)
  place(globals, 'clearImmediate', canceller, now)
  place(globals, 'queueMicrotask', microtaskWrapper, now)
  place(globals.process as Holder | undefined, 'nextTick', nextTickWrapper, now)
  carrier.activate(replacements)
}

function takeOff (): void {
  if (install !== undefined) {
    install.on = false
    carrier.deactivate()
  }
  install = undefined
  for (const { target, name, original, wrapper } of placed) if (target[name] === wrapper) target[name] = original
  placed = []
}

let hooksNeedThem = false
let storagesNeedThem = 0

function settle (): void {
  const wanted = hooksNeedThem || storagesNeedThem > 0
  if (wanted && install === undefined) putOn()
  else if (!wanted && install !== undefined) takeOff()
}

watchHooks((anyCallback) => {
  hooksNeedThem = anyCallback
  settle()
})

/** An `AsyncLocalStorage` now holds a store somewhere the timers must carry it: the wrappers go on, and stay until `releaseStorage` is called as often. */
export function retainStorage (): void {
  storagesNeedThem++
  settle()
}

/** An `AsyncLocalStorage` was disabled: the wrappers come off when nothing else needs them. */
export function releaseStorage (): void {
  if (storagesNeedThem > 0) storagesNeedThem--
  settle()
}

/** True while the page's timer functions are the wrappers. */
export function timersWrapped (): boolean { return install !== undefined }
