// The registry behind `async_hooks`: the hooks `createHook` makes and enables, the async ids, the execution
// context a callback runs in (the ids, the resource and the table of `AsyncLocalStorage` stores), and the emit
// functions that tell every enabled hook. async-hooks.ts, async-resource.ts and async-hooks-timers.ts share it.
//
// Derived from Node 24.11.1's lib/internal/async_hooks.js and lib/async_hooks.js (MIT, Node.js contributors):
// the hook arrays that enable() and disable() change on a copy while a callback is running, the order the hooks
// are told in, and the messages of the errors. What differs is stated where it does:
//
//  - A hook callback that throws is fatal in Node, which prints it and exits the process. A page has no process
//    to end, and one bad hook must not break the operation it observes: the throw is reported as an uncaught
//    error in a later tick (uncaught.ts), the remaining hooks are still told, and the operation goes on.
//  - `destroy` reaches the hooks in a microtask after the call that queued it, where Node's arrives from the
//    event loop's next phase. Both are asynchronous, after the callback that ended the resource.
//  - Nothing here reaches the engine. What is reported of promises is what carrier.ts and replacements.ts see: an
//    `await` and the own promise of a function that awaits, `new Promise` in code the build read, `then`,
//    `Promise.resolve` and `Promise.reject`.

import { carrier } from '../async-context/carrier.js'
import type { Frame, Stores } from '../async-context/carrier.js'
import { codedError } from '../node-errors.js'
import { throwUncaught } from '../uncaught.js'

export type { Frame, Stores }

let lastAsyncId = carrier.current().asyncId

/** The context the running code is in. */
export function currentFrame (): Frame { return carrier.current() }

/** The next async id; the first an app can take is 2, as in Node's entry script. */
export function newAsyncId (): number { return ++lastAsyncId }

/** Replaces the table of stores of the running context, for the rest of the scope it is in: `enterWith`. */
export function setStores (stores: Stores): void { carrier.enter({ ...carrier.current(), stores }) }

/**
 * Runs `fn` with `store` as the store of `key`, then puts `prior` back: `AsyncLocalStorage#run`. What `fn` entered for
 * another storage stays, as in Node.
 */
export function runWithStore<R> (key: object, store: unknown, prior: unknown, fn: () => R): R {
  const saved = carrier.current()
  const made: Frame = { ...saved, stores: new Map(saved.stores).set(key, store) }
  carrier.put(made)
  const size = made.stores.size
  try {
    return fn()
  } finally {
    const now = carrier.current()
    // `fn` entered no store and disabled none: the context from before is the answer, and no task is left to clean.
    if (now === made && made.stores.size === size) carrier.put(saved)
    else carrier.enter({ ...now, stores: new Map(now.stores).set(key, prior) })
  }
}

/** Runs `fn` in `next` and puts back the context that was there, whatever `fn` does. */
export function runInFrame<R> (next: Frame, fn: () => R): R { return carrier.within(next, fn) }

/**
 * Runs `fn` as the code of the resource `asyncId`: the context is its own, the enabled hooks hear `before` first and
 * `after` last, and the context that was there is put back. Node's emitBefore, the callback and emitAfter.
 */
export function runInScope<R> (stores: Stores, asyncId: number, triggerId: number, resource: object, fn: () => R): R {
  const saved = carrier.current()
  carrier.put({ stores, asyncId, triggerId, resource })
  try {
    tell('before', asyncId)
    return fn()
  } finally {
    tell('after', asyncId)
    carrier.put(saved)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Hooks

type HookKind = 'init' | 'before' | 'after' | 'destroy' | 'promiseResolve'
type HookFunction = (...args: unknown[]) => void

const kInit = Symbol('init')
const kBefore = Symbol('before')
const kAfter = Symbol('after')
const kDestroy = Symbol('destroy')
const kPromiseResolve = Symbol('promiseResolve')
const kNoPromiseHook = Symbol('kNoPromiseHook')

const SYMBOLS = { init: kInit, before: kBefore, after: kAfter, destroy: kDestroy, promiseResolve: kPromiseResolve } as const
const KINDS: readonly HookKind[] = ['init', 'before', 'after', 'destroy', 'promiseResolve']

export interface HookCallbacks {
  init?: (asyncId: number, type: string, triggerAsyncId: number, resource: object) => void
  before?: (asyncId: number) => void
  after?: (asyncId: number) => void
  destroy?: (asyncId: number) => void
  promiseResolve?: (asyncId: number) => void
}

/** The enabled hooks in the order they were enabled, and how many of them hold a callback of each kind. */
interface Active {
  array: AsyncHook[]
  counts: Record<HookKind, number>
}

const emptyCounts = (): Record<HookKind, number> => ({ init: 0, before: 0, after: 0, destroy: 0, promiseResolve: 0 })

let active: Active = { array: [], counts: emptyCounts() }
/** While a hook callback runs, what enable() and disable() change: a copy that becomes the active set after the last callback returns. */
let pending: Active | null = null
let callDepth = 0

const totalOf = (set: Active): number => KINDS.reduce((sum, kind) => sum + set.counts[kind], 0)

/** The set enable() and disable() work on: the active one, or the copy while a callback is running. */
function editable (): Active {
  if (callDepth === 0) return active
  pending ??= { array: [...active.array], counts: { ...active.counts } }
  return pending
}

let onActivity: (anyCallback: boolean) => void = () => {}

/**
 * Tells `listener` whenever the enabled hooks go from holding no callback to holding one, and back. The shim's timer
 * wrappers install on the first and come off on the second; nothing else follows how many hooks there are.
 */
export function watchHooks (listener: (anyCallback: boolean) => void): void { onActivity = listener }

/** True once an enabled hook holds a callback of `kind`. */
export function hasHooks (kind: HookKind): boolean { return active.counts[kind] > 0 }

/** True while any enabled hook holds any callback (Node's enabledHooksExist). */
export function hooksEnabled (): boolean { return totalOf(active) > 0 }

export class AsyncHook {
  declare [kInit]: HookFunction | undefined
  declare [kBefore]: HookFunction | undefined
  declare [kAfter]: HookFunction | undefined
  declare [kDestroy]: HookFunction | undefined
  declare [kPromiseResolve]: HookFunction | undefined
  declare [kNoPromiseHook]: boolean

  constructor ({ init, before, after, destroy, promiseResolve }: HookCallbacks) {
    if (init !== undefined && typeof init !== 'function') throw codedError(TypeError, 'ERR_ASYNC_CALLBACK', 'hook.init must be a function')
    if (before !== undefined && typeof before !== 'function') throw codedError(TypeError, 'ERR_ASYNC_CALLBACK', 'hook.before must be a function')
    if (after !== undefined && typeof after !== 'function') throw codedError(TypeError, 'ERR_ASYNC_CALLBACK', 'hook.after must be a function')
    if (destroy !== undefined && typeof destroy !== 'function') throw codedError(TypeError, 'ERR_ASYNC_CALLBACK', 'hook.destroy must be a function')
    if (promiseResolve !== undefined && typeof promiseResolve !== 'function') throw codedError(TypeError, 'ERR_ASYNC_CALLBACK', 'hook.promiseResolve must be a function')
    this[kInit] = init as HookFunction | undefined
    this[kBefore] = before as HookFunction | undefined
    this[kAfter] = after as HookFunction | undefined
    this[kDestroy] = destroy as HookFunction | undefined
    this[kPromiseResolve] = promiseResolve as HookFunction | undefined
    this[kNoPromiseHook] = false
  }

  enable (): this {
    const set = editable()
    if (set.array.includes(this)) return this
    const before = totalOf(set)
    for (const kind of KINDS) if (this[SYMBOLS[kind]] !== undefined) set.counts[kind]++
    set.array.push(this)
    if (before === 0 && totalOf(set) > 0) onActivity(true)
    return this
  }

  disable (): this {
    const set = editable()
    const at = set.array.indexOf(this)
    if (at === -1) return this
    const before = totalOf(set)
    for (const kind of KINDS) if (this[SYMBOLS[kind]] !== undefined) set.counts[kind]--
    set.array.splice(at, 1)
    if (before > 0 && totalOf(set) === 0) onActivity(false)
    return this
  }
}

export function createHook (callbacks: HookCallbacks): AsyncHook { return new AsyncHook(callbacks) }

/** Reports what a hook callback threw, as the uncaught error it is, where no hook can see the call that carries it. */
function reportHookError (error: unknown): void {
  untracked(() => { throwUncaught(error) })
}

/** Calls every enabled hook's callback of `kind`, in the order the hooks were enabled, with the hook as `this`. */
function tell (kind: HookKind, ...args: unknown[]): void {
  if (active.counts[kind] === 0) return
  const symbol = SYMBOLS[kind]
  callDepth++
  try {
    for (let i = 0; i < active.array.length; i++) {
      const callback = active.array[i]![symbol]
      if (typeof callback !== 'function') continue
      try {
        Reflect.apply(callback, active.array[i], args)
      } catch (error) {
        reportHookError(error)
      }
    }
  } finally {
    callDepth--
  }
  if (callDepth === 0 && pending !== null) {
    active = pending
    pending = null
  }
}

/** Node's emitInit: a resource of `type` now exists, made by the code `triggerAsyncId` names. */
export function emitInit (asyncId: number, type: string, triggerAsyncId: number, resource: object): void {
  tell('init', asyncId, type, triggerAsyncId, resource)
}

const queuedDestroys: number[] = []
let flushQueued = false

/** Tells the hooks that `asyncId` is gone. They hear it in a microtask, so never inside the call that ended the resource. */
export function emitDestroy (asyncId: number): void {
  if (!hasHooks('destroy') || !(asyncId > 0)) return
  queuedDestroys.push(asyncId)
  if (flushQueued) return
  flushQueued = true
  // Untracked: a patched `then` would report a resource of its own for this, and its destroy would queue the next one.
  untracked(() => {
    void Promise.resolve().then(() => {
      flushQueued = false
      for (const id of queuedDestroys.splice(0)) tell('destroy', id)
    })
  })
}

/** Tells `destroy` for a promise when the engine collects it, which is when Node does. */
const collected = new FinalizationRegistry<number>(emitDestroy)

/** Takes what a timer's callback threw, and answers whether it did: `domain`, while it binds one. */
let thrownTaker: ((error: unknown) => boolean) | undefined

export function takeThrows (taker: (error: unknown) => boolean): void { thrownTaker = taker }

export function takeThrown (error: unknown): boolean { return thrownTaker?.(error) === true }

// ---------------------------------------------------------------------------------------------------------------
// Work the registry must not see

/** Runs `fn` with the timer wrappers passing everything straight through: what it schedules is the shim's own, never a resource to report. */
export function untracked<R> (fn: () => R): R { return carrier.untracked(fn) }

/** False inside `untracked`. */
export function isTracked (): boolean { return carrier.tracked() }

carrier.bridge = {
  enabled: hooksEnabled,
  newId: newAsyncId,
  init: emitInit,
  before: (asyncId) => { tell('before', asyncId) },
  after: (asyncId) => { tell('after', asyncId) },
  destroy: emitDestroy,
  resolve: (asyncId) => { tell('promiseResolve', asyncId) },
  collect: (promise, asyncId) => { if (hasHooks('destroy')) collected.register(promise, asyncId) }
}
