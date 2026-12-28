// A System V semaphore set: the values, who last changed each, who waits, and what `SEM_UNDO` owes a process.

import { LIMITS } from '../limits.js'
import { E, refuse } from '../errno.js'
import type { Process } from '../types.js'
import { IpcObject, now } from './table.js'

export const IPC_NOWAIT = 0o4000
export const SEM_UNDO = 0o10000
/** Linux's defaults (`SEMVMX`, `SEMOPM`, `SEMMSL`); the sets and semaphores a family may hold are this host's own. */
export const VALUE_MOST = 32767
export const OPS_MOST = 500
export const PER_SET_MOST = 32000
export const SETS_MOST = LIMITS.semaphoreSets
export const SEMAPHORES_MOST = LIMITS.semaphores

export interface Operation { readonly num: number, readonly op: number, readonly flags: number }

export class SemaphoreSet extends IpcObject {
  readonly values: Int32Array
  readonly pids: Int32Array
  /** Calls blocked until a value rises, and until it is zero. */
  readonly rising: Int32Array
  readonly zero: Int32Array
  readonly undo = new Map<Process, Int32Array>()
  otime = 0

  constructor (process: Process, mode: number, readonly count: number) {
    super(process, mode)
    this.values = new Int32Array(count)
    this.pids = new Int32Array(count)
    this.rising = new Int32Array(count)
    this.zero = new Int32Array(count)
  }

  /**
   * Does all the operations, or none and answers the one that cannot go on yet. Linux applies them in order, so a later
   * one sees what an earlier one did to the same semaphore.
   */
  apply (process: Process, operations: readonly Operation[]): Operation | undefined {
    const next = new Map<number, number>()
    const owed = new Map<number, number>()
    for (const operation of operations) {
      const { num, op, flags } = operation
      const value = next.get(num) ?? this.values[num] as number
      if (op === 0 ? value !== 0 : value + op < 0) return operation
      if (value + op > VALUE_MOST) refuse(E.RANGE)
      next.set(num, value + op)
      if ((flags & SEM_UNDO) !== 0 && op !== 0) {
        const adjust = (owed.get(num) ?? this.undo.get(process)?.[num] ?? 0) - op
        if (adjust < -VALUE_MOST - 1 || adjust > VALUE_MOST) refuse(E.RANGE)
        owed.set(num, adjust)
      }
    }
    if (owed.size > 0) {
      let own = this.undo.get(process)
      if (own === undefined) this.undo.set(process, own = new Int32Array(this.count))
      for (const [num, adjust] of owed) own[num] = adjust
    }
    let moved = false
    for (const [num, value] of next) {
      if (this.values[num] !== value) moved = true
      this.values[num] = value
    }
    for (const { num } of operations) this.pids[num] = process.pid
    this.otime = now()
    if (moved) this.changed()
    return undefined
  }

  /** `SETVAL`: what was owed for a value that is set is forgotten. */
  set (process: Process, num: number, value: number): void {
    this.#store(process, num, value)
    this.ctime = now()
    this.changed()
  }

  /** `SETALL`: every value is in before anyone who waits looks. */
  setAll (process: Process, values: readonly number[]): void {
    values.forEach((value, num) => { this.#store(process, num, value) })
    this.ctime = now()
    this.changed()
  }

  #store (process: Process, num: number, value: number): void {
    this.values[num] = value
    this.pids[num] = process.pid
    for (const own of this.undo.values()) own[num] = 0
  }

  /** A process has ended: what it took with `SEM_UNDO` goes back, a value never leaving its range. */
  settle (process: Process): void {
    const own = this.undo.get(process)
    if (own === undefined) return
    this.undo.delete(process)
    let moved = false
    own.forEach((adjust, num) => {
      if (adjust === 0) return
      this.values[num] = Math.min(VALUE_MOST, Math.max(0, (this.values[num] as number) + adjust))
      this.pids[num] = process.pid
      moved = true
    })
    if (moved) {
      this.otime = now()
      this.changed()
    }
  }
}
