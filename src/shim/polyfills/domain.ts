// `domain` module target (module-map.ts): Node 24.11.1's `lib/domain.js` (MIT, Node.js contributors), with its
// primordials written as the methods they call. A domain binds the errors thrown inside `run`, `bind` and `intercept`,
// and inside what a bound callback schedules, to its own 'error' event.
//
// EVALUATING THIS MODULE CHANGES NOTHING. The shared runtime evaluates every module at the start of every app, and what
// Node's module does as it loads would wrap every timer of every app (an `async_hooks` hook), flip `EventEmitter.usingDomains`
// for all of them, take the uncaught-exception capture callback and replace two `EventEmitter` methods. Here that is done
// by `install`, the first time a `Domain` is made, so an app that never makes one pays nothing and sees nothing. Three
// differences follow from that and are the only ones in the module's own logic:
//  - `process.domain` is a plain `null` until then (Node's is a getter and a setter over the same `null`);
//  - an app that took the capture callback before its first `Domain` hears `ERR_DOMAIN_CALLBACK_NOT_AVAILABLE` from
//    `new Domain()`, where Node throws it from `require('domain')`;
//  - the stack appended to the error `process.setUncaughtExceptionCaptureCallback` throws points at the first `Domain`,
//    where Node's points at the `require`.
//
// What carries a domain, and what does not. Implicit binding is an `async_hooks` hook (`init` marks a resource made while a
// domain is active, `before` and `after` enter and leave it), so it follows what that module reports: an `AsyncResource`, a
// timer, an immediate, a tick, a microtask, a `then` and an `await` of code the build read. A throw from a timer, which
// the page would report to its own error handling, is handed to `process._fatalException`, which is where the domain takes
// errors from, as it does for one from a tick, an immediate and an event handler; a rejection nobody
// handled goes there inside the domain it was made in. An I/O callback carries one only where the shim's handle keeps the
// context it was made in. What Node's `_errorHandler` ends, the domains a throw left entered, the page's `error` event
// ends. `useDomainTrampoline` and the DEP0097 warning of `MakeCallback` belong to native code, which a page has none of.

import { carrier } from '../async-context/carrier.js'
import { takeThrows, untracked } from './async-hooks-registry.js'
import { EventEmitter } from 'events'
import { createHook } from 'async_hooks'
import { registerBuiltin } from './cjs-builtins.js'
import { nodeError, unhandledError } from './events-validate.js'
import { pinNames } from '../pin-names.js'

/** A reference that does not keep its target alive until `incRef` is called, as Node's `internal/util` `WeakReference`. */
class WeakReference<T extends object> {
  readonly #weak: WeakRef<T>
  #strong: T | null = null
  #refCount = 0

  constructor (object: T) {
    this.#weak = new WeakRef(object)
  }

  incRef (): number {
    this.#refCount++
    if (this.#refCount === 1) {
      const derefed = this.#weak.deref()
      if (derefed !== undefined) this.#strong = derefed
    }
    return this.#refCount
  }

  decRef (): number {
    this.#refCount--
    if (this.#refCount === 0) this.#strong = null
    return this.#refCount
  }

  get (): T | undefined {
    return this.#weak.deref()
  }
}

type Fn = (...args: unknown[]) => unknown
type Er = unknown

/** The members of `EventEmitter` the domain module reads and replaces. */
interface Emitters {
  usingDomains: boolean
  init: (this: object, options?: unknown) => void
  prototype: { emit: (this: Emitting, ...args: unknown[]) => boolean }
}

/** An emitter as `emit` sees it. */
interface Emitting {
  domain?: Domain | null
  listenerCount: (type: string | symbol) => number
  emit: (type: string | symbol, ...args: unknown[]) => boolean
}

/** The part of the page's `process` the module uses. */
interface DomainProcess {
  domain: Domain | null | undefined
  on: (event: string, listener: (...args: never[]) => void) => unknown
  prependListener: (event: string, listener: (...args: never[]) => void) => unknown
  removeListener: (event: string, listener: (...args: never[]) => void) => unknown
  listeners: (event: string) => Array<(...args: never[]) => void>
  setUncaughtExceptionCaptureCallback: (callback: ((error: Er) => unknown) | null) => void
  hasUncaughtExceptionCaptureCallback: () => boolean
  _fatalException?: (error: Er) => boolean
}

const kWeak = Symbol('kWeak')

interface DomainModule {
  _stack: Domain[]
  Domain: typeof Domain
  createDomain: () => Domain
  create: () => Domain
  active: Domain | null | undefined
}

/** `Domain` and the rest of the module, as `module.exports` holds them: what `active` and `_stack` say changes as domains are entered. */
const exported = {} as DomainModule

/** The domains entered, innermost last. Node's `exports._stack` is this array, replaced for the span of an 'error' emitted from inside one. */
let stack: Domain[] = []
exported._stack = stack
/** The domain code is running in, the last of `stack`. Node's `exports.active`. */
let active: Domain | null | undefined = null

function setActive (domain: Domain | null | undefined): void {
  exported.active = active = domain
}

function setStack (next: Domain[]): void {
  exported._stack = stack = next
}

/** The types of resource that are a callback of the event loop itself: a timer, an immediate, a tick and a microtask. */
const LOOP_CALLBACKS: ReadonlySet<string> = new Set(['Timeout', 'Immediate', 'TickObject', 'Microtask'])

/**
 * What a callback that ends by throwing needs. Node tells a hook's `after` only when a timer's, a tick's or an immediate's
 * callback returns, so the domain is still entered when `process._fatalException` takes the error. The page tells `after`
 * as the callback unwinds (async-hooks-registry.ts), which leaves the domain before the error is delivered. So the
 * `after` that leaves a domain keeps the stack it left and keeps the capture callback, and the error, if one comes, puts
 * that stack back before it goes to the domain; the next hook event of any kind, or the end of the microtask, drops it.
 * Only the loop's own callbacks do that: `AsyncResource#runInAsyncScope` tells `after` from a `finally` in Node as well, so
 * an error thrown inside the scope finds no domain entered there, and is the program's.
 */
let left: { readonly stack: Domain[] } | null = null

let installed = false
let currentDomain: Domain | null | undefined = null
let setCaptureCallback: (callback: ((error: Er) => unknown) | null) => void = () => {}
let proc: DomainProcess
let domainRequireStack = ''

function updateExceptionCapture (): void {
  if ((left?.stack ?? stack).every((domain) => (domain as unknown as Emitting).listenerCount('error') === 0)) {
    setCaptureCallback(null)
  } else {
    setCaptureCallback(null)
    setCaptureCallback((er) => {
      if (left !== null) {
        // The error is of the callback that just ended: the domains it ran in are entered again for the handler.
        const entered = left.stack
        left = null
        stack.length = 0
        stack.push(...entered)
        const top = stack[stack.length - 1]
        setActive(top)
        proc.domain = top
      }
      return (proc.domain as Domain)._errorHandler(er)
    })
  }
}

/** Forgets the stack the last `after` left, and the capture callback it kept. */
function forgetLeft (): void {
  if (left === null) return
  left = null
  updateExceptionCapture()
}

function domainUncaughtExceptionClear (): void {
  left = null
  stack.length = 0
  setActive(null)
  proc.domain = null
  updateExceptionCapture()
}

/** The part of the page's global object the module listens on: a window, or a worker's scope. */
interface PageEvents {
  addEventListener?: (type: 'error', listener: (event: { target?: unknown }) => void, capture: boolean) => void
}

/**
 * An error the page reports itself (a timer callback, a DOM or `MessagePort` listener, a script) is not taken through
 * `process._fatalException`, so no domain's `_errorHandler` ends the domains it left entered. Node clears the stack for
 * every uncaught error, so here the page's `error` event does. An `error` event of a resource that failed to load is heard
 * in the capture phase too and is no uncaught error: its target is the element, not the page.
 */
function onPageError (event: { target?: unknown }): void {
  const target = event.target
  if (target !== undefined && target !== null && target !== globalThis) return
  domainUncaughtExceptionClear()
}

/** Everything Node's module does as it loads, done once, at the first `Domain`. */
function install (): void {
  if (installed) return
  const host = globalThis.process as unknown as DomainProcess
  // When domains are in use, they claim full ownership of the uncaught exception capture callback.
  if (host.hasUncaughtExceptionCaptureCallback()) {
    throw nodeError(Error, 'ERR_DOMAIN_CALLBACK_NOT_AVAILABLE', 'A callback was registered through process.setUncaughtExceptionCaptureCallback(), which is mutually exclusive with using the `domain` module')
  }
  installed = true
  proc = host

  // Overwrite process.domain with a getter/setter that will allow for more effective optimizations.
  Object.defineProperty(proc, 'domain', {
    enumerable: true,
    configurable: true,
    get (): Domain | null | undefined { return currentDomain },
    set (arg: Domain | null | undefined) { currentDomain = arg }
  })
  currentDomain = null

  /** The resources made inside a domain: its reference, and whether the resource is a callback of the event loop. */
  const pairing = new Map<number, { readonly domain: WeakReference<Domain>, readonly loop: boolean }>()
  const vmPromises = new WeakMap<object, Domain>()
  createHook({
    init (asyncId: number, type: string, _triggerAsyncId: number, resource: object) {
      forgetLeft()
      const current = proc.domain
      if (current !== null && current !== undefined) {
        // If this operation is created while in a domain, let's mark it.
        pairing.set(asyncId, { domain: (current as unknown as Record<symbol, WeakReference<Domain>>)[kWeak]!, loop: LOOP_CALLBACKS.has(type) })
        // Promises from other contexts should not have a domain property as it can be used to escape the sandbox.
        if (type !== 'PROMISE' || resource instanceof Promise) {
          Object.defineProperty(resource, 'domain', {
            configurable: true,
            enumerable: false,
            value: current,
            writable: true
          })
        } else {
          // Because promises from other contexts don't get a domain field, the domain needs to be held alive another way.
          vmPromises.set(resource, current)
        }
      }
    },
    before (asyncId: number) {
      forgetLeft()
      const current = pairing.get(asyncId)
      if (current !== undefined) { // Enter domain for this cb.
        // The domain is taken from the reference, which the resource's `domain` property keeps from being collected; the
        // reference is made strong so that it cannot be collected before the `after` hook.
        current.domain.incRef()
        current.domain.get()?.enter()
      }
    },
    after (asyncId: number) {
      const current = pairing.get(asyncId)
      if (current !== undefined) { // Exit domain for this cb.
        const domain = current.domain.get()
        current.domain.decRef()
        const entered = stack.slice()
        domain?.exit()
        if (domain !== undefined && current.loop) {
          left = { stack: entered }
          updateExceptionCapture()
          // Untracked: a patched `then` would report a resource, and that hook event would forget at once.
          untracked(() => { void Promise.resolve().then(forgetLeft) })
        }
      }
    },
    destroy (asyncId: number) {
      pairing.delete(asyncId) // cleaning up
    }
  }).enable()

  // A rejection is heard by the page in a later task, outside every domain: the one it was made in is remembered by
  // reason, and entered again around the delivery.
  const failedIn = new WeakMap<object, Domain>()
  carrier.failures = {
    note (reason) {
      const current = proc.domain
      if (current !== null && current !== undefined) failedIn.set(reason, current)
    },
    around (reason, deliver) {
      const domain = typeof reason === 'object' && reason !== null ? failedIn.get(reason) : undefined
      domain?.enter()
      try {
        deliver()
      } finally {
        domain?.exit()
      }
    }
  }
  // A timer's throw, which the page would report past `process._fatalException`.
  takeThrows((error) => (left !== null || stack.length > 0) && proc._fatalException?.(error) === true)

  // Get the stack trace at the point where the first `Domain` was made.
  domainRequireStack = new Error('require(`domain`) at this point').stack ?? ''

  const original = host.setUncaughtExceptionCaptureCallback
  setCaptureCallback = (callback) => { original.call(host, callback) }
  host.setUncaughtExceptionCaptureCallback = function (_fn: unknown): never {
    const err = nodeError(Error, 'ERR_DOMAIN_CANNOT_SET_UNCAUGHT_EXCEPTION_CAPTURE', 'The `domain` module is in use, which is mutually exclusive with calling process.setUncaughtExceptionCaptureCallback()')
    err.stack += `\n${'-'.repeat(40)}\n${domainRequireStack}`
    throw err
  }

  host.on('newListener', (name: string, listener: unknown) => {
    if (name === 'uncaughtException' && listener !== domainUncaughtExceptionClear) {
      // Make sure the first listener for `uncaughtException` always clears the domain stack.
      host.removeListener(name, domainUncaughtExceptionClear)
      host.prependListener(name, domainUncaughtExceptionClear)
    }
  })

  host.on('removeListener', (name: string, listener: unknown) => {
    if (name === 'uncaughtException' && listener !== domainUncaughtExceptionClear) {
      // If the domain listener would be the only remaining one, remove it.
      const listeners = host.listeners('uncaughtException')
      if (listeners.length === 1 && listeners[0] === domainUncaughtExceptionClear) host.removeListener(name, domainUncaughtExceptionClear)
    }
  })

  // Capture, so the app's own `error` listeners find no domain left entered by the throw they hear.
  ;(globalThis as unknown as PageEvents).addEventListener?.('error', onPageError, true)

  patchEmitter()
}

/** Overrides the methods of `EventEmitter` that make it domain-aware, and says so in `usingDomains`. */
function patchEmitter (): void {
  const Emitter = EventEmitter as unknown as Emitters
  Emitter.usingDomains = true

  const eventInit = Emitter.init
  Emitter.init = function (this: object, opts?: unknown) {
    Object.defineProperty(this, 'domain', {
      configurable: true,
      enumerable: false,
      value: null,
      writable: true
    })
    if (active && !(this instanceof Domain)) {
      ;(this as { domain: Domain | null | undefined }).domain = active
    }

    return eventInit.call(this, opts)
  }

  const eventEmit = Emitter.prototype.emit
  Emitter.prototype.emit = function emit (this: Emitting, ...args: unknown[]): boolean {
    const domain = this.domain

    const type = args[0] as string | symbol
    const shouldEmitError = type === 'error' && this.listenerCount(type) > 0

    // Just call original `emit` if current EE instance has `error` handler, there's no active domain or this is process.
    if (shouldEmitError || domain === null || domain === undefined || (this as unknown) === proc) {
      return Reflect.apply(eventEmit, this, args)
    }

    if (type === 'error') {
      const er = args.length > 1 && args[1] ? args[1] : unhandledError(undefined)

      if (typeof er === 'object') {
        ;(er as { domainEmitter?: unknown }).domainEmitter = this
        Object.defineProperty(er, 'domain', {
          configurable: true,
          enumerable: false,
          value: domain,
          writable: true
        })
        ;(er as { domainThrown?: boolean }).domainThrown = false
      }

      // Remove the current domain (and its duplicates) from the domains stack and set the active domain to its parent (if
      // any) so that the domain's error handler doesn't run in its own context. This prevents any event emitter created or
      // any exception thrown in that error handler from recursively executing that error handler.
      const origDomainsStack = stack.slice()
      const origActiveDomain = proc.domain

      // Travel the domains stack from top to bottom to find the first domain instance that is not a duplicate of the current
      // active domain.
      let idx = stack.length - 1
      while (idx > -1 && proc.domain === stack[idx]) {
        --idx
      }

      // Change the stack to not contain the current active domain, and only the domains above it on the stack.
      if (idx < 0) {
        stack.length = 0
      } else {
        stack.splice(idx + 1)
      }

      // Change the current active domain.
      if (stack.length > 0) {
        const top = stack[stack.length - 1]
        setActive(top)
        proc.domain = top
      } else {
        setActive(null)
        proc.domain = null
      }

      updateExceptionCapture()

      domain.emit('error', er)

      // Now that the domain's error handler has completed, restore the domains stack and the active domain to their
      // original values.
      setStack(origDomainsStack)
      setActive(origActiveDomain)
      proc.domain = origActiveDomain
      updateExceptionCapture()

      return false
    }

    domain.enter()
    const ret = Reflect.apply(eventEmit, this, args)
    domain.exit()

    return ret
  }
}

class Domain extends EventEmitter {
  declare members: unknown[]
  declare domain: Domain | null | undefined
  declare _errorHandler: (er: Er) => boolean
  declare enter: () => void
  declare exit: () => void
  declare add: (ee: Er) => void
  declare remove: (ee: Er) => void
  declare run: (fn: Fn, ...args: unknown[]) => unknown
  declare intercept: (cb: Fn) => Fn
  declare bind: (cb: Fn) => Fn

  constructor () {
    // Before `super()`, so `EventEmitter.init` is the domain-aware one while this domain is built, as it is in Node.
    install()
    super()

    this.members = []
    ;(this as unknown as Record<symbol, WeakReference<Domain>>)[kWeak] = new WeakReference(this)

    this.on('removeListener', updateExceptionCapture)
    this.on('newListener', updateExceptionCapture)
  }
}

interface DomainInternals {
  members: unknown
  _errorHandler: (this: Domain, er: Er) => boolean
  enter: (this: Domain) => void
  exit: (this: Domain) => void
  add: (this: Domain, ee: Er) => void
  remove: (this: Domain, ee: Er) => void
  run: (this: Domain, fn: Fn, ...args: unknown[]) => unknown
  intercept: (this: Domain, cb: Fn) => Fn
  bind: (this: Domain, cb: Fn) => Fn
}

const prototype = Domain.prototype as unknown as DomainInternals

/** `domain.create()`, and the same function under its other name. */
function createDomain (): Domain {
  return new Domain()
}

exported.Domain = Domain
exported.createDomain = createDomain
exported.create = createDomain
exported.active = active

prototype.members = undefined

// Called by process._fatalException in case an error was thrown.
prototype._errorHandler = function (this: Domain, er: Er): boolean {
  let caught = false

  if ((typeof er === 'object' && er !== null) || typeof er === 'function') {
    Object.defineProperty(er, 'domain', {
      configurable: true,
      enumerable: false,
      value: this,
      writable: true
    })
    ;(er as { domainThrown?: boolean }).domainThrown = true
  }
  // Pop all adjacent duplicates of the currently active domain from the stack. This is done to prevent a domain's error
  // handler to run within the context of itself, and re-entering itself recursively handler as a result of an exception
  // thrown in its context.
  while (active === this) {
    this.exit()
  }

  // The top-level domain-handler is handled separately: its exceptions go to the next handler, not to a try block here.
  if (stack.length === 0) {
    // If there's no error handler, do not emit an 'error' event as this would throw an error, make the process exit, and thus
    // prevent the process 'uncaughtException' event from being emitted if a listener is set.
    if ((this as unknown as Emitting).listenerCount('error') > 0) {
      // Clear the uncaughtExceptionCaptureCallback so that we know that, since the top-level domain is not active anymore, it
      // would be ok to abort on an uncaught exception at this point.
      setCaptureCallback(null)
      try {
        caught = this.emit('error', er)
      } finally {
        updateExceptionCapture()
      }
    }
  } else {
    // Wrap this in a try/catch so we don't get infinite throwing.
    try {
      // One of three things will happen here: there is a handler (caught is true), there is no handler (caught is false), or
      // it throws (caught is false). If caught is false after this, there is no need to exit() the domain, because the
      // process is going to end anyway.
      caught = this.emit('error', er)
    } catch (er2) {
      // The domain error handler threw! See if another domain can catch THIS error, or else crash on the original one.
      updateExceptionCapture()
      if (stack.length) {
        const top = stack[stack.length - 1]
        setActive(top)
        proc.domain = top
        caught = (proc.domain as Domain)._errorHandler(er2)
      } else {
        // Pass on to the next exception handler.
        throw er2
      }
    }
  }

  // Exit all domains on the stack. Uncaught exceptions end the current tick and no domains should be left on the stack
  // between ticks.
  domainUncaughtExceptionClear()

  return caught
}

prototype.enter = function (this: Domain): void {
  left = null
  // Note that this might be a no-op, but we still need to push it onto the stack so that we can pop it later.
  setActive(this)
  proc.domain = this
  stack.push(this)
  updateExceptionCapture()
}

prototype.exit = function (this: Domain): void {
  // Don't do anything if this domain is not on the stack.
  const index = stack.lastIndexOf(this)
  if (index === -1) return

  // Exit all domains until this one.
  stack.splice(index)

  const top = stack.length === 0 ? undefined : stack[stack.length - 1]
  setActive(top)
  proc.domain = top
  updateExceptionCapture()
}

// note: this works for timers as well.
prototype.add = function (this: Domain, ee: Er): void {
  const member = ee as { domain?: Domain | null }
  // If the domain is already added, then nothing left to do.
  if (member.domain === this) return

  // Has a domain already - remove it first.
  if (member.domain) member.domain.remove(ee)

  // Check for circular Domain->Domain links. They cause big issues.
  //
  // For example:
  // var d = domain.create();
  // var e = domain.create();
  // d.add(e);
  // e.add(d);
  // e.emit('error', er); // RangeError, stack overflow!
  if (this.domain && (ee instanceof Domain)) {
    for (let d: Domain | null | undefined = this.domain; d; d = d.domain) {
      if (ee === d) return
    }
  }

  Object.defineProperty(ee, 'domain', {
    configurable: true,
    enumerable: false,
    value: this,
    writable: true
  })
  this.members.push(ee)
}

prototype.remove = function (this: Domain, ee: Er): void {
  ;(ee as { domain: Domain | null }).domain = null
  const index = this.members.indexOf(ee)
  if (index !== -1) this.members.splice(index, 1)
}

prototype.run = function (this: Domain, fn: Fn): unknown {
  this.enter()
  // eslint-disable-next-line prefer-rest-params
  const ret = Reflect.apply(fn, this, Array.prototype.slice.call(arguments, 1))
  this.exit()

  return ret
}

function intercepted (_this: unknown, self: Domain, cb: Fn, fnargs: ArrayLike<unknown>): unknown {
  if (fnargs[0] && fnargs[0] instanceof Error) {
    const er = fnargs[0] as Error & { domainBound?: unknown, domainThrown?: boolean }
    er.domainBound = cb
    er.domainThrown = false
    Object.defineProperty(er, 'domain', {
      configurable: true,
      enumerable: false,
      value: self,
      writable: true
    })
    self.emit('error', er)
    return undefined
  }

  self.enter()
  const ret = Reflect.apply(cb, _this, Array.prototype.slice.call(fnargs, 1))
  self.exit()

  return ret
}

prototype.intercept = function (this: Domain, cb: Fn): Fn {
  const self = this

  function runIntercepted (this: unknown): unknown {
    // eslint-disable-next-line prefer-rest-params
    return intercepted(this, self, cb, arguments)
  }

  return runIntercepted
}

function bound (_this: unknown, self: Domain, cb: Fn, fnargs: ArrayLike<unknown>): unknown {
  self.enter()
  const ret = Reflect.apply(cb, _this, fnargs)
  self.exit()

  return ret
}

prototype.bind = function (this: Domain, cb: Fn): Fn {
  const self = this

  function runBound (this: unknown): unknown {
    // eslint-disable-next-line prefer-rest-params
    return bound(this, self, cb, arguments)
  }

  Object.defineProperty(runBound, 'domain', {
    configurable: true,
    enumerable: false,
    value: this,
    writable: true
  })

  return runBound
}

/** `domain.create()` and `domain.createDomain()`: a new domain, which installs what implicit binding needs the first time. */
const create = createDomain

/** The domain code is running in now, as `domain.active` says it. */
export { active }
/** The entered domains, innermost last, as `domain._stack` is. */
export { stack as _stack }
export { Domain, create, createDomain }

registerBuiltin('domain', exported)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(exported, {
  Domain: 'Domain',
  create: 'createDomain',
  createDomain: 'createDomain'
})
