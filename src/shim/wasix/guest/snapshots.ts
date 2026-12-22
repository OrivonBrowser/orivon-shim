// The stacks `setjmp` saved in one thread. A jmp_buf holds no frames, only a number that says which of these is meant, and
// a program copies jmp_bufs freely, so a snapshot lives while its number is anywhere in the program's memory: the memory
// is searched for the numbers when the table has doubled and what it holds is worth the search, which costs the memory's
// size. A table that outgrows its most fails the next setjmp.

import type { Globals } from './asyncify.js'
import type { HandlerFrame } from './reentry.js'

export interface Snapshot {
  readonly frames: Uint8Array
  readonly globals: Globals
  /** The signal handlers that were running when it was taken. */
  readonly handlers: readonly HandlerFrame[]
}

/** The bytes of a jmp_buf this host writes: a word the C library leaves to the host, then 16 of the snapshot's number. */
export const SNAPSHOT_STRUCT = 24
/** Snapshots and bytes a thread may keep alive. */
const MOST = 65_536
const MOST_BYTES = 256 * 1024 * 1024
const FIRST_SWEEP = 64
/** The table is searched once it holds this share of the memory's size, or this many snapshots. */
const SWEPT_SHARE = 1 / 16
const SWEPT_COUNT = MOST / 4

export class Snapshots {
  /** Marks the jmp_bufs of this thread; another thread's are not this table's to read. */
  readonly tag: readonly [number, number]
  readonly kept: Map<number, Snapshot>
  #next: number
  #bytes = 0
  #sweepAt = FIRST_SWEEP

  constructor (tag?: readonly [number, number], kept: Iterable<readonly [number, Snapshot]> = [], next = 1) {
    this.tag = tag ?? [1 + Math.floor(Math.random() * 0xfffffffe), 1 + Math.floor(Math.random() * 0xfffffffe)]
    this.kept = new Map(kept)
    for (const { frames } of this.kept.values()) this.#bytes += frames.length
    this.#next = next
  }

  get next (): number {
    return this.#next
  }

  /** Writes a jmp_buf at `at` and keeps the snapshot it names; false when the table is full. */
  take (memory: WebAssembly.Memory, at: number, user: number, snapshot: Snapshot): boolean {
    // A jmp_buf, or one the sweep must see, may lie where another thread has just grown the memory.
    memory.grow(0)
    const id = this.#next++
    const view = new DataView(memory.buffer)
    view.setBigUint64(at, BigInt(user), true)
    view.setUint32(at + 8, id, true)
    view.setUint32(at + 12, 0, true)
    view.setUint32(at + 16, this.tag[0], true)
    view.setUint32(at + 20, this.tag[1], true)
    this.kept.set(id, snapshot)
    this.#bytes += snapshot.frames.length
    const worth = this.#bytes >= memory.buffer.byteLength * SWEPT_SHARE || this.kept.size >= SWEPT_COUNT
    if ((this.kept.size >= this.#sweepAt && worth) || this.kept.size > MOST || this.#bytes > MOST_BYTES) this.#sweep(memory)
    return this.kept.size <= MOST && this.#bytes <= MOST_BYTES
  }

  /** The snapshot a jmp_buf names, or undefined when it names none of this thread's. */
  find (memory: WebAssembly.Memory, at: number): Snapshot | undefined {
    memory.grow(0)
    const view = new DataView(memory.buffer)
    if (view.getUint32(at + 16, true) !== this.tag[0] || view.getUint32(at + 20, true) !== this.tag[1]) return undefined
    return this.kept.get(view.getUint32(at + 8, true))
  }

  #sweep (memory: WebAssembly.Memory): void {
    const words = new Uint32Array(memory.buffer)
    const [low, high] = this.tag
    const live = new Set<number>()
    // A jmp_buf may sit at any word, when a program packs it into a struct of its own.
    for (let at = words.indexOf(low, 4); at !== -1; at = words.indexOf(low, at + 1)) {
      if (words[at + 1] === high && words[at - 1] === 0) live.add(words[at - 2] as number)
    }
    for (const [id, snapshot] of this.kept) {
      if (live.has(id)) continue
      this.kept.delete(id)
      this.#bytes -= snapshot.frames.length
    }
    this.#sweepAt = Math.max(FIRST_SWEEP, this.kept.size * 2)
  }
}
