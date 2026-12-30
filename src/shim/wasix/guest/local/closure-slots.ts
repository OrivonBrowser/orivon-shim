// Which table slots are closures' in this thread. A thread allocates from slots it reserved itself, so two threads never
// hand out the same one: in a program that loads libraries, reserving them grows every thread's table alike. A slot
// another thread frees goes back to the thread that reserved it, through the record every thread repeats. A slot that held a
// closure is used again once no thread holds the old one, which one that computes would call without looking at the record.

import { CASTS_FETCH } from '../../call-casts.js'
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
  /** Slots nobody holds anything in. */
  readonly #free: number[] = []
  /** Slots of closures that are no more, which other threads may still hold. */
  #left: number[] = []
  /** Slots the others were told to empty, and how long the record was then. */
  #clearing: Array<{ readonly slots: readonly number[], readonly at: number }> = []

  constructor (guest: Guest) {
    this.#guest = guest
  }

  /** What was freed, where a batch of it can be used again. */
  #again (): void {
    if (this.#left.length >= BATCH && this.#guest.publishClear !== undefined) {
      const slots = this.#left
      this.#left = []
      this.#clearing.push({ slots, at: this.#guest.publishClear(slots) })
    }
    if (this.#clearing.length === 0) return
    const level = this.#guest.call('$dl_level')
    for (const { slots } of this.#clearing.filter(({ at }) => at <= level)) this.#free.push(...slots)
    this.#clearing = this.#clearing.filter(({ at }) => at > level)
  }

  /** A free slot; undefined when the table cannot grow. */
  allocate (): number | undefined {
    if (this.#free.length === 0) this.#again()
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
    // With every change waited for, all have the next closure of the slot before anybody can call it.
    if (this.#guest.instance?.exports[CASTS_FETCH] === undefined) this.#free.push(slot)
    else this.#left.push(slot)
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
