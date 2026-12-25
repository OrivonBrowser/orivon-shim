// The allocation that makes an isolate collect (kernel/reclaim.ts says why), used by the kernel and by a guest.

/** The most asked for in one buffer: enough to bring on a collection, and within what every engine allocates. */
const MOST = 1024 * 1024 * 1024

/** With the option the compiler's library of this package does not know yet. */
const Resizable = ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer

export function dropBuffer (bytes: number): void {
  const held: ArrayBuffer[] = []
  try {
    // Its pages are never touched, so they cost address space and no memory. One that may be resized has pages of its own from
    // the system: an ordinary one comes from malloc, which on macOS hands a block of before out again and fills it with zeros.
    for (let left = bytes; left > 0; left -= MOST) {
      const length = Math.min(left, MOST)
      held.push(new Resizable(length, { maxByteLength: length }))
    }
  } catch {}
}
