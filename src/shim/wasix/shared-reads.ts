// Reading what the site ships without a call to the kernel. Those files never change and their bytes lie in shared memory, so
// a thread that has one open copies from it by itself: a large program reads its archives and its library some ten thousand times
// while it starts, a few bytes at a time, and where the computer is busy each call waits for the kernel's thread and then for
// its own. A block shared by the kernel and the program's threads says which descriptors these are and where each file is
// read next; the kernel writes the first, both move the second.

/** Descriptors from here on are the kernel's to answer. */
const DESCRIPTORS = 1024
/** Open files at once; each has a word for which file it is, and two for its position. */
const OPEN_FILES = 512
const FREE = -1
/** Where the positions begin, in units of 8 bytes. */
const PLACES = (DESCRIPTORS + OPEN_FILES) / 2

/** Smaller files are left to the kernel: each file listed is sent to every thread. */
export const LEAST_BYTES = 1 << 15

/**
 * Where an open file is read next, as it was at one moment: its lower half is the position, and its upper half counts the
 * files that have had the place. A thread may be in the middle of a read while its file is closed and the place given to
 * another: `move` then finds another count and moves nothing, where it would else have taken bytes from the new file's reader.
 */
export type PlaceNow = bigint
export const positionOf = (now: PlaceNow): number => Number(now & 0xffffffffn)

export class SharedReads {
  readonly #words: Int32Array
  readonly #places: BigUint64Array

  constructor (readonly buffer: SharedArrayBuffer = new SharedArrayBuffer((DESCRIPTORS + OPEN_FILES * 3) * 4), fresh = false) {
    this.#words = new Int32Array(buffer)
    this.#places = new BigUint64Array(buffer)
    if (fresh) for (let slot = 0; slot < OPEN_FILES; slot++) this.#words[DESCRIPTORS + slot] = FREE
  }

  // ---- The kernel's ----

  /** A place for an open file of the list's `file`; undefined where all are taken. */
  open (file: number): number | undefined {
    for (let slot = 0; slot < OPEN_FILES; slot++) {
      if (this.#words[DESCRIPTORS + slot] !== FREE) continue
      // The file before the count: who sees the new count sees the new file.
      Atomics.store(this.#words, DESCRIPTORS + slot, file)
      Atomics.store(this.#places, PLACES + slot, ((this.now(slot) >> 32n) + 1n) << 32n)
      return slot
    }
    return undefined
  }

  close (slot: number): void { Atomics.store(this.#words, DESCRIPTORS + slot, FREE) }

  /** What `fd` is from now on: an open file in its place, or nothing a thread may read by itself. */
  put (fd: number, slot: number | undefined): void {
    if (fd >= 0 && fd < DESCRIPTORS) Atomics.store(this.#words, fd, slot === undefined ? 0 : slot + 1)
  }

  // ---- Everybody's ----

  /** The place of the open file `fd` is, or -1. */
  slotOf (fd: number): number { return fd >= 0 && fd < DESCRIPTORS ? Atomics.load(this.#words, fd) - 1 : -1 }

  /** Which file of the list is open there, or -1. */
  fileOf (slot: number): number { return Atomics.load(this.#words, DESCRIPTORS + slot) }

  now (slot: number): PlaceNow { return Atomics.load(this.#places, PLACES + slot) }
  /** Moves the file to `to` where nobody has moved it since `now`, and it is still the file the place is for. */
  move (slot: number, now: PlaceNow, to: number): boolean {
    return Atomics.compareExchange(this.#places, PLACES + slot, now, (now & ~0xffffffffn) | BigInt(to)) === now
  }
}
