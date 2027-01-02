// The family's arena (arena/layout.ts) and which pages of it are taken. It is made when first asked for, grows as it is
// used and never shrinks; pages given back are taken again, cleared. The family's limit is on the pages counted, not on
// the addresses taken: a page never written takes no RAM, so a mapping of a file counts what the file holds.

import { ARENA, ARENA_PAGES, PAGE } from '../../arena/layout.js'
import { stepTo } from '../../memory-size.js'
import { E, fail } from '../errno.js'
import type { Kernel } from '../types.js'
import { tellResource } from '../family-resources.js'
import type { Resources } from '../limits.js'

interface Run { at: number, pages: number }

/** The pages left unused above a mapping that is given less than it asked for, for what is mapped after it. */
const SPARE_PAGES = 1024
/** From this size on, pages are looked at before they are cleared, so that clearing does not touch what never was. */
const LOOK_BYTES = 1 << 20

/** Zeroes `from` to `to` of `buffer`; what is large, or `looks` asks for it, is written only where something is not zero already. */
export function zero (buffer: ArrayBufferLike, from: number, to: number, looks = to - from >= LOOK_BYTES): void {
  if (!looks) {
    new Uint8Array(buffer, from, Math.max(0, to - from)).fill(0)
    return
  }
  for (let at = from; at < to;) {
    const end = Math.min(to, (Math.floor(at / PAGE) + 1) * PAGE)
    const words = new Uint32Array(buffer, Math.ceil(at / 4) * 4, Math.max(0, Math.floor(end / 4) - Math.ceil(at / 4)))
    let dirty = (at & 3) !== 0 || (end & 3) !== 0
    for (let i = 0; !dirty && i < words.length; i++) dirty = words[i] !== 0
    if (dirty) new Uint8Array(buffer, at, end - at).fill(0)
    at = end
  }
}

export interface Reserved { readonly address: number, readonly pages: number, readonly capped: boolean }

export class Arena {
  readonly #wasm: typeof WebAssembly
  #memory: WebAssembly.Memory | undefined
  /** Free runs below the top, by where they start; none touches another or the top. */
  #free: Run[] = []
  #top = 0
  #counted = 0

  readonly #held: () => Resources

  constructor (wasm: typeof WebAssembly, held: () => Resources) {
    this.#wasm = wasm
    this.#held = held
  }

  get memory (): WebAssembly.Memory {
    if (this.#memory === undefined) {
      try {
        this.#memory = new this.#wasm.Memory({ initial: 0, maximum: ARENA_PAGES, shared: true })
      } catch {
        throw fail(E.NOMEM)
      }
    }
    return this.#memory
  }

  /** `length` bytes of zeroed pages at `address`. A view, so never held across an await. */
  bytes (address: number, length: number): Uint8Array {
    const from = address - ARENA
    this.memory.grow(0)
    return new Uint8Array(this.memory.buffer, from, length)
  }

  /** Counts `pages` more against the family's limit; ENOMEM where it holds all it may. */
  charge (pages: number): void {
    const { sharedMemoryBytes, declarable } = this.#held()
    const most = Math.min(ARENA_PAGES, Math.ceil(sharedMemoryBytes / PAGE))
    if (this.#counted + pages > most) {
      tellResource('sharedMemoryBytes', most * PAGE, declarable === true)
      throw fail(E.NOMEM)
    }
    this.#counted += pages
  }

  /** Counts what a file grew by, which is in memory already and cannot be refused; fewer pages give some back. */
  grew (pages: number): void {
    this.#counted += pages
  }

  /**
   * Has the pages up to `top` be there and zero. The memory is grown ahead (../../memory-size.ts), and every program of the family
   * reaches what is ahead: one that wrote past its last mapping, or had one there before, leaves that in it.
   */
  #grow (top: number): void {
    const have = this.memory.grow(0)
    if (top > have) {
      try { this.memory.grow(stepTo(have, top, ARENA_PAGES) - have) } catch {
        try { this.memory.grow(top - have) } catch { throw fail(E.NOMEM) }
      }
    }
    zero(this.memory.buffer, this.#top * PAGE, Math.min(top, have) * PAGE, true)
  }

  #clear (at: number, pages: number): void {
    zero(this.memory.buffer, at * PAGE, (at + pages) * PAGE)
  }

  /** Takes `pages` zeroed pages and answers their address. */
  take (pages: number, counted: number = pages): number {
    this.charge(counted)
    try {
      return this.#place(pages)
    } catch (error) {
      this.#counted -= counted
      throw error
    }
  }

  #place (pages: number): number {
    const index = this.#free.findIndex((run) => run.pages >= pages)
    const run = this.#free[index]
    if (run !== undefined) {
      const { at } = run
      run.at += pages
      run.pages -= pages
      if (run.pages === 0) this.#free.splice(index, 1)
      this.#clear(at, pages)
      return ARENA + at * PAGE
    }
    const at = this.#top
    // The last page stays unused: the address after a region at the very end would be zero.
    if (at + pages >= ARENA_PAGES) throw fail(E.NOMEM)
    this.#grow(at + pages)
    this.#top = at + pages
    return ARENA + at * PAGE
  }

  #fits (pages: number): boolean {
    return this.#top + pages < ARENA_PAGES || this.#free.some((run) => run.pages >= pages)
  }

  /**
   * Room for a mapping of a file: `wanted` pages to grow into, or the `asked` for alone. A mapping longer than what is
   * left, of a file that is not, is given the end of the arena: past it there is no memory another could be handed.
   */
  reserve (wanted: number, asked: number, held: number, counted: number): Reserved {
    for (const pages of [wanted, asked]) {
      if (this.#fits(pages)) return { address: this.take(pages, counted), pages, capped: false }
    }
    const end = ARENA_PAGES - 1
    const room = end - this.#top
    const pages = room - SPARE_PAGES >= held ? room - SPARE_PAGES : room
    if (pages < held || pages <= 0) throw fail(E.NOMEM)
    this.charge(counted)
    try {
      this.#grow(end)
    } catch (error) {
      this.#counted -= counted
      throw error
    }
    const gap = end - pages - this.#top
    if (gap > 0) this.#free.push({ at: this.#top, pages: gap })
    this.#top = end
    return { address: ARENA + (end - pages) * PAGE, pages, capped: true }
  }

  /** Makes the `pages` at `address` that many `more`, where what follows is free. */
  extend (address: number, pages: number, more: number, counted: number = more): boolean {
    const end = (address - ARENA) / PAGE + pages
    if (end === this.#top) {
      if (end + more >= ARENA_PAGES) return false
      this.charge(counted)
      this.#grow(end + more)
      this.#top = end + more
      return true
    }
    const index = this.#free.findIndex((run) => run.at === end)
    const run = this.#free[index]
    if (run === undefined || run.pages < more) return false
    this.charge(counted)
    this.#clear(end, more)
    run.at += more
    run.pages -= more
    if (run.pages === 0) this.#free.splice(index, 1)
    return true
  }

  give (address: number, pages: number, counted: number = pages): void {
    this.#counted -= counted
    const freed: Run = { at: (address - ARENA) / PAGE, pages }
    const before = this.#free.findIndex((run) => run.at > freed.at)
    this.#free.splice(before < 0 ? this.#free.length : before, 0, freed)
    const merged: Run[] = []
    for (const run of this.#free) {
      const last = merged[merged.length - 1]
      if (last !== undefined && last.at + last.pages === run.at) last.pages += run.pages
      else merged.push(run)
    }
    const last = merged[merged.length - 1]
    // What reaches the top lowers it, and is cleared as it is taken again.
    if (last !== undefined && last.at + last.pages === this.#top) {
      this.#top = last.at
      merged.pop()
    }
    this.#free = merged
  }
}

const arenas = new WeakMap<Kernel, Arena>()

export function arenaFor (kernel: Kernel): Arena {
  let arena = arenas.get(kernel)
  if (arena === undefined) arenas.set(kernel, arena = new Arena(kernel.options.wasm, () => kernel.resources))
  return arena
}
