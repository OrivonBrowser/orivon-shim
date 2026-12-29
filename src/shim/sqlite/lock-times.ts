// How long the lock folder (lock-protocol.ts) waits for a holder, in one object so a test can shorten it. A leaf: the kernel of the
// site's programs has it too.

export const lockTiming = {
  /** A holder whose mark was not written for this long is taken for dead. It beats at a quarter of this. */
  staleMs: 20_000,
  /** How long a commit waits for statements that are being read, and a statement for a commit, before SQLITE_BUSY and beside `timeout`. */
  graceMs: 100
}
