// Which table slots are closures' in this thread. A thread allocates from slots it reserved itself, so two threads never
// hand out the same one: in a program that loads libraries, reserving them grows every thread's table alike. A slot
// another thread frees goes back to the thread that reserved it, through the record every thread repeats.

import { reserveTableSlots, sessionOf } from '../dynamic/index.js'
import type { Guest } from '../types.js'
import { closureRecordOf } from './closure-record.js'
import { tableOf } from './functions.js'

/** Slots reserved at once: a table grows in one step for many closures. */
const BATCH = 100

class ClosureSlots {
  readonly #guest: Guest
  /** The slots this thread reserved, and whether each is in use. */
  readonly #used = new Map<number, boolean>()
  /** Slots other threads prepared closures in. */
  readonly #others = new Set<number>()
  readonly #free: number[] = []

  constructor (guest: Guest) {
    this.#guest = guest
  }

  /** A free slot; undefined when the table cannot grow. */
  allocate (): number | undefined {
    let slot = this.#free.pop()
    if (slot === undefined) {
      try {
        if (this.#guest.run.info.dynamic === undefined) slot = closureRecordOf(this.#guest).reserve(BATCH)
        else slot = sessionOf(this.#guest) === undefined ? tableOf(this.#guest)?.grow(BATCH) : reserveTableSlots(this.#guest, BATCH)
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
      }
      if (slot === undefined) return undefined
      for (let next = slot + 1; next < slot + BATCH; next++) {
        this.#used.set(next, false)
        this.#free.push(next)
      }
    }
    this.#used.set(slot, true)
    return slot
  }

  /** Whether this thread reserved the slot, so that only it hands the slot out again. */
  owns (slot: number): boolean {
    return this.#used.has(slot)
  }

  /** A slot that is not one of this thread's closures in use is left as it is. */
  free (slot: number): void {
    if (this.#used.get(slot) !== true) return
    this.#used.set(slot, false)
    this.#free.push(slot)
  }

  /** A slot another thread made a closure in. */
  note (slot: number): void {
    if (!this.#used.has(slot)) this.#others.add(slot)
  }

  has (slot: number): boolean {
    return this.#used.has(slot) || this.#others.has(slot)
  }
}

const all = new WeakMap<Guest, ClosureSlots>()

export function closureSlotsOf (guest: Guest): ClosureSlots {
  let slots = all.get(guest)
  if (slots === undefined) all.set(guest, slots = new ClosureSlots(guest))
  return slots
}
