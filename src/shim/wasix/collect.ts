// The allocation that makes an isolate collect (kernel/reclaim.ts says why), used by the kernel and by a guest.

/** The most asked for at once: enough to bring on a collection, and within what every engine allocates. */
const MOST = 1024 * 1024 * 1024

export function dropBuffer (bytes: number): void {
  try {
    // Its pages are never touched, so they cost address space and no memory.
    void new ArrayBuffer(Math.min(bytes, MOST))
  } catch {}
}
