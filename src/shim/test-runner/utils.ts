// What the runner's files share (Node's `internal/test_runner/utils` and the helpers of `internal/util` it uses):
// `once`, the callback adapter for tests that take `done`, the shape of a test failure, how a finished test is
// counted, and the scope that tells an error from a reporter from an error in a test.

import { AsyncResource } from 'async_hooks'
import { isAbsolute, relative } from 'path/posix'
import { pinNames } from '../pin-names.js'
import { ERR_TEST_FAILURE, kIsNodeError, type TestFailureError } from './errors.js'

/** Node's `kEmptyObject`: a frozen object with no prototype, for an options argument left out. */
export const kEmptyObject: Readonly<Record<string, never>> = Object.freeze({ __proto__: null }) as unknown as Readonly<Record<string, never>>

/** `Symbol.dispose` where the engine has it, else the registry symbol Node's polyfills use. */
export const SymbolDispose: typeof Symbol.dispose = (Symbol as { dispose?: symbol }).dispose as typeof Symbol.dispose ?? Symbol.for('nodejs.dispose') as typeof Symbol.dispose

export interface Deferred<T = void> { promise: Promise<T>, resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: unknown) => void }

/** `Promise.withResolvers()`, which an older engine lacks. */
export function withResolvers<T = void> (): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  let reject!: Deferred<T>['reject']
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject })
  return { promise, resolve, reject }
}

/** Node's `once`: the first call runs `callback`, later ones return its result (or nothing, unless `preserveReturnValue`). */
export function once<F extends (...args: never[]) => unknown> (callback: F, { preserveReturnValue = false }: { preserveReturnValue?: boolean } = {}): F {
  let called = false
  let returnValue: unknown
  return function (this: unknown, ...args: Parameters<F>): unknown {
    if (called) return returnValue
    called = true
    const result = Reflect.apply(callback, this, args)
    returnValue = preserveReturnValue ? result : undefined
    return result
  } as F
}

/** The settle function a test that declares a `done` callback is given, and the promise it settles. */
export function createDeferredCallback (): { promise: Promise<void>, cb: (err?: unknown) => void } {
  let calledCount = 0
  const { promise, resolve, reject } = withResolvers()
  const cb = (err?: unknown): void => {
    calledCount++

    // A second call is reported once, as a failure; later ones are ignored.
    if (calledCount > 1) {
      if (calledCount === 2) {
        throw new ERR_TEST_FAILURE('callback invoked multiple times', 'multipleCallbackInvocations')
      }

      return
    }

    if (err) {
      reject(err)
      return
    }

    resolve()
  }

  return { promise, cb }
}

/** Whether `err` is the runner's own failure, as against an error a test threw. */
export function isTestFailureError (err: unknown): err is TestFailureError {
  const candidate = err as { code?: unknown } | null | undefined
  return candidate?.code === 'ERR_TEST_FAILURE' && typeof candidate === 'object' && kIsNodeError in candidate
}

const kRegExpPattern = /^\/(.*)\/([a-z]*)$/

/** A name pattern: `/body/flags` or a bare source, as `--test-name-pattern` takes it. */
export function convertStringToRegExp (str: string, name: string): RegExp {
  const match = kRegExpPattern.exec(str)
  const pattern = match?.[1] ?? str
  const flags = match?.[2] ?? ''

  try {
    return new RegExp(pattern, flags)
  } catch (err) {
    const msg = (err as { message?: string } | null)?.message
    throw Object.assign(new TypeError(`The argument '${name}' is an invalid regular expression.${msg ? ` ${msg}` : ''}. Received '${str}'`), { code: 'ERR_INVALID_ARG_VALUE' })
  }
}

interface Countable {
  nesting: number
  reportedType: string
  skipped: boolean
  isTodo: boolean
  cancelled: boolean
  passed: boolean
  root: { harness: Counted }
}

export interface Counters { tests: number, failed: number, passed: number, cancelled: number, skipped: number, todo: number, topLevel: number, suites: number }
interface Counted { counters: Counters, success: boolean }

/** Counts a finished test (a suite is counted apart) into the harness's totals. */
export function countCompletedTest (test: Countable, harness: Counted = test.root.harness): void {
  if (test.nesting === 0) {
    harness.counters.topLevel++
  }
  if (test.reportedType === 'suite') {
    harness.counters.suites++
    return
  }
  // A skipped or todo test is never a failure.
  if (test.skipped) {
    harness.counters.skipped++
  } else if (test.isTodo) {
    harness.counters.todo++
  } else if (test.cancelled) {
    harness.counters.cancelled++
    harness.success = false
  } else if (!test.passed) {
    harness.counters.failed++
    harness.success = false
  } else {
    harness.counters.passed++
  }
  harness.counters.tests++
}

/** The resource a reporter's own code runs in, so an error thrown there is never charged to a test. */
export interface ReporterScope extends AsyncResource { reporters?: unknown[] }

let scope: ReporterScope | undefined

/** Node's `reporterScope`, made when first asked for, never when the module is evaluated. */
export function reporterScope (): ReporterScope {
  scope ??= new AsyncResource('TestReporterScope') as ReporterScope
  return scope
}

/** Node's `events.addAbortListener`: calls `listener` once when `signal` aborts (in a microtask when it already has); the result disposes it. */
export function addAbortListener (signal: AbortSignal, listener: () => void): { [Symbol.dispose]: () => void } {
  let removeEventListener: (() => void) | undefined
  if (signal.aborted) {
    queueMicrotask(() => { listener() })
  } else {
    signal.addEventListener('abort', listener, { once: true })
    removeEventListener = () => { signal.removeEventListener('abort', listener) }
  }
  return {
    [SymbolDispose]: () => { removeEventListener?.() }
  }
}

/**
 * Gives a function or class the `.name` Node has for it, written as a string: a bundler renames a binding that collides with
 * another module's and a minifier renames them all, but neither touches the value of a property.
 */
export function pinName<T extends object> (named: T, name: string): T {
  return pinNames({ named }, { named: name }).named
}

/**
 * A test's file as a report prints it: relative to the working directory when it is a path, as it is for every test Node
 * runs. In a page it is the URL of the script that declared the test, which `relative` would break
 * (`https:/host/app.js`), so it is printed as it stands.
 */
export function reportedFile (cwd: string, file: string): string {
  return isAbsolute(file) ? relative(cwd, file) : file
}
