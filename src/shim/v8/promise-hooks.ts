// `v8.promiseHooks`, over the hooks async_hooks tells of promises (polyfills/async-hooks-registry.ts): a `then`,
// `Promise.resolve`, `Promise.reject`, and in code the build read, `new Promise` and `await`. Node's argument checks
// and stop functions are lib/internal/promise_hooks.js's (MIT, Node.js contributors).
//
// Where the engine's own promise is out of reach (the one a `new Promise` or an async function answers, and the one an
// `await` makes) a hook is handed a stand-in, the same one for `init`, `before`, `after` and `settled`.

import { invalidArgType } from '../arg-errors.js'
import { carrier } from '../async-context/carrier.js'
import { createHook } from '../polyfills/async-hooks-registry.js'
// Registers what puts the replacements of the promise functions on when the first hook is enabled.
import '../polyfills/async-hooks-timers.js'

type Stop = () => void
type One = (promise: object) => void
type Init = (promise: object, parent: object | undefined) => void

export interface PromiseHookCallbacks {
  init?: Init | undefined
  before?: One | undefined
  after?: One | undefined
  settled?: One | undefined
}

const ASYNC: ReadonlySet<string> = new Set(['[object AsyncFunction]', '[object AsyncGeneratorFunction]'])

/** Node's `validatePlainFunction`: an async function is refused, as its own promises would call the hook for ever. */
function plain (hook: unknown, name: string): void {
  if (typeof hook !== 'function' || ASYNC.has(Object.prototype.toString.call(hook))) throw invalidArgType(name, 'of type function', hook)
}

/** Enables a hook over the promises alone, and answers what disables it. */
function watch (callbacks: PromiseHookCallbacks): Stop {
  const { init, before, after, settled } = callbacks
  // The promise an id is, for the calls that name it by id. Weak, so that the engine can still collect it.
  const promises = new Map<number, WeakRef<object>>()
  const one = (tell: One) => (id: number): void => {
    const promise = promises.get(id)?.deref()
    if (promise !== undefined) tell(promise)
  }
  const hook = createHook({
    init (asyncId, type, _trigger, resource) {
      if (type !== 'PROMISE') return
      promises.set(asyncId, new WeakRef(resource))
      init?.(resource, carrier.parents.get(resource))
    },
    ...(before && { before: one(before) }),
    ...(after && { after: one(after) }),
    ...(settled && { promiseResolve: one(settled) }),
    destroy (asyncId) { promises.delete(asyncId) }
  })
  hook.enable()
  return () => { hook.disable() }
}

const useOne = <K extends keyof PromiseHookCallbacks>(kind: K) => (hook: NonNullable<PromiseHookCallbacks[K]>): Stop => {
  plain(hook, `${kind}Hook`)
  return watch({ [kind]: hook })
}

const onInit = useOne('init')
const onBefore = useOne('before')
const onAfter = useOne('after')
const onSettled = useOne('settled')

function createPromiseHook ({ init, before, after, settled }: PromiseHookCallbacks = {}): Stop {
  if (init) plain(init, 'initHook')
  if (before) plain(before, 'beforeHook')
  if (after) plain(after, 'afterHook')
  if (settled) plain(settled, 'settledHook')
  return watch({ init, before, after, settled })
}

Object.defineProperty(createPromiseHook, 'name', { value: 'createHook' })
for (const [fn, name] of [[onInit, 'onInit'], [onBefore, 'onBefore'], [onAfter, 'onAfter'], [onSettled, 'onSettled']] as const) {
  Object.defineProperty(fn, 'name', { value: name })
}

export const promiseHooks = { createHook: createPromiseHook, onInit, onBefore, onAfter, onSettled }
