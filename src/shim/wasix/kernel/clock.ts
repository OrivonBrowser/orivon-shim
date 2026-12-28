// The guest's clocks (guest/local/clocks.ts) count from the epoch, the monotonic one on `performance`'s own steady
// scale and the wall clock on the computer's: this reads them in the kernel, and turns a nanosecond value of either
// into the kernel's `performance.now()`, by the clock as the process has set it.

import { realtimeMs } from '../../wasi/time.js'
import { nowMs } from './posix-timers.js'

/** Linux's REALTIME, REALTIME_COARSE, REALTIME_ALARM and TAI. */
const WALL_CLOCKS: ReadonlySet<number> = new Set([0, 5, 8, 11])

/** What a clock that counts no processor time reads now, in milliseconds. */
export const clockReadsMs = (clock: number): number => WALL_CLOCKS.has(clock) ? realtimeMs() : nowMs()

/** Linux's MONOTONIC_RAW, MONOTONIC_COARSE, BOOTTIME and BOOTTIME_ALARM: read as the monotonic clock. */
const STEADY_CLOCKS: ReadonlySet<number> = new Set([4, 6, 7, 9])

/** What `clock_time_set` added to a clock of a process, in milliseconds: the clocks that read as one share its offset. */
export function offsetMs (offsets: SharedArrayBuffer, clock: number): number {
  const set = new BigInt64Array(offsets)
  const as = WALL_CLOCKS.has(clock) ? 0 : STEADY_CLOCKS.has(clock) ? 1 : clock
  return as < set.length ? Number(Atomics.load(set, as)) / 1e6 : 0
}

/** `performance.now()` at the moment a process's monotonic clock reads `nanoseconds`. */
export function fromMonotonic (nanoseconds: bigint, offsets: SharedArrayBuffer): number {
  return Number(nanoseconds) / 1e6 - offsetMs(offsets, 1) - performance.timeOrigin
}

/** `performance.now()` at the moment a process's wall clock reads `nanoseconds` since the epoch. */
export function fromRealtime (nanoseconds: bigint, offsets: SharedArrayBuffer): number {
  return performance.now() + (Number(nanoseconds) / 1e6 - offsetMs(offsets, 0) - realtimeMs())
}
