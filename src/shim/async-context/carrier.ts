// What the running code's execution context is, and how it crosses an `await`. The build half (../bundler/context-../bundler/context-transform.ts) rewrites
// an app's async functions to call the short methods of `$oc$` below at each suspension and resumption; async_hooks
// reads and writes the same frame. No engine carries context across a native `await`, so the code that awaits does.
//
// The invariant: whenever the JavaScript stack is empty, the frame is the root. A scope puts back what it found, a
// resumed async function puts it back at its next suspension or its end, and `enterWith`, which has no end, queues a
// microtask that puts the root back. So nothing that starts later (an event, a message, another request) finds a
// frame it was not given.
//
// One state for one realm, on a global: a bundle's own copy, the shared Electron runtime and split chunks all use the
// first one made. This module imports nothing, so a bundle that only awaits carries no more of the shim than this.

/**
 * The table of `AsyncLocalStorage` stores a callback sees, keyed by the storage. Every resource made in one scope holds
 * the same table: `run` and `enterWith` make a new one, and only `disable` changes one that exists, for all of them.
 */
export type Stores = Map<object, unknown>

/** What a callback runs in. `asyncId` and `triggerId` are Node's `executionAsyncId()` and `triggerAsyncId()`. */
export interface Frame {
  readonly stores: Stores
  readonly asyncId: number
  readonly triggerId: number
  readonly resource: object
}

/** How async_hooks hears of the resources an `await` and a `then` are, while a hook is enabled. */
export interface HookBridge {
  readonly enabled: () => boolean
  readonly newId: () => number
  readonly init: (asyncId: number, type: string, triggerAsyncId: number, resource: object) => void
  readonly before: (asyncId: number) => void
  readonly after: (asyncId: number) => void
  readonly destroy: (asyncId: number) => void
  /** `promiseResolve`. */
  readonly resolve: (asyncId: number) => void
  /** `destroy` once the engine has collected `promise`, as Node tells it of a promise. */
  readonly collect: (promise: object, asyncId: number) => void
}

/** Who else wants to know where a promise failed: `domain`, which hands the rejection to the domain it was made in. */
export interface Failures {
  readonly note: (reason: object) => void
  readonly around: (reason: unknown, fn: () => void) => void
}

/** The state of one run of an async function. */
export interface Run {
  /** The frame it was suspended in; undefined while it runs. */
  held: Frame | undefined
  /** What to put back when its resumed part ends; undefined in the part that runs in its caller's frame. */
  restore: Frame | undefined
  /** The async generator this run is, when a next, return or throw call started or resumed it. */
  generator: object | undefined
  /** The id `before` was told for and `after` was not yet, or 0. */
  open: number
  /** The function's own promise, told to the hooks: its resource is a stand-in, as the function cannot reach it. */
  own?: Frame | undefined
}

type Callable = (this: unknown, ...args: unknown[]) => unknown

/** One function to replace: `wrap` answers its replacement, which passes through while `on` answers false. */
export interface Replacement {
  readonly target: object
  readonly name: string
  readonly wrap: (original: Callable, on: () => boolean) => Callable
}

export interface Carrier {
  current: () => Frame
  /** Replaces the frame with no end of its own: the caller puts back what `current` answered. */
  put: (next: Frame) => void
  /** Replaces the frame for the rest of the task, as `enterWith` does. */
  enter: (next: Frame) => void
  within: <R>(next: Frame, fn: (...args: never[]) => R, self?: unknown, args?: unknown[]) => R
  /** Runs `fn` with the hooks of `next` told `before` and `after`. */
  scoped: <R>(next: Frame, fn: () => R) => R
  /** A resource made by the running code: the frame its callback will run in. */
  born: (type: string, resource: object, trigger?: number) => Frame
  bridge: HookBridge | undefined
  /** The bridge while a hook is enabled, else undefined. */
  hooking: () => HookBridge | undefined
  failures: Failures | undefined
  /** The promise a resource's promise comes from, for `v8.promiseHooks`, whose `init` is told it. */
  readonly parents: WeakMap<object, object>
  /** True while the replacements (replacements.ts) are on: a thenable's `then` is wrapped only then. */
  active: boolean
  /** Puts the replacements in place for one more user of them: the first places them, so two copies of the shim never stack two. */
  activate: (replacements: () => readonly Replacement[]) => void
  /** One user of the replacements is gone: the last puts back each function that still holds its replacement. */
  deactivate: () => void
  /** Runs `fn` with nothing it schedules being a resource of the app's: the shim's own work. */
  untracked: <R>(fn: () => R) => R
  /** False inside `untracked`. */
  tracked: () => boolean
  /** Which resource a promise made by a patched `then` is. */
  readonly promiseIds: WeakMap<object, number>
  /** Remembers the frame `reason` failed in, for the page's `unhandledrejection` event, which names no context. */
  failed: (reason: unknown) => void
  /** Runs `fn` in the frame `reason` failed in. */
  inFailureFrame: <R>(reason: unknown, fn: () => R) => R
  /** Tells that `method` of an async generator is being called, around the call. */
  resuming: <R>(generator: unknown, method: string, call: () => R) => R
  // The methods the transform writes calls to.
  n: () => Run
  a: (value: unknown, run: Run) => unknown
  r: <T>(value: T, run: Run) => T
  y: <T>(value: T, run: Run) => T
  c: (run: Run) => void
  k: <T>(error: T, run: Run) => T
  e: (run: Run) => void
  t: <T>(value: T) => T
  x: (executor: unknown) => unknown
  f: (iterable: unknown, run: Run) => unknown
}

function create (): Carrier {
  const root: Frame = { stores: new Map(), asyncId: 1, triggerId: 0, resource: {} }
  let frame = root
  /** The async generator whose next, return or throw is on the stack and that has not resumed yet. */
  let entering: object | undefined
  /** A generator told to return: the engine awaits the value first, then runs its finally blocks in the caller's frame. */
  const returning = new WeakMap<object, Frame>()
  const failures = new WeakMap<object, Frame>()
  const promiseIds = new WeakMap<object, number>()
  const parents = new WeakMap<object, object>()
  const NativePromise = Promise
  const proto = NativePromise.prototype
  // eslint-disable-next-line @typescript-eslint/unbound-method -- taken before anything replaces it, and applied.
  const nativeThen = proto.then
  const settled = NativePromise.resolve()
  let resetQueued = false
  let users = 0
  let hidden = 0
  let placed: Array<{ target: Record<string, unknown>, name: string, original: Callable, wrapper: Callable }> = []

  const keyed = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function')
  const hooking = (): HookBridge | undefined => carrier.bridge?.enabled() === true ? carrier.bridge : undefined

  function born (type: string, resource: object, trigger: number = frame.asyncId): Frame {
    const bridge = hooking()
    if (bridge === undefined) return frame
    const made: Frame = { stores: frame.stores, asyncId: bridge.newId(), triggerId: trigger, resource }
    bridge.init(made.asyncId, type, trigger, resource)
    return made
  }

  function within<R> (next: Frame, fn: (...args: never[]) => R, self?: unknown, args: unknown[] = []): R {
    const saved = frame
    frame = next
    try {
      return Reflect.apply(fn, self, args) as R
    } finally {
      frame = saved
    }
  }

  /** What a hook is handed as the resource of a promise the code cannot reach: a real promise, which never settles. */
  const standIn = (): object => new NativePromise(() => {})

  /** A promise that has settled and that nothing else reports: `promiseResolve`, then `destroy`. */
  function settle (id: number): void {
    carrier.bridge?.resolve(id)
    carrier.bridge?.destroy(id)
  }

  function shut (run: Run): void {
    if (run.open === 0) return
    const id = run.open
    run.open = 0
    carrier.bridge?.after(id)
    carrier.bridge?.destroy(id)
  }

  function start (run: Run): void {
    if (hooking() === undefined || run.restore === undefined || frame.asyncId === run.restore.asyncId) return
    run.open = frame.asyncId
    carrier.bridge!.resolve(run.open)
    carrier.bridge!.before(run.open)
  }

  /** A thenable's `then` runs in a later microtask: it carries the frame of the code that awaited, returned or resolved with it. */
  function thenable<T> (value: T): T {
    if (!carrier.active || !keyed(value)) return value
    let then: unknown
    try {
      if (Object.getPrototypeOf(value) === proto && (value as { constructor?: unknown }).constructor === NativePromise) return value
      then = (value as { then?: unknown }).then
    } catch {
      return value // The engine reads it again and rejects with what it throws.
    }
    if (typeof then !== 'function') return value
    const held = frame
    return { then (resolve: unknown, reject: unknown) { return within(held, then as Callable, value, [resolve, reject]) } } as T
  }

  function failed (reason: unknown): void {
    if (!carrier.active || !keyed(reason)) return
    failures.set(reason, frame)
    carrier.failures?.note(reason)
  }

  /** The start of a catch or a finally, and the end of a loop: nothing unless the function was suspended when it got here. */
  function resume (run: Run): void {
    if (run.held === undefined) return
    if (entering !== undefined) {
      entering = undefined
      run.held = undefined
      return
    }
    run.restore = frame
    frame = (run.generator === undefined ? undefined : returning.get(run.generator)) ?? run.held
    run.held = undefined
    start(run)
  }

  /** Before a suspension: keeps the frame and ends the running part. */
  function suspend (value: unknown, run: Run): unknown {
    const given = thenable(value)
    // While a hook is enabled, the code after an await is a resource of its own.
    if (hooking() === undefined) run.held = frame
    else {
      const resource = standIn()
      if (run.own !== undefined) parents.set(resource, run.own.resource)
      run.held = born('PROMISE', resource, (keyed(value) ? promiseIds.get(value) : undefined) ?? frame.asyncId)
    }
    shut(run)
    if (run.restore !== undefined) {
      frame = run.restore
      run.restore = undefined
    }
    return given
  }

  /**
   * The iterable of a `for await`, `yield*`: its next and return are where the loop suspends. The engine still awaits
   * what they answer, so no tick is added.
   */
  function wrapIterable (iterable: unknown, run: Run): unknown {
    if (iterable === undefined || iterable === null) return iterable
    const end = (value: unknown): unknown => suspend(value, run)
    /** The engine awaits each value of a synchronous iterator itself, so a thenable among them carries the frame too. */
    const stepped = (result: unknown): unknown => !keyed(result) ? result : { done: (result as IteratorResult<unknown>).done, value: thenable((result as IteratorResult<unknown>).value) }
    const over = (inner: unknown, one: (result: unknown) => unknown): object => {
      const source = inner as { next: Callable, return?: Callable | null, throw?: Callable | null }
      const next = source.next
      return {
        next (...args: unknown[]) { return end(one(Reflect.apply(next, source, args))) },
        get return () {
          const method = source.return
          if (method === undefined || method === null) return method
          return function (...args: unknown[]) {
            // The engine calls this before any catch of the function runs, so the frame resumes first.
            resume(run)
            return end(Reflect.apply(method, source, args))
          }
        },
        get throw () {
          const method = source.throw
          if (method === undefined || method === null) return method
          return function (...args: unknown[]) { return end(Reflect.apply(method, source, args)) }
        }
      }
    }
    const method = (iterable as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator]
    if (method !== undefined && method !== null) return { [Symbol.asyncIterator]: () => over(Reflect.apply(method as Callable, iterable, []), (result) => result) }
    const sync = (iterable as { [Symbol.iterator]?: unknown })[Symbol.iterator]
    return typeof sync === 'function' ? { [Symbol.iterator]: () => over(Reflect.apply(sync, iterable, []), stepped) } : iterable
  }

  const carrier: Carrier = {
    bridge: undefined,
    hooking,
    failures: undefined,
    parents,
    active: false,
    promiseIds,
    activate (replacements) {
      if (users++ > 0) return
      for (const { target, name, wrap } of replacements()) {
        const holder = target as Record<string, unknown>
        const original = holder[name] as Callable | undefined
        // A build lowered below ES2018 has no async generators of the engine's own to replace the methods of.
        if (typeof original !== 'function') continue
        const wrapper = wrap(original, () => carrier.active && hidden === 0)
        Object.defineProperty(wrapper, 'name', { value: original.name, configurable: true })
        Object.defineProperty(wrapper, 'length', { value: original.length, configurable: true })
        try {
          holder[name] = wrapper
        } catch {
          continue // A frozen prototype keeps its own function.
        }
        placed.push({ target: holder, name, original, wrapper })
      }
      carrier.active = true
    },
    deactivate () {
      if (users === 0 || --users > 0) return
      carrier.active = false
      for (const { target, name, original, wrapper } of placed) if (target[name] === wrapper) target[name] = original
      placed = []
    },
    untracked (fn) {
      hidden++
      try {
        return fn()
      } finally {
        hidden--
      }
    },
    tracked: () => hidden === 0,
    current: () => frame,
    put (next) { frame = next },
    enter (next) {
      frame = next
      if (resetQueued) return
      resetQueued = true
      void Reflect.apply(nativeThen, settled, [() => { resetQueued = false; frame = root }])
    },
    within,
    scoped (next, fn) {
      const saved = frame
      frame = next
      const told = next.asyncId !== saved.asyncId ? hooking() : undefined
      try {
        told?.before(next.asyncId)
        return fn()
      } finally {
        told?.after(next.asyncId)
        frame = saved
      }
    },
    born,
    failed,
    inFailureFrame<R> (reason: unknown, fn: () => R): R {
      const at = (keyed(reason) ? failures.get(reason) : undefined) ?? root
      return within(at, () => {
        if (carrier.failures === undefined) return fn()
        let answer: R | undefined
        carrier.failures.around(reason, () => { answer = fn() })
        return answer as R
      })
    },
    resuming (generator, method, call) {
      if (keyed(generator)) {
        if (method === 'return') returning.set(generator, frame)
        entering = generator
      }
      try {
        return call()
      } finally {
        entering = undefined
      }
    },
    n () {
      const generator = entering
      entering = undefined
      const run: Run = { held: undefined, restore: undefined, generator, open: 0 }
      if (generator === undefined && hooking() !== undefined) run.own = born('PROMISE', standIn())
      return run
    },
    a: suspend,
    r (value, run) {
      if (run.held !== undefined) {
        run.restore = frame
        frame = run.held
        run.held = undefined
        start(run)
      }
      return value
    },
    y (value, run) {
      // next() resumed the generator synchronously and its caller's frame stays, or a queued request did, from a microtask.
      resume(run)
      return value
    },
    c: resume,
    k (error, run) {
      resume(run)
      failed(error)
      return error
    },
    e (run) {
      run.held = undefined
      const own = run.own
      run.own = undefined
      if (own !== undefined) carrier.bridge?.resolve(own.asyncId)
      shut(run)
      if (own !== undefined) carrier.bridge?.destroy(own.asyncId)
      if (run.restore !== undefined) {
        frame = run.restore
        run.restore = undefined
      }
    },
    t: thenable,
    x (executor) {
      if (!carrier.active || typeof executor !== 'function') return executor
      return (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
        const made = hooking() === undefined ? undefined : born('PROMISE', standIn())
        let told = made === undefined
        const tellOnce = (): void => {
          if (told) return
          told = true
          settle(made!.asyncId)
        }
        try {
          return (executor as Callable)((value: unknown) => { tellOnce(); resolve(thenable(value)) }, (reason: unknown) => { tellOnce(); failed(reason); reject(reason) })
        } catch (error) {
          tellOnce()
          failed(error)
          throw error
        }
      }
    },
    f: wrapIterable
  }
  return carrier
}

function install (): Carrier {
  const realm = globalThis as unknown as { $oc$?: Carrier }
  if (realm.$oc$ !== undefined) return realm.$oc$
  const made = create()
  // orivon:locked-global -- the transformed code of every script of the realm names it; not enumerable, so no app lists it
  Object.defineProperty(globalThis, '$oc$', { value: made, configurable: true })
  return made
}

export const carrier: Carrier = install()
