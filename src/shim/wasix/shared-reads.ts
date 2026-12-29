// Reading a file without a call to the kernel. The files the site ships never change and their bytes lie in shared memory, so
// a thread that has one open copies from it by itself: a large program reads its archives and its library some ten thousand times
// while it starts, a few bytes at a time, and where the computer is busy each call waits for the kernel's thread and then for
// its own. A file the program made is read the same way from a copy the kernel keeps while it is open (kernel/vfs/thread-copies.ts).
// A block shared by the kernel and the program's threads says which descriptors these are and where each file is read next;
// the kernel writes the first, both move the second.

/** Descriptors from here on are the kernel's to answer. */
const DESCRIPTORS = 1024
/** Open files at once; each has a word for which file it is, and two for its position. */
const OPEN_FILES = 512
const FREE = -1
/** A place whose file is a copy: where its bytes begin and how many there are is said beside it. */
export const COPY = -2
/** Where the positions begin, in units of 8 bytes. */
const PLACES = (DESCRIPTORS + OPEN_FILES) / 2
/** Where the bytes of each copy begin, how many they are, and whether a thread read them since the kernel last looked. */
const STARTS = DESCRIPTORS + OPEN_FILES * 3
const LENGTHS = STARTS + OPEN_FILES
const USED = LENGTHS + OPEN_FILES
const WORDS = USED + OPEN_FILES

/** The most the copies of one program take together. */
export const COPIES_MOST = 1 << 26

/** Memory for the copies, which grows as they need it and every thread sees grow; undefined where the browser has none that does. */
function roomForCopies (): SharedArrayBuffer | undefined {
  if (!('grow' in SharedArrayBuffer.prototype)) return undefined
  return new (SharedArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => SharedArrayBuffer)(0, { maxByteLength: COPIES_MOST })
}

/** Smaller files are left to the kernel: each file listed is sent to every thread. */
export const LEAST_BYTES = 1 << 15

/**
 * Where an open file is read next, as it was at one moment: its lower half is the position, and its upper half counts the
 * times the place was taken and given back. A thread may be in the middle of a read while its file is closed and the place
 * given to another: `move` then finds another count and moves nothing, where it would else have taken bytes from the new
 * file's reader, and `held` says that the bytes it copied may be another file's.
 */
export type PlaceNow = bigint
export const positionOf = (now: PlaceNow): number => Number(now & 0xffffffffn)

export class SharedReads {
  readonly #words: Int32Array
  readonly #places: BigUint64Array

  constructor (readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(WORDS * 4), fresh = false, readonly copies: SharedArrayBuffer | undefined = fresh ? roomForCopies() : undefined) {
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
      this.#counted(slot)
      return slot
    }
    return undefined
  }

  /** A place for an open file whose `length` bytes are kept from `start` on in `copies`. */
  openCopy (start: number, length: number): number | undefined {
    const slot = this.#words.subarray(DESCRIPTORS, DESCRIPTORS + OPEN_FILES).indexOf(FREE)
    if (slot === -1) return undefined
    for (const [from, value] of [[STARTS, start], [LENGTHS, length], [USED, 0], [DESCRIPTORS, COPY]] as const) Atomics.store(this.#words, from + slot, value)
    this.#counted(slot)
    return slot
  }

  /** Gives the place back, and answers where the file was read next. No thread moves it or counts what it copied as the file's from now on. */
  close (slot: number): number {
    // Before the count: who sees the new count sees that nothing is there.
    Atomics.store(this.#words, DESCRIPTORS + slot, FREE)
    return this.#counted(slot)
  }

  /** The count is raised and the position 0; answers the position there was. */
  #counted (slot: number): number {
    for (;;) {
      const now = this.now(slot)
      if (Atomics.compareExchange(this.#places, PLACES + slot, now, BigInt.asUintN(64, ((now >> 32n) + 1n) << 32n)) === now) return positionOf(now)
    }
  }

  /** No descriptor names the place any more. */
  forget (slot: number): void {
    for (let fd = 0; fd < DESCRIPTORS; fd++) if (this.#words[fd] === slot + 1) Atomics.store(this.#words, fd, 0)
  }

  /** Whether a thread read the copy there since this was last asked. */
  wasRead (slot: number): boolean { return Atomics.exchange(this.#words, USED + slot, 0) !== 0 }

  /** What `fd` is from now on: an open file in its place, or nothing a thread may read by itself. */
  put (fd: number, slot: number | undefined): void {
    if (fd >= 0 && fd < DESCRIPTORS) Atomics.store(this.#words, fd, slot === undefined ? 0 : slot + 1)
  }

  // ---- Everybody's ----

  /** The place of the open file `fd` is, or -1. */
  slotOf (fd: number): number { return fd >= 0 && fd < DESCRIPTORS ? Atomics.load(this.#words, fd) - 1 : -1 }

  /** Which file of the list is open there, `COPY`, or -1. */
  fileOf (slot: number): number { return Atomics.load(this.#words, DESCRIPTORS + slot) }

  /** Where the bytes of the copy there are in `copies`: right only if the place is still `held` after they were read. */
  copyAt (slot: number): { readonly start: number, readonly length: number } {
    if (Atomics.load(this.#words, USED + slot) === 0) Atomics.store(this.#words, USED + slot, 1)
    return { start: Atomics.load(this.#words, STARTS + slot), length: Atomics.load(this.#words, LENGTHS + slot) }
  }

  now (slot: number): PlaceNow { return Atomics.load(this.#places, PLACES + slot) }
  /** Whether the place has been the same open file's since `now`. */
  held (slot: number, now: PlaceNow): boolean { return this.now(slot) >> 32n === now >> 32n }
  /** Moves the file to `to` where nobody has moved it since `now`, and it is still the file the place is for. */
  move (slot: number, now: PlaceNow, to: number): boolean {
    return Atomics.compareExchange(this.#places, PLACES + slot, now, (now & ~0xffffffffn) | BigInt(to)) === now
  }
}
