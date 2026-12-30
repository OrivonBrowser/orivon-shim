// The table of a program linked statically, kept level across its threads through the kernel's record that a program with
// libraries keeps (dynamic/log.ts): the slots it reserved, its closures, and the libraries it opened (libraries.ts beside this).

import { Flag } from '../../channel.js'
import type { AnyCallName } from '../../abi.js'
import { entriesOf, type LinkEntry } from '../dynamic/log.js'
import type { Guest } from '../types.js'
import type { ScalarKind } from '../wasm-writer.js'
import { tableOf } from './functions.js'
import { VALUE_TYPES } from './value-types.js'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

export class ClosureRecord {
  readonly #guest: Guest
  #applied = 0
  #busy = false
  /**
   * Slots of the record that this thread's table has yet to get. An engine takes some 20 bytes for each in every thread, and a
   * program that makes code reserves tens of thousands which most of its threads never use.
   */
  #owed = 0

  constructor (guest: Guest) {
    this.#guest = guest
  }

  /** Applies what other threads did since this one last looked. */
  attend (): void {
    if (this.#busy) return
    this.#busy = true
    try {
      while ((this.#guest.channel.flags & Flag.LINK) !== 0) {
        this.#guest.channel.clearFlag(Flag.LINK)
        this.#catchUp()
      }
    } finally { this.#busy = false }
  }

  /** What a thread that starts, or a copy of the program, has not seen: it came with the start, and what is newer has a flag up. */
  start (entries: readonly LinkEntry[]): void {
    this.#busy = true
    try { this.#apply(entries) } finally { this.#busy = false }
    this.attend()
  }

  #apply (entries: readonly LinkEntry[]): void {
    for (const entry of entries) {
      if (entry.op === 'slots') this.#owed = Math.max(this.#owed, entry.base + entry.count - (tableOf(this.#guest)?.length ?? 0))
      else if (entry.op === 'closure') {
        this.reach(entry.slot + 1)
        this.#guest.onClosure?.(entry.slot, {
          backing: entry.backing,
          environment: entry.environment,
          parameters: entry.parameters.map((code) => VALUE_TYPES[code] as ScalarKind),
          results: entry.results.map((code) => VALUE_TYPES[code] as ScalarKind)
        })
      } else if (entry.op === 'clear') this.#guest.onClosuresClear?.(entry.slots)
      else if (entry.op === 'free') this.#guest.onClosureFree?.(entry.slot)
      else if (entry.op !== 'nothing') {
        // A library's slots come after all that were reserved before it.
        this.reach(Infinity)
        this.#guest.onLibrary?.(entry)
      }
      this.#applied += entriesOf(entry)
    }
  }

  #catchUp (): void {
    for (;;) {
      const errno = this.#guest.channel.call('$dl_log', [this.#applied])
      const data = this.#guest.channel.answerData()
      this.#guest.attend()
      if (errno !== 0) return
      const entries = JSON.parse(decoder.decode(data)) as LinkEntry[]
      if (entries.length === 0) break
      this.#apply(entries)
    }
    this.#guest.call('$dl_applied', this.#applied)
  }

  /** How long the table is by the record, whatever of it this thread has. */
  get length (): number { return (tableOf(this.#guest)?.length ?? 0) + this.#owed }

  /** Gives this thread's table its slots below `length`, as far as the record has them. True where it got any. */
  reach (length: number): boolean {
    const table = tableOf(this.#guest)
    const missing = Math.min(this.#owed, length - (table?.length ?? 0))
    if (table === undefined || missing <= 0) return false
    table.grow(missing)
    this.#owed -= missing
    return true
  }

  /** `count` new slots at the end of every thread's table; undefined when the table cannot grow. */
  reserve (count: number): number | undefined {
    return this.locked(() => {
      let base: number | undefined
      try {
        // Its own table shows whether an engine gives as many.
        this.reach(Infinity)
        base = tableOf(this.#guest)?.grow(count)
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
      }
      if (base !== undefined) this.entry('$dl_slots', base, count)
      return base
    })
  }

  publish (name: AnyCallName, ...args: number[]): number {
    return this.locked(() => this.entry(name, ...args))
  }

  /** Closure slots this thread gives up; how long the record is with that. */
  clear (slots: readonly number[]): number {
    return this.locked(() => {
      const errno = this.#guest.channel.tell('$dl_clear', encoder.encode(JSON.stringify(slots)))
      this.#guest.attend()
      if (errno === 0) this.#applied++
      return this.#applied
    })
  }

  /** Records a change this thread already made, for every other thread to repeat. */
  entry (name: AnyCallName, ...args: number[]): number {
    const errno = this.#guest.call(name, ...args)
    if (errno === 0) this.#applied++
    return errno
  }

  /** An entry this thread recorded without `entry`. */
  did (): void { this.#applied++ }

  /** Runs `work` while no other thread changes the record, with this thread level with it. */
  locked<T> (work: () => T): T {
    this.#guest.call('$dl_lock')
    const busy = this.#busy
    this.#busy = true
    try {
      if (!busy) this.#catchUp()
      return work()
    } finally {
      this.#busy = busy
      this.#guest.call('$dl_unlock')
    }
  }
}

const records = new WeakMap<Guest, ClosureRecord>()

/** The record of a statically linked program whose table grows as it runs. */
export function closureRecordOf (guest: Guest): ClosureRecord {
  let record = records.get(guest)
  if (record === undefined) records.set(guest, record = new ClosureRecord(guest))
  return record
}

const GROWS = new Set(['closure_allocate', 'code_slots', 'dlopen'])

/** Whether the program's imports say its table grows as it runs: for closures, for code it makes (code.ts), or for libraries. */
export const growsTable = (guest: Guest): boolean => guest.run.info.imports.some((entry) => GROWS.has(entry.name))
