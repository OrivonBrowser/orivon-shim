// `async_hooks.AsyncResource`: a unit of work an app tells the hooks about. It captures the table of
// `AsyncLocalStorage` stores when it is made and restores it in `runInAsyncScope` and `bind`, so a callback bound
// inside `run` sees the store when it is called later. Derived from Node 24.11.1's lib/async_hooks.js (MIT,
// Node.js contributors); async-hooks-registry.ts says what differs.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { currentFrame, emitDestroy, emitInit, hasHooks, hooksEnabled, newAsyncId, runInScope, type Stores } from './async-hooks-registry.js'

/** What a resource that may be collected before `emitDestroy` is called remembers of itself, without holding it. */
interface DestroyState { readonly asyncId: number, destroyed: boolean }

let collected: FinalizationRegistry<DestroyState> | undefined

/** Tells the hooks about a resource nothing holds any more and `emitDestroy` never ended, as Node does when it collects one. */
function registerCollection (resource: object, state: DestroyState): void {
  collected ??= new FinalizationRegistry<DestroyState>((held) => { if (!held.destroyed) emitDestroy(held.asyncId) })
  collected.register(resource, state)
}

let warnedAsyncResource = false

/** Node's DEP0172, once for the whole page: the `asyncResource` property of a bound function is deprecated, to be read or written. */
function warnAsyncResourceProperty (): void {
  if (warnedAsyncResource) return
  warnedAsyncResource = true
  const host = (globalThis as { process?: { noDeprecation?: boolean, emitWarning?: (warning: string, type: string, code: string) => void } }).process
  if (host?.noDeprecation !== true) host?.emitWarning?.('The asyncResource property on bound functions is deprecated', 'DeprecationWarning', 'DEP0172')
}

export class AsyncResource {
  readonly #stores: Stores
  readonly #asyncId: number
  readonly #triggerId: number
  #destroy: DestroyState | undefined

  constructor (type: string, options: number | { triggerAsyncId?: number, requireManualDestroy?: boolean } = {}) {
    if (typeof type !== 'string') throw invalidArgType('type', 'of type string', type)
    let triggerAsyncId: number | undefined
    let requireManualDestroy = false
    if (typeof options === 'number') {
      triggerAsyncId = options
    } else {
      triggerAsyncId = options.triggerAsyncId === undefined ? currentFrame().asyncId : options.triggerAsyncId
      requireManualDestroy = !!options.requireManualDestroy
    }
    // Unlike the embedder's init, a resource does not take null as the trigger.
    if (!Number.isSafeInteger(triggerAsyncId) || triggerAsyncId < -1) {
      throw codedError(RangeError, 'ERR_INVALID_ASYNC_ID', `Invalid triggerAsyncId value: ${String(triggerAsyncId)}`)
    }
    this.#stores = currentFrame().stores
    this.#asyncId = newAsyncId()
    this.#triggerId = triggerAsyncId

    if (hasHooks('init')) {
      if (hooksEnabled() && type.length === 0) throw codedError(TypeError, 'ERR_ASYNC_TYPE', `Invalid name for async "type": ${type}`)
      emitInit(this.#asyncId, type, this.#triggerId, this)
    }
    if (!requireManualDestroy && hasHooks('destroy')) {
      this.#destroy = { asyncId: this.#asyncId, destroyed: false }
      registerCollection(this, this.#destroy)
    }
  }

  runInAsyncScope<This, Args extends unknown[], R> (fn: (this: This, ...args: Args) => R, thisArg?: This, ...args: Args): R {
    return runInScope(this.#stores, this.#asyncId, this.#triggerId, this, () => Reflect.apply(fn, thisArg, args) as R)
  }

  emitDestroy (): this {
    if (this.#destroy !== undefined) this.#destroy.destroyed = true
    emitDestroy(this.#asyncId)
    return this
  }

  asyncId (): number { return this.#asyncId }
  triggerAsyncId (): number { return this.#triggerId }

  bind<F extends (...args: never[]) => unknown> (fn: F, thisArg?: unknown): F & { asyncResource: AsyncResource } {
    if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn)
    let bound: (...args: unknown[]) => unknown
    if (thisArg === undefined) {
      const resource = this
      bound = function (this: unknown, ...args: unknown[]): unknown {
        return resource.runInAsyncScope(fn as unknown as (...rest: unknown[]) => unknown, this, ...args)
      }
    } else {
      // As Node builds it: a bound `runInAsyncScope`, so it is named for it and has no prototype.
      bound = Function.prototype.bind.call(this.runInAsyncScope, this, fn, thisArg) as (...args: unknown[]) => unknown
    }
    let self: AsyncResource = this
    // orivon:locked-global -- `bound` is the function an app is handed, never a page global; Node gives a bound function its `length` read-only
    Object.defineProperties(bound, {
      length: { configurable: true, enumerable: false, value: fn.length, writable: false },
      // The two accessors of Node's `deprecate`: both named `deprecated`, taking no declared parameter, and warning DEP0172 once.
      asyncResource: {
        configurable: true,
        enumerable: true,
        get: function deprecated (): AsyncResource { warnAsyncResourceProperty(); return self },
        set: function deprecated (...value: [AsyncResource]): void { warnAsyncResourceProperty(); self = value[0] }
      }
    })
    return bound as unknown as F & { asyncResource: AsyncResource }
  }

  static bind<F extends (...args: never[]) => unknown> (fn: F, type?: string, thisArg?: unknown): F & { asyncResource: AsyncResource } {
    return resourceOf(type || fn.name || 'bound-anonymous-fn').bind(fn, thisArg)
  }
}

/** The resource `AsyncResource.bind` makes, built here so the class body never names its own class: a bundler that renames such a class changes its `name`. */
function resourceOf (type: string): AsyncResource {
  return new AsyncResource(type)
}
