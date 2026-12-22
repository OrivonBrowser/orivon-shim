// What `perf_hooks` knows of the event loop: `monitorEventLoopDelay` (Node 24.11.1's `lib/internal/perf/event_loop_delay.js`
// over a repeating timer that records the time between its own ticks into a histogram) and `eventLoopUtilization`
// (`lib/internal/perf/event_loop_utilization.js`, its arithmetic exact, its idle and active time an estimate). A page has no
// libuv to ask how long its loop idled, so both read the page's own timers: the delay histogram is the page's timer
// interval, clamped by the engine (four milliseconds once timers nest, a second in a tab nobody sees), and the
// utilization counts how late a low-rate timer of this module fires.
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

import { Histogram, HistogramHandle, kHandle, kMap, validateInteger, validateObject } from './perf-histogram.js'
import { codedError } from '../node-errors.js'
import { untracked } from './async-hooks-registry.js'

// ---- monitorEventLoopDelay ----

/** The longest delay the histogram tracks: one hour, in nanoseconds. */
const MAX_DELAY_NS = 3.6e12

type Timer = ReturnType<typeof setInterval>

/** A timer that must not keep a Node process (or a page's shim) alive: `unref`, where the timer has it. */
function unreferenced<T> (timer: T): T {
  const handle = timer as { unref?: () => unknown }
  if (typeof handle === 'object' && handle !== null && typeof handle.unref === 'function') handle.unref()
  return timer
}

/** Node's histogram handle with the repeating timer of `createELDHistogram`: each tick records the time since the last. */
class IntervalHandle extends HistogramHandle {
  readonly #resolution: number
  #timer: Timer | undefined

  constructor (resolution: number) {
    super(1, MAX_DELAY_NS, 3)
    this.#resolution = resolution
  }

  start (): void {
    // The interval is the shim's own: no hook hears it, and no store of the code that enabled the monitor is captured.
    this.#timer = unreferenced(untracked(() => globalThis.setInterval(() => { this.recordDelta() }, this.#resolution)))
  }

  stop (): void {
    if (this.#timer !== undefined) globalThis.clearInterval(this.#timer)
    this.#timer = undefined
  }
}

const kEnabled = Symbol('kEnabled')
const kDispose = (Symbol as { dispose?: symbol }).dispose ?? Symbol.for('nodejs.dispose')

/** Node's `SafeMap`: a `Map` of its own name, so the histogram prints as Node's does. */
class SafeMap<K, V> extends Map<K, V> {}

function invalidThisEld (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type ELDHistogram')
}

/** What `monitorEventLoopDelay` answers: the histogram without `record`, `recordDelta` and `add`, started and stopped by `enable` and `disable`. */
export class ELDHistogram extends Histogram {
  declare [kEnabled]: boolean | undefined

  constructor () {
    super()
  }

  /** Starts the timer; false when it already runs. */
  enable (): boolean {
    if (this[kEnabled] === undefined) throw invalidThisEld()
    if (this[kEnabled]) return false
    this[kEnabled] = true
    const handle = this[kHandle] as IntervalHandle
    handle.start()
    return true
  }

  /** Stops the timer; false when it was not running. The samples stay. */
  disable (): boolean {
    if (this[kEnabled] === undefined) throw invalidThisEld()
    if (!this[kEnabled]) return false
    this[kEnabled] = false
    const handle = this[kHandle] as IntervalHandle
    handle.stop()
    return true
  }

  [kDispose] (): void {
    this.disable()
  }
}

export function monitorEventLoopDelay (options: unknown = {}): ELDHistogram {
  validateObject(options, 'options')
  const { resolution = 10 } = options as { resolution?: unknown }
  validateInteger(resolution, 'options.resolution', 1)
  return Reflect.construct(function (this: ELDHistogram) {
    this[kEnabled] = false
    this[kHandle] = new IntervalHandle(resolution)
    this[kMap] = new SafeMap()
  }, [], ELDHistogram) as ELDHistogram
}

// ---- eventLoopUtilization ----

/** How often the meter's timer fires, in milliseconds: low enough that it costs a page nothing. */
export const SAMPLE_MS = 100
/** A timer fires a little after its time on any loop; lateness under this counts as idle, so a quiet page never reads busy. */
export const SLACK_MS = 4

/** What the meter reads of its page, so a test can drive it. */
export interface LoopEnvironment {
  now (): number
  setTimeout (callback: () => void, ms: number): unknown
  /** Calls `onChange` when the page is shown or hidden. */
  onVisibility (onChange: () => void): void
  /** True while a tab nobody sees runs its timers throttled. */
  hidden (): boolean
}

export interface Utilization {
  idle: number
  active: number
  utilization: number
}

/** The page's own clock, timers and visibility. */
export const pageLoop: LoopEnvironment = {
  now: () => globalThis.performance.now(),
  // The timers of the meter and of `loopStart` are the shim's own, as libuv's are in Node: no hook hears one, and none captures the store of
  // the code that first asked, which every re-arm of the meter would carry for the page's whole life.
  setTimeout: (callback, ms) => unreferenced(untracked(() => globalThis.setTimeout(callback, ms))),
  onVisibility (onChange) {
    const page = (globalThis as { document?: { addEventListener?: (type: string, listener: () => void) => void } }).document
    if (typeof page?.addEventListener === 'function') page.addEventListener('visibilitychange', onChange)
  },
  hidden: () => (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === 'hidden'
}

/**
 * A meter of how busy the loop is. The first read starts one timer, every `SAMPLE_MS`, that adds how late it fired (beyond
 * `SLACK_MS`) to `active`; the rest of the time since the first read is `idle`. The estimate reads at most as busy as the loop
 * was: the lateness of a throttled timer (a hidden tab) and any lateness past the time that went by count as idle, and a stall
 * still running is not counted until the timer fires.
 */
export function createEventLoopUtilization (loop: LoopEnvironment = pageLoop): { eventLoopUtilization: (util1?: Utilization, util2?: Utilization) => Utilization, idleTime: () => number } {
  let startedAt = -1
  let active = 0
  let expected = 0
  let hiddenSince = false

  function sample (): void {
    const now = loop.now()
    const late = now - expected
    if (late > SLACK_MS && !hiddenSince && !loop.hidden()) active += late - SLACK_MS
    hiddenSince = false
    expected = now + SAMPLE_MS
    loop.setTimeout(sample, SAMPLE_MS)
  }

  function start (): void {
    startedAt = loop.now()
    expected = startedAt + SAMPLE_MS
    loop.onVisibility(() => { hiddenSince = true })
    loop.setTimeout(sample, SAMPLE_MS)
  }

  /** The milliseconds since the first read, and how many of them were active. */
  function elapsed (): { idle: number, active: number } {
    const total = loop.now() - startedAt
    const counted = Math.min(active, total)
    return { idle: total - counted, active: counted }
  }

  function eventLoopUtilization (util1?: Utilization, util2?: Utilization): Utilization {
    if (startedAt < 0) {
      start()
      return { idle: 0, active: 0, utilization: 0 }
    }
    if (util2) {
      const idle = (util1 as Utilization).idle - util2.idle
      const activeDelta = (util1 as Utilization).active - util2.active
      return { idle, active: activeDelta, utilization: activeDelta / (idle + activeDelta) }
    }
    const now = elapsed()
    if (!util1) return { idle: now.idle, active: now.active, utilization: ratio(now.active, now.idle + now.active) }
    const idleDelta = now.idle - util1.idle
    const activeDelta = now.active - util1.active
    return { idle: idleDelta, active: activeDelta, utilization: ratio(activeDelta, idleDelta + activeDelta) }
  }

  return { eventLoopUtilization, idleTime: () => (startedAt < 0 ? 0 : elapsed().idle) }
}

/** `active / total`, or 0 where no time went by at all. */
function ratio (active: number, total: number): number {
  return total === 0 ? 0 : active / total
}

const meter = createEventLoopUtilization()

/** `performance.eventLoopUtilization` of the page. */
export const eventLoopUtilization = meter.eventLoopUtilization
/** The time the page's loop was idle since the first `eventLoopUtilization`, in milliseconds: `performance.nodeTiming.idleTime`. */
export const loopIdleTime = meter.idleTime
