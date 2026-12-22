// How long the lock folder (lock-folder.ts) waits for a holder, in one object
// so a test can shorten it, and the busy handler's wait.

export const lockTiming = {
  /** A holder whose mark was not written for this long is taken for dead. It beats at a quarter of this. */
  staleMs: 20_000,
  /** How long a commit waits for statements that are being read, and a statement for a commit, before SQLITE_BUSY and beside `timeout`. */
  graceMs: 100
}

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
