// Processor time of a program: each thread's time on the engine, less what it spent blocked. One table for each
// process, in shared memory, so that a thread reads its program's time without asking the kernel. A thread writes
// its own row: when it began, how long it has been blocked, and since when if it is blocked now. The rows of threads
// that are gone are folded into the first number.

/** The most threads one family gets, whatever it declares (`kernel/family-resources.ts`). */
export const TAB_THREADS = 800
/** One row per thread a process may have. */
const SLOTS = TAB_THREADS
const RETIRED = 0
const ROW = 3
const enum Field { Start = 0, Blocked = 1, Since = 2 }
const BYTES = (1 + SLOTS * ROW) * Float64Array.BYTES_PER_ELEMENT

/** Milliseconds comparable between Workers: each one's own origin plus its own time since. */
export const sharedNow = (): number => performance.timeOrigin + performance.now()

export function createCpuTimes (): SharedArrayBuffer {
  return new SharedArrayBuffer(BYTES)
}

export class CpuTimes {
  readonly #words: Float64Array
  /** The row the next thread takes: they are used in turn, so a thread on its way out writes no new one's row. */
  #next = 0
  readonly #taken = new Set<number>()

  constructor (buffer: SharedArrayBuffer) {
    this.#words = new Float64Array(buffer)
  }

  #at (slot: number, field: Field): number {
    return 1 + slot * ROW + field
  }

  /** The kernel's: a row for a thread that is about to start. */
  claim (): number {
    let slot = this.#next % SLOTS
    for (let tried = 0; tried < SLOTS && this.#taken.has(slot); tried++) slot = (slot + 1) % SLOTS
    this.#next = slot + 1
    this.#taken.add(slot)
    this.#words.fill(0, this.#at(slot, Field.Start), this.#at(slot, Field.Start) + ROW)
    return slot
  }

  /** The kernel's: folds a thread that is over into the program's total. */
  retire (slot: number, now = sharedNow()): void {
    if (!this.#taken.delete(slot)) return
    this.#words[RETIRED] = (this.#words[RETIRED] as number) + this.thread(slot, now)
    this.#words[this.#at(slot, Field.Start)] = 0
  }

  begin (slot: number, now = sharedNow()): void {
    this.#words[this.#at(slot, Field.Start)] = now
  }

  /** The thread's: it is about to block. */
  blocks (slot: number, now = sharedNow()): void {
    this.#words[this.#at(slot, Field.Since)] = now
  }

  /** The thread's: it runs again. */
  wakes (slot: number, now = sharedNow()): void {
    const since = this.#words[this.#at(slot, Field.Since)] as number
    if (since === 0) return
    this.#words[this.#at(slot, Field.Since)] = 0
    this.#words[this.#at(slot, Field.Blocked)] = (this.#words[this.#at(slot, Field.Blocked)] as number) + Math.max(0, now - since)
  }

  /** For how long the thread has been blocked, in milliseconds; 0 while it runs. */
  blockedFor (slot: number, now = sharedNow()): number {
    const since = this.#words[this.#at(slot, Field.Since)] as number
    return since === 0 ? 0 : Math.max(0, now - since)
  }

  /** What one thread has used, in milliseconds. */
  thread (slot: number, now = sharedNow()): number {
    const start = this.#words[this.#at(slot, Field.Start)] as number
    if (start === 0) return 0
    const since = this.#words[this.#at(slot, Field.Since)] as number
    return Math.max(0, now - start - (this.#words[this.#at(slot, Field.Blocked)] as number) - (since === 0 ? 0 : now - since))
  }

  /** What the program has used: its threads and those that are gone. */
  total (now = sharedNow()): number {
    let sum = this.#words[RETIRED] as number
    for (let slot = 0; slot < SLOTS; slot++) sum += this.thread(slot, now)
    return sum
  }
}
