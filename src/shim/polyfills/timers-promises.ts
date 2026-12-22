// `timers/promises` module target (module-map.ts): Node 24.11.1's lib/timers/promises.js over the page's own timer
// functions, which it reads when it calls them (so a wrapper installed over `setTimeout` sees these timers too). A bad
// argument rejects the promise, as in Node; the one throw is `scheduler`'s, for a `this` that is no scheduler. Where
// Node's `Timeout` normalises the delay (a value that is not in 1 to 2**31 - 1 becomes 1, with a warning), so does this.
//
// What differs from Node: Node registers its abort listener so that it runs even when an earlier listener of the same
// `abort` event calls `stopImmediatePropagation()`, and a script cannot ask for that; a `ref: false` timer is unref'd
// on the handle the page's timer function returns, which holds nothing open on a page.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { invalidArgType, invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { AbortError } from './abort-error.js'
import { nodeModule } from './module-proxy.js'
import { registerTimersPromises } from './process-slots.js'
import { pinNames } from '../pin-names.js'

interface TimerOptions { signal?: AbortSignal | undefined, ref?: boolean | undefined }

type Handle = unknown
type Callback = () => void

const TIMEOUT_MAX = 2 ** 31 - 1
const kScheduler = Symbol('kScheduler')
const kEmptyObject: TimerOptions = Object.freeze(Object.create(null) as TimerOptions)

let warnedNegativeNumber = false
let warnedNotNumber = false

function emitWarning (message: string, type: string): void {
  globalThis.process.emitWarning(message, type)
}

/** The delay a `Timeout` of Node's runs after: a value outside 1 to 2**31 - 1 (or not a number) is 1, with the warning Node writes. */
function timeoutDelay (after: number | undefined): number {
  let delay = after === undefined ? 1 : after * 1
  if (!(delay >= 1 && delay <= TIMEOUT_MAX)) {
    if (delay > TIMEOUT_MAX) {
      emitWarning(`${delay} does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.`, 'TimeoutOverflowWarning')
    } else if (delay < 0 && !warnedNegativeNumber) {
      warnedNegativeNumber = true
      emitWarning(`${delay} is a negative number.\nTimeout duration was set to 1.`, 'TimeoutNegativeWarning')
    } else if (Number.isNaN(delay) && !warnedNotNumber) {
      warnedNotNumber = true
      emitWarning(`${delay} is not a number.\nTimeout duration was set to 1.`, 'TimeoutNaNWarning')
    }
    delay = 1
  }
  return delay
}

function validateNumber (value: unknown, name: string): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
}

function validateObject (value: unknown, name: string): void {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidArgType(name, 'of type object', value)
}

/** Whatever has an `aborted` property passes, as it does in Node: an `AbortSignal` of another realm, or a stand-in. */
function validateAbortSignal (signal: unknown): void {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) {
    throw invalidOption('signal', 'an instance of AbortSignal', signal)
  }
}

function validateBoolean (value: unknown): void {
  if (typeof value !== 'boolean') throw invalidOption('ref', 'of type boolean', value)
}

/** The checks Node makes on `(delay, options)` before it starts anything; `delay` is skipped for `setImmediate`. */
function validateArguments (options: unknown, delay?: { value: unknown }): void {
  if (delay !== undefined && typeof delay.value !== 'undefined') validateNumber(delay.value, 'delay')
  validateObject(options, 'options')
  const { signal, ref } = options as TimerOptions
  if (typeof signal !== 'undefined') validateAbortSignal(signal)
  if (typeof ref !== 'undefined') validateBoolean(ref)
}

function unref (handle: Handle): void {
  if (typeof handle === 'object' && handle !== null) (handle as { unref?: () => unknown }).unref?.()
}

function startTimeout (callback: Callback, delay: number, ref: boolean): Handle {
  const handle: Handle = (globalThis.setTimeout as unknown as (callback: Callback, delay: number) => Handle)(callback, delay)
  if (!ref) unref(handle)
  return handle
}

function startInterval (callback: Callback, delay: number, ref: boolean): Handle {
  const handle: Handle = (globalThis.setInterval as unknown as (callback: Callback, delay: number) => Handle)(callback, delay)
  if (!ref) unref(handle)
  return handle
}

/** The page's `setImmediate` when it has one, else a one-millisecond timeout. */
function startImmediate (callback: Callback, ref: boolean): { cancel: () => void } {
  const immediate = (globalThis as { setImmediate?: unknown }).setImmediate
  if (typeof immediate !== 'function') {
    const handle = startTimeout(callback, 1, ref)
    return { cancel: () => { globalThis.clearTimeout(handle as number) } }
  }
  const handle: Handle = (immediate as (callback: Callback) => Handle)(callback)
  if (!ref) unref(handle)
  return { cancel: () => { (globalThis as unknown as { clearImmediate: (handle: Handle) => void }).clearImmediate(handle) } }
}

/** The promise of a timer that `start` begins, rejected with an `AbortError` when `signal` aborts before it fires. */
function settledBy<T> (signal: AbortSignal | undefined, start: (resolve: (value: T) => void, fired: () => void) => () => void): Promise<T> {
  let onCancel: (() => void) | undefined
  const promise = new Promise<T>((resolve, reject) => {
    let destroyed = false
    const cancel = start(resolve, () => { destroyed = true })
    if (signal === undefined) return
    onCancel = () => {
      if (destroyed) return
      destroyed = true
      cancel()
      reject(new AbortError(undefined, { cause: signal.reason }))
    }
    signal.addEventListener('abort', onCancel)
  })
  const listener = onCancel
  return listener !== undefined && signal !== undefined ? promise.finally(() => { signal.removeEventListener('abort', listener) }) : promise
}

export function setTimeout<T = void> (after?: number, value?: T, options: TimerOptions = kEmptyObject): Promise<T> {
  try {
    validateArguments(options, { value: after })
  } catch (error) {
    return Promise.reject(error)
  }
  const { signal, ref = true } = options
  if (Boolean(signal?.aborted)) return Promise.reject(new AbortError(undefined, { cause: signal?.reason }))
  return settledBy<T>(signal, (resolve, fired) => {
    const handle = startTimeout(() => { fired(); resolve(value as T) }, timeoutDelay(after), ref)
    return () => { globalThis.clearTimeout(handle as number) }
  })
}

export function setImmediate<T = void> (value?: T, options: TimerOptions = kEmptyObject): Promise<T> {
  try {
    validateArguments(options)
  } catch (error) {
    return Promise.reject(error)
  }
  const { signal, ref = true } = options
  if (Boolean(signal?.aborted)) return Promise.reject(new AbortError(undefined, { cause: signal?.reason }))
  return settledBy<T>(signal, (resolve, fired) => startImmediate(() => { fired(); resolve(value as T) }, ref).cancel)
}

export async function * setInterval<T = void> (after?: number, value?: T, options: TimerOptions = kEmptyObject): AsyncGenerator<T, void, void> {
  validateArguments(options, { value: after })
  const { signal, ref = true } = options
  if (Boolean(signal?.aborted)) throw new AbortError(undefined, { cause: signal?.reason })

  let onCancel: (() => void) | undefined
  let interval: Handle
  try {
    let notYielded = 0
    let callback: ((value?: unknown) => void) | undefined
    interval = startInterval(() => {
      notYielded++
      if (callback !== undefined) {
        callback()
        callback = undefined
      }
    }, timeoutDelay(after), ref)
    if (signal !== undefined) {
      onCancel = () => {
        globalThis.clearInterval(interval as number)
        if (callback !== undefined) {
          callback(Promise.reject(new AbortError(undefined, { cause: signal.reason })))
          callback = undefined
        }
      }
      signal.addEventListener('abort', onCancel, { once: true })
    }

    while (!Boolean(signal?.aborted)) {
      if (notYielded === 0) {
        await new Promise((resolve) => { callback = resolve })
      }
      for (; notYielded > 0; notYielded--) {
        yield value as T
      }
    }
    throw new AbortError(undefined, { cause: signal?.reason })
  } finally {
    globalThis.clearInterval(interval as number)
    if (onCancel !== undefined) signal?.removeEventListener('abort', onCancel)
  }
}

function invalidThis (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type Scheduler')
}

// The WICG scheduling API's `wait` and `yield`, over `setTimeout` and `setImmediate`; Node marks it experimental and
// does not make the class a global. The instance is made past the constructor, which refuses.
class Scheduler {
  constructor () {
    throw codedError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
  }

  yield (): Promise<void> {
    if ((this as unknown as Record<symbol, unknown>)[kScheduler] === undefined) throw invalidThis()
    return setImmediate()
  }

  wait (delay?: number, options?: TimerOptions): Promise<void> {
    if ((this as unknown as Record<symbol, unknown>)[kScheduler] === undefined) throw invalidThis()
    return setTimeout(delay, undefined, options)
  }
}

export const scheduler: Scheduler = Reflect.construct(function (this: Record<symbol, unknown>) { this[kScheduler] = true }, [], Scheduler) as Scheduler

// The page's `setTimeout` and `setImmediate` answer `util.promisify` with these two (globals.ts), as Node's do.
registerTimersPromises({ setTimeout, setImmediate })

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('timers/promises', { setTimeout, setImmediate, setInterval, scheduler }), {
  setImmediate: 'setImmediate',
  setInterval: 'setInterval',
  setTimeout: 'setTimeout'
})
