// What the connections to one database in write-ahead log mode share: the
// index's regions, which are the engine's memory, and SQLite's locks on the
// index's slots, held for each open file that asked for them (vfs.ts).

interface Slot { readonly shared: Set<number>, exclusive: number | undefined }

export class WalIndex {
  /** The address of each region that has been mapped. */
  readonly regions: Array<number | undefined> = []
  readonly #slots = new Map<number, Slot>()

  #slot (at: number): Slot {
    let slot = this.#slots.get(at)
    if (slot === undefined) this.#slots.set(at, slot = { shared: new Set(), exclusive: undefined })
    return slot
  }

  /** Takes `count` slots from `offset` for `file`, all of them or none; false is SQLITE_BUSY. */
  lock (file: number, offset: number, count: number, exclusive: boolean): boolean {
    const slots = Array.from({ length: count }, (_, index) => this.#slot(offset + index))
    const taken = (slot: Slot): boolean =>
      (slot.exclusive !== undefined && slot.exclusive !== file) || (exclusive && [...slot.shared].some((holder) => holder !== file))
    if (slots.some(taken)) return false
    for (const slot of slots) {
      if (exclusive) slot.exclusive = file
      else slot.shared.add(file)
    }
    return true
  }

  /** Lets go of `count` slots from `offset`, or of every slot `file` holds. */
  release (file: number, offset = 0, count = Infinity): void {
    for (const [at, slot] of this.#slots) {
      if (at < offset || at >= offset + count) continue
      slot.shared.delete(file)
      if (slot.exclusive === file) slot.exclusive = undefined
    }
  }
}
