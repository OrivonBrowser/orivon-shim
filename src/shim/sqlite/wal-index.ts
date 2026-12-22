// What this realm's connections to one database in write-ahead log mode share:
// the index's regions, which are the engine's memory, and SQLite's locks on the
// index's slots, held for each open file that asked for them (vfs.ts). Another
// realm has an index of its own. When it wrote the log this one is made void, by
// writing its header (SQLite's `WalIndexHdr`, twice, then `WalCkptInfo`): SQLite
// then reads the log again, as it does after a crash.

/** SQLite's lock slots on the index: the writer's, the checkpointer's, the recovery's, and one for each read mark. */
export const SLOT_WRITE = 0
export const SLOT_CHECKPOINT = 1
export const SLOT_RECOVER = 2
/** The mark of the readers that use the database alone; the others follow. */
export const SLOT_READ = 3
export const READ_MARKS = 5

const HEADER = 48
const CHANGE = 8
const MOST_FRAME = 16
const SALT = 32
const CHECKSUM = 40
const BACKFILLED = 96
const VERSION = 3_007_000
const NO_MARK = 0xffffffff

/** The frames in the log and those of them a checkpoint has copied, as the index at `region` says. */
export function logCounts (heap: Uint8Array, region: number): { readonly frames: number, readonly copied: number } {
  const view = new DataView(heap.buffer, heap.byteOffset + region)
  return { frames: view.getUint32(MOST_FRAME, true), copied: view.getUint32(BACKFILLED, true) }
}

/** Makes the index at `region` void: whoever looks at it next reads the log. */
export function voidIndex (heap: Uint8Array, region: number): void {
  heap.fill(0, region, region + 2 * HEADER)
}

/**
 * Makes the index at `region` one of an empty log. A connection takes its pages for good while the header is the one it
 * knows, and an empty log's would be the same each time: this one has numbers of its own, which are also the next log's salts.
 */
export function emptyIndex (heap: Uint8Array, region: number): void {
  const view = new DataView(heap.buffer, heap.byteOffset + region)
  heap.fill(0, region, region + HEADER)
  view.setUint32(0, VERSION, true)
  view.setUint8(12, 1)
  for (const at of [CHANGE, SALT, SALT + 4]) view.setUint32(at, crypto.getRandomValues(new Uint32Array(1))[0]!, true)
  let [first, second] = [0, 0]
  for (let at = 0; at < CHECKSUM; at += 8) {
    first = (first + view.getUint32(at, true) + second) >>> 0
    second = (second + view.getUint32(at + 4, true) + first) >>> 0
  }
  view.setUint32(CHECKSUM, first, true)
  view.setUint32(CHECKSUM + 4, second, true)
  heap.copyWithin(region + HEADER, region, region + HEADER)
  view.setUint32(BACKFILLED, 0, true)
  for (let mark = 0; mark < READ_MARKS; mark++) view.setUint32(BACKFILLED + 4 + 4 * mark, mark === 0 ? 0 : NO_MARK, true)
}

/** Whether the index at `region` is one SQLite has made, of an empty log. */
export function saysEmpty (heap: Uint8Array, region: number): boolean {
  const view = new DataView(heap.buffer, heap.byteOffset + region)
  return view.getUint8(12) === 1 && view.getUint32(MOST_FRAME, true) === 0
}

interface Slot { readonly shared: Set<number>, exclusive: number | undefined }

export class WalIndex {
  /** The address of each region that has been mapped. */
  readonly regions: Array<number | undefined> = []
  readonly #slots = new Map<number, Slot>()
  /** The files whose connection has the index mapped. */
  readonly mapped = new Set<number>()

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

  /** Whether `file` is in a read transaction. */
  reads (file: number): boolean {
    for (let mark = 0; mark < READ_MARKS; mark++) if (this.#slot(SLOT_READ + mark).shared.has(file)) return true
    return false
  }

  /** Whether `file` holds `slot` alone. */
  owns (file: number, slot: number): boolean { return this.#slot(slot).exclusive === file }

  /** Whether a connection reads the log itself, and not the database alone. */
  get inUse (): boolean {
    for (let mark = 1; mark < READ_MARKS; mark++) if (this.#slot(SLOT_READ + mark).shared.size > 0) return true
    return this.#slot(SLOT_WRITE).exclusive !== undefined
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
