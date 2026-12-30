// What makes an isolate collect (kernel/reclaim.ts says why), used by the kernel and by a guest.

import type { TabShare } from './tab-share.js'

/**
 * An engine begins a collection once buffers took 64 MB since the last one, and works at it the harder the more they took. With
 * 1 GiB, 24 ended programs of 100 MB came to 130 MB at their highest on Linux; with 520 MB, to 650 and up to 1,250. The second
 * is for a computer that has not that much to give at the moment: on Windows 65 and 130 MB gave nothing back, and 520 did every
 * time (`tests/ended-memory.test.ts`).
 */
const ENOUGH = [1024 * 1024 * 1024, 520 * 1024 * 1024]

/** With the option and the method the compiler's library of this package does not know yet. */
const Resizable = ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }

/** The pages of the first of them, which count towards what the sandbox lets a page have for the moment they are there. */
const PAGES = (ENOUGH[0] as number) / 65_536

/**
 * The engine collects in steps, between other tasks: where nothing goes on any more, it may stop halfway. Many threads of a page may do
 * this at once, so each counts its buffer in `share`, and collects at once instead where the page has no room for one more.
 */
export function collectSoon (share?: TabShare): void {
  if (share === undefined) begin(); else if (!share.briefly(PAGES, begin)) collectNow()
}

function begin (): void {
  for (const length of ENOUGH) {
    try {
      // Its pages are never touched, so they cost address space and no memory. One that may be resized has pages of its own from
      // the system: an ordinary one comes from malloc, which on macOS hands a block of before out again and fills it with zeros.
      // Given back at once: Windows counts all of it as used for as long as it is held, for each isolate that does this.
      new Resizable(length, { maxByteLength: length }).transfer?.(0)
      return
    } catch {}
  }
}

/** More than any computer has, and the most a page may name: a longer one is refused there before anything is tried. */
const REFUSED = [2 ** 52, 2 ** 35 - 1]

/**
 * The engine has collected all it can when this returns, which takes some tens of milliseconds: it does so before it refuses a buffer
 * the system does not give. It drops the code it made in a hurry of every WebAssembly module too, for all threads of
 * the process, and each function is compiled again when a thread next calls it: never for what one running thread left. It takes no
 * memory, where a buffer large enough to have the same effect is counted as used on Windows.
 */
export function collectNow (): void {
  for (const length of REFUSED) {
    try {
      void new ArrayBuffer(length)
    } catch (error) {
      if (!String(error).includes('Invalid')) return
    }
  }
}
