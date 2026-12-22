// The times the lock folder (lock-folder.ts) works by, in one object so a
// test can shorten them.

export const lockTiming = {
  /** A holder that has not beaten for this long is taken for dead. It beats at a quarter of this. */
  staleMs: 20_000,
  /** How long a lock no connection holds is kept, so a run of statements takes the folder once. */
  parkMs: 100,
  /** How often a holder that keeps the folder between statements looks for a realm that asked for it. */
  lookMs: 50,
  /** How long an attempt the busy handler did not make waits for the folder before SQLite is told it is busy. It covers another realm's parked lock. */
  graceMs: 250
}

/** Set by the VFS's `xSleep`, which only the busy handler calls: the next lock attempt is that handler trying again. */
export const busyHandler = { slept: false }

/** Blocks for `ms`: `Atomics.wait` where the thread may block, a spin where it may not (a page's main thread). */
export function pause (ms: number): void {
  if (ms <= 0) return
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const until = performance.now() + ms
    while (performance.now() < until);
  }
}
