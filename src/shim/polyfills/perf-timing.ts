// The four members Node adds to `performance`: `timerify`, `eventLoopUtilization`, `nodeTiming` and `markResourceTiming`
// (Node 24.11.1's `lib/internal/perf/timerify.js`, `nodetiming.js`, `resource_timing.js` and `performance.js`). Each is built
// from what a page can read, and `installNodeMembers` defines them on the platform's `Performance` class where it has none, so
// the page's own `performance` carries them as Node's does. What a page cannot give is said where it differs: a timerified
// call reaches the histogram but no `PerformanceObserver`, which has no way to be handed an entry of type `function`;
// `markResourceTiming` validates and refuses, since the page's resource buffer is the browser's own.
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

import { invalidArgType, receivedText } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { eventLoopUtilization, loopIdleTime, pageLoop, type LoopEnvironment } from './perf-event-loop.js'
import { isHistogram, validateObject } from './perf-histogram.js'

type Inspect = (value: unknown, options: unknown) => string

/** The members as a `Performance` class carries them. */
export interface NodeMembers {
  timerify: (fn: (...args: never[]) => unknown, options?: object) => (...args: unknown[]) => unknown
  eventLoopUtilization: (util1?: unknown, util2?: unknown) => unknown
  nodeTiming: object
  markResourceTiming: (...args: unknown[]) => never
}

// ---- timerify ----

/** `timerify` over a clock in milliseconds: the wrapper runs `fn` as it was called, and records how long the call took, in nanoseconds, into `options.histogram`. */
export function createTimerify (now: () => number): NodeMembers['timerify'] {
  function processComplete (start: number, histogram: { record: (value: number) => void } | undefined): void {
    if (histogram === undefined) return
    // A page's clock rounds to microseconds or more: a call it cannot tell from no time at all counts as one nanosecond, which a histogram can hold.
    histogram.record(Math.max(1, Math.ceil((now() - start) * 1e6)))
  }

  return function timerify (fn: (...args: never[]) => unknown, options: object = {}): (...args: unknown[]) => unknown {
    if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn)
    validateObject(options, 'options')
    const { histogram } = options as { histogram?: { record?: unknown } }
    if (histogram !== undefined && (!isHistogram(histogram) || typeof histogram.record !== 'function')) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.histogram" property must be an instance of RecordableHistogram. ${receivedText(histogram)}`)
    }
    const recording = histogram as { record: (value: number) => void } | undefined

    function timerified (this: unknown, ...args: unknown[]): unknown {
      const isConstructorCall = new.target !== undefined
      const start = now()
      const result = isConstructorCall ? Reflect.construct(fn, args, fn) as unknown : Reflect.apply(fn, this, args as never) as unknown
      const settled = result as { finally?: unknown } | null | undefined
      if (!isConstructorCall && typeof settled?.finally === 'function') {
        return (settled.finally as (onFinally: () => void) => unknown).call(result, () => { processComplete(start, recording) })
      }
      processComplete(start, recording)
      return result
    }

    // orivon:locked-global -- `timerified` is the function an app is handed, never a page global; Node gives it a read-only, enumerable `length`
    Object.defineProperty(timerified, 'length', { value: fn.length, enumerable: true, configurable: false })
    // orivon:locked-global -- `timerified` is the function an app is handed, never a page global; Node gives it a read-only, enumerable `name`
    Object.defineProperty(timerified, 'name', { value: `timerified ${fn.name}`, enumerable: true, configurable: false })
    return timerified
  }
}

// ---- nodeTiming ----

/** What `nodeTiming` reads, as milliseconds from the page's time origin; -1 where Node reports a milestone that has not happened. */
export interface TimingSource {
  now (): number
  /** When the shim was loaded: Node's `environment` and `bootstrapComplete`. */
  bootstrapComplete (): number
  /** When the first task after the first read ran, -1 until then: Node's `loopStart`. */
  loopStart (): number
  /** Milliseconds the loop was idle, as far as the page can tell. */
  idleTime (): number
}

/**
 * The `PerformanceNodeTiming` of Node: one object, its fields getters on itself, its prototype the platform's
 * `PerformanceEntry` prototype so it is an entry. A page starts at its time origin, so `nodeStart` and `v8Start` are 0, and it never exits its loop.
 */
export function createNodeTiming (source: TimingSource, EntryClass: { prototype: object } | null | undefined = (globalThis as { PerformanceEntry?: { prototype: object } }).PerformanceEntry): object {
  class PerformanceNodeTiming {
    constructor () {
      const own = (name: string, get: () => unknown): void => {
        // orivon:locked-global -- `this` is the PerformanceNodeTiming being built, never a page global; Node gives each field as an enumerable, configurable getter
        Object.defineProperty(this, name, { get, enumerable: true, configurable: true })
      }
      Object.defineProperty(this, 'name', { value: 'node', enumerable: true, configurable: true })
      Object.defineProperty(this, 'entryType', { value: 'node', enumerable: true, configurable: true })
      Object.defineProperty(this, 'startTime', { value: 0, enumerable: true, configurable: true })
      own('duration', () => source.now())
      own('nodeStart', () => 0)
      own('v8Start', () => 0)
      own('environment', () => source.bootstrapComplete())
      own('loopStart', () => source.loopStart())
      own('loopExit', () => -1)
      own('bootstrapComplete', () => source.bootstrapComplete())
      own('idleTime', () => source.idleTime())
      own('uvMetricsInfo', () => ({ loopCount: 0, events: 0, eventsWaiting: 0 }))
    }

    [Symbol.for('nodejs.util.inspect.custom')] (depth: number, options: { depth?: number | null }, inspect?: Inspect): unknown {
      if (depth < 0) return this
      const summary = this.toJSON()
      if (inspect === undefined) return summary
      return `PerformanceNodeTiming ${inspect(summary, { ...options, depth: options.depth == null ? null : options.depth - 1 })}`
    }

    toJSON (): unknown {
      const timing = this as unknown as Record<string, unknown>
      return {
        name: 'node',
        entryType: 'node',
        startTime: timing.startTime,
        duration: timing.duration,
        nodeStart: timing.nodeStart,
        v8Start: timing.v8Start,
        bootstrapComplete: timing.bootstrapComplete,
        environment: timing.environment,
        loopStart: timing.loopStart,
        loopExit: timing.loopExit,
        idleTime: timing.idleTime
      }
    }
  }
  if (EntryClass !== undefined && EntryClass !== null) Object.setPrototypeOf(PerformanceNodeTiming.prototype, EntryClass.prototype)
  return new PerformanceNodeTiming()
}

// ---- markResourceTiming ----

/** Node's `ERR_INTERNAL_ASSERTION`, which its own `assert` throws for a call that breaks what its fetch implementation promises. */
function internalAssertion (message: string): Error & { code: string } {
  return codedError(Error, 'ERR_INTERNAL_ASSERTION', `${message}\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n`)
}

/**
 * Node's `markResourceTiming(timingInfo, requestedUrl, initiatorType, global, cacheMode, bodyInfo, responseStatus, deliveryType)` takes the
 * timing of one fetch, builds a `PerformanceResourceTiming` and queues it. It asserts its `cacheMode` as Node does, then refuses by name:
 * the page's resource-timing buffer is the browser's, and nothing adds an entry to it.
 */
export function markResourceTiming (_timingInfo: unknown, _requestedUrl: unknown, _initiatorType: unknown, _global: unknown, cacheMode: unknown, _bodyInfo?: unknown, _responseStatus?: unknown, _deliveryType: unknown = ''): never {
  if (!(cacheMode === '' || cacheMode === 'local')) throw internalAssertion("cache must be an empty string or 'local'")
  throw refuseShim(
    'performance.markResourceTiming', 'not-applicable',
    "performance.markResourceTiming cannot add an entry: a page's resource-timing buffer belongs to the browser, and no API adds an entry to it."
  )
}

// ---- the page's own ----

// One clock read when the module loads, and no timer: the shared runtime of a built Electron app evaluates `perf_hooks` in every
// app, whether or not the app reads a timing.
const loadedAtMs = globalThis.performance === undefined ? -1 : globalThis.performance.now()
const loadedAt = (): number => loadedAtMs

/**
 * Node's `loopStart`, as far as a page can tell: a page is not told when its loop began, so the first read asks for one timer
 * (unreferenced, as the loop meter's is) and answers -1, as Node does before its loop has started; the first task after that read is
 * what the timer stamps, and every later read answers it. A page that never reads `loopStart` schedules nothing.
 */
export function createLoopStart (loop: Pick<LoopEnvironment, 'now' | 'setTimeout'> = pageLoop): () => number {
  let started = -1
  let asked = false
  return () => {
    if (!asked) {
      asked = true
      loop.setTimeout(() => { started = loop.now() }, 0)
    }
    return started
  }
}

const pageLoopStart = createLoopStart()

/** The members built over the page's own clock, timers and `PerformanceEntry`. */
export function pageNodeMembers (): NodeMembers {
  return {
    timerify: createTimerify(() => globalThis.performance.now()),
    eventLoopUtilization: eventLoopUtilization as NodeMembers['eventLoopUtilization'],
    nodeTiming: createNodeTiming({
      now: () => globalThis.performance.now(),
      bootstrapComplete: loadedAt,
      loopStart: pageLoopStart,
      idleTime: loopIdleTime
    }),
    markResourceTiming
  }
}

/**
 * Defines the four members on `PerformanceClass.prototype`, each only where the class has none, as Node defines them: writable,
 * configurable and not enumerable. A class that already has them (Node's own) is left as it is.
 */
export function installNodeMembers (PerformanceClass: { prototype: object } | undefined, members: NodeMembers = pageNodeMembers()): void {
  if (PerformanceClass === undefined) return
  const proto = PerformanceClass.prototype
  for (const [name, value] of Object.entries(members)) {
    if (Object.prototype.hasOwnProperty.call(proto, name)) continue
    // orivon:locked-global -- `proto` is the prototype of a class the page already has, never a page global; the members are writable and configurable as Node defines them, so a page can replace or wrap them
    Object.defineProperty(proto, name, { value, writable: true, enumerable: false, configurable: true })
  }
}
