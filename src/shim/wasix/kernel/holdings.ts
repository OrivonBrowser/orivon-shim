// What the memories of a family take of what its page's renderer can hold (../tab-share.ts). A program grows its memory by an
// instruction of its own, which no call of ours sees: so each is told how large it may be for now, a word its `memory.grow` looks
// at, and the sizes are looked at again and again while there is a page to count for.

import { boundMemory } from '../memory-size.js'
import { NEW_PAGES, type TabShare } from '../tab-share.js'
import type { Kernel } from './types.js'
import { vfsOf } from './vfs/index.js'

const PAGE = 65_536
/** How often the sizes are looked at, and how often once half of what the page can hold is taken. */
const LOOK_MS = 1000
const LOOK_TIGHT_MS = 100
/** After a start they are looked at as often for a second: programs that start together mostly grow together. */
const LOOKS_AT_FIRST = 12
/** A program counts `NEW_PAGES`, 64 MB, at least until it has run so long: what it will take is not known when the next one starts. */
const NEW_MS = 1000

export class Holdings {
  readonly #kernel: Kernel
  readonly #share: () => TabShare
  readonly #counted = new Map<WebAssembly.Memory | SharedArrayBuffer, number>()
  readonly #since = new Map<WebAssembly.Memory | SharedArrayBuffer, number>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #over = false
  #looks = 0

  constructor (kernel: Kernel, share: () => TabShare) {
    this.#kernel = kernel
    this.#share = share
  }

  /** Whether a program that begins with so much memory has room for it, for what a new one is counted at, and for its thread. */
  admits (pages: number): boolean {
    return this.#share().admits(Math.max(pages, NEW_PAGES))
  }

  /** A program begins. */
  begins (): void {
    this.#looks = LOOKS_AT_FIRST
    this.look()
  }

  /** Counts what each memory has now, and says to each how large it may become. */
  look (): void {
    const share = this.#share()
    if (!share.bounded || this.#over) return
    let arena: WebAssembly.Memory | undefined
    const programs = new Map<WebAssembly.Memory, number | undefined>()
    for (const { status, rawMemory, program, memory } of this.#kernel.processes.values()) {
      if (status !== undefined) continue
      programs.set(rawMemory, program.info.sizePage)
      // The memory they share, which has a bound of its own (shared/arena.ts).
      if (memory.upper !== undefined) programs.set(arena = memory.upper, undefined)
    }
    const sizes = new Map<WebAssembly.Memory, number>()
    for (const memory of programs.keys()) {
      // A thread sees another's growth when it next asks.
      const size = memory.grow(0)
      sizes.set(memory, size)
      if (!this.#since.has(memory)) this.#since.set(memory, Date.now())
      const isNew = memory !== arena && Date.now() - (this.#since.get(memory) as number) < NEW_MS
      const pages = isNew ? Math.max(size, NEW_PAGES) : size
      this.#count(memory, pages)
    }
    // The copies of files each program's threads read (vfs/thread-copies.ts), which go with the program.
    const copies = new Set<SharedArrayBuffer>()
    for (const { status, fds } of this.#kernel.processes.values()) if (status === undefined && fds.reads?.copies !== undefined) copies.add(fds.reads.copies)
    for (const each of copies) this.#count(each, Math.ceil(each.byteLength / PAGE))
    for (const each of [...this.#counted.keys()]) if (each instanceof SharedArrayBuffer && !copies.has(each)) this.ended(each)
    const files = vfsOf(this.#kernel)?.copies
    if (files !== undefined) files.full = share.tight
    // Each may take it all, or half where the others may be about to as well: what it asks for past that fails now and not later.
    const room = share.tight ? share.room / 2 : share.room
    for (const [memory, page] of programs) boundMemory(memory, page, (sizes.get(memory) as number) + room)
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => { this.look() }, this.#looks-- > 0 || share.tight ? LOOK_TIGHT_MS : LOOK_MS)
  }

  #count (memory: WebAssembly.Memory | SharedArrayBuffer, pages: number): void {
    this.#share().resize(pages - (this.#counted.get(memory) ?? 0))
    this.#counted.set(memory, pages)
  }

  /** Nothing uses this memory any more. */
  ended (memory: WebAssembly.Memory | SharedArrayBuffer): void {
    const pages = this.#counted.get(memory)
    if (pages === undefined) return
    this.#counted.delete(memory)
    this.#since.delete(memory)
    this.#share().resize(-pages)
  }

  stop (): void {
    this.#over = true
    clearTimeout(this.#timer)
    for (const memory of [...this.#counted.keys()]) this.ended(memory)
  }
}
