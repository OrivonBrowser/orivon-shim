// The guest's clocks (guest/local/clocks.ts): the wall clock counts from the epoch on the computer's clock, the monotonic one
// from the computer's start (../clock-words.ts) on `performance`'s own steady scale. This reads them in the kernel, and turns a nanosecond value of either
// into the kernel's `performance.now()`, by the clock as the process has set it.

import { realtimeMs } from '../../wasi/time.js'
import { startedOf } from '../clock-words.js'
import { nowMs } from './posix-timers.js'

/** Linux's REALTIME, REALTIME_COARSE, REALTIME_ALARM and TAI. */
export const WALL_CLOCKS: ReadonlySet<number> = new Set([0, 5, 8, 11])

/** What a clock that counts no processor time reads now, in milliseconds. */
export const clockReadsMs = (clock: number, offsets: SharedArrayBuffer): number => WALL_CLOCKS.has(clock) ? realtimeMs() : nowMs() - startedOf(offsets)

/** Linux's MONOTONIC_RAW, MONOTONIC_COARSE, BOOTTIME and BOOTTIME_ALARM: read as the monotonic clock. */
const STEADY_CLOCKS: ReadonlySet<number> = new Set([4, 6, 7, 9])

/** What `clock_time_set` added to a clock of a process, in milliseconds: the clocks that read as one share its offset. */
export function offsetMs (offsets: SharedArrayBuffer, clock: number): number {
  const set = new BigInt64Array(offsets)
  const as = WALL_CLOCKS.has(clock) ? 0 : STEADY_CLOCKS.has(clock) ? 1 : clock
  return as < 4 ? Number(Atomics.load(set, as)) / 1e6 : 0
}

/** `performance.now()` at the moment a process's monotonic clock reads `nanoseconds`. */
export function fromMonotonic (nanoseconds: bigint, offsets: SharedArrayBuffer): number {
  return Number(nanoseconds) / 1e6 - offsetMs(offsets, 1) + startedOf(offsets) - performance.timeOrigin
}

/**
 * How often a wait until a time of day looks at the clock again. The browser tells nobody that the computer's clock was set, and such a
 * wait is over when the clock says so, sooner or later than was reckoned as it began.
 */
export const WALL_LOOK_MS = 1000

/** What a process's wall clock reads now, in milliseconds since the epoch. */
export const wallMs = (offsets: SharedArrayBuffer) => (): number => realtimeMs() + offsetMs(offsets, 0)

/** The end of a wait that a process's wall clock is to read `nanoseconds` at, asked again as the wait goes on. */
export const untilRealtime = (nanoseconds: bigint, offsets: SharedArrayBuffer) => (): number => fromRealtime(nanoseconds, offsets)

/** `performance.now()` at the moment a process's wall clock reads `nanoseconds` since the epoch, as that clock is now. */
export function fromRealtime (nanoseconds: bigint, offsets: SharedArrayBuffer): number {
  return performance.now() + (Number(nanoseconds) / 1e6 - offsetMs(offsets, 0) - realtimeMs())
}
