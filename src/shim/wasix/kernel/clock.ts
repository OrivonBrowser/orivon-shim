// The guest's clocks count milliseconds since the epoch on `performance`'s own steady scale (guest/local/clocks.ts):
// this turns one of its monotonic or real-time nanosecond values into the kernel's `performance.now()`.

/** `performance.now()` at the moment a guest's monotonic clock reads `nanoseconds`. */
export function fromMonotonic (nanoseconds: bigint): number {
  return Number(nanoseconds) / 1e6 - performance.timeOrigin
}

/** `performance.now()` at the moment the wall clock reads `nanoseconds` since the epoch. */
export function fromRealtime (nanoseconds: bigint): number {
  return performance.now() + (Number(nanoseconds) / 1e6 - Date.now())
}
