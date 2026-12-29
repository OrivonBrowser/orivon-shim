// The copy of a file that a program without the arena has in its own memory where it mapped the file shared: which parts
// of it are mapped, and what the program stored there since the file and the copy last held the same.
//
// Memory that was given back may hold anything by now, and none of that may reach a file: to lose what was stored is bad,
// to write what never was is worse. So each piece is looked up again in `#stores` after every wait.

import { PathError } from '../../../wasi/fds.js'
import type { GuestMemory } from '../../../wasi/memory.js'
import { holdFile } from '../descriptors.js'
import { E } from '../errno.js'
import { storesOf, storingAlone, type Mappable, type StoredCopies } from '../vfs/mapped.js'
import { MAX_READ, type Positioned } from '../vfs/positioned.js'
import { exchange } from './exchange.js'

/** The unit a change is looked for in. */
const BLOCK = 4096
/** How much is compared before others get a turn, for a pass nobody waits for. */
const TURN = 1 << 22

export type Range = readonly [from: number, to: number]

export function without (ranges: readonly Range[], from: number, to: number): Range[] {
  return ranges.flatMap(([start, end]) => [[start, Math.min(end, from)] as const, [Math.max(start, to), end] as const].filter(([low, high]) => low < high))
}

const within = (ranges: readonly Range[], from: number, to: number): Range[] =>
  ranges.map(([start, end]) => [Math.max(start, from), Math.min(end, to)] as const).filter(([low, high]) => low < high)

/** Whether two pieces of the same length differ. Both start on a block: words first, which is four times as fast. */
function differ (one: Uint8Array, other: Uint8Array): boolean {
  const words = one.length >> 2
  if (((one.byteOffset | other.byteOffset) & 3) === 0) {
    const [a, b] = [new Uint32Array(one.buffer, one.byteOffset, words), new Uint32Array(other.buffer, other.byteOffset, words)]
    for (let index = 0; index < words; index++) if (a[index] !== b[index]) return true
    for (let index = words << 2; index < one.length; index++) if (one[index] !== other[index]) return true
    return false
  }
  for (let index = 0; index < one.length; index++) if (one[index] !== other[index]) return true
  return false
}

export interface Place {
  readonly memory: GuestMemory
  readonly address: number
  readonly length: number
  /** Where in the file it starts. */
  readonly offset: number
  /** The file it was mapped from, which holds what the program is to see. */
  readonly file: Positioned
  /** An open file of it that may be written, where the program had one. */
  readonly writer: Positioned | undefined
  /** Whether the program may store in it. */
  readonly write: boolean
}

export class Copy implements StoredCopies {
  readonly place: Place
  readonly node: Mappable
  /** What the file held when the two last agreed; undefined where the family holds too much of it, and the file itself is asked. */
  seen: Uint8Array | undefined
  /** By their place in the copy: the parts that are sure to be mapped, and those of them the program may store in. */
  #mapped: Range[]
  #stores: Range[]
  #writer: Positioned | undefined
  #loading = false
  /** Changes of the file told of while the copy was being filled: what was read before them may be old. */
  #told = 0
  readonly #holds: Array<() => void | Promise<void>>

  constructor (place: Place, seen: Uint8Array | undefined) {
    this.place = place
    this.node = place.file.node as Mappable
    this.seen = seen
    this.#mapped = [[0, place.length]]
    this.#stores = place.write ? [[0, place.length]] : []
    this.#writer = place.writer
    this.#holds = [holdFile(place.file)]
    if (place.writer !== undefined && place.writer !== place.file) this.#holds.push(holdFile(place.writer))
    this.node.copy?.giveUp()
    this.node.copies = [...this.node.copies ?? [], this]
  }

  get writer (): Positioned | undefined { return this.#writer }

  /** The parts of the copy that lie between two addresses and are mapped. */
  mapped (address: number, length: number): Range[] {
    const from = address - this.place.address
    return within(this.#mapped, from, from + length)
  }

  /** Nothing of the range is looked at from now on: it may be given back. */
  leave (from: number, to: number): void {
    this.#mapped = without(this.#mapped, from, to)
    this.#stores = without(this.#stores, from, to)
  }

  get empty (): boolean { return this.#mapped.length === 0 }

  /** The program has the file open for writing after all. */
  adopt (writer: Positioned): void {
    if (this.#writer !== undefined) return
    this.#writer = writer
    this.#holds.push(holdFile(writer))
  }

  /** What of the range may not be stored in. */
  closed (from: number, to: number): Range[] { return this.#stores.reduce((left, [low, high]) => without(left, low, high), [[from, to]] as Range[]) }

  /** The program may store in the range from now on, or no longer. */
  allow (from: number, to: number, write: boolean): void {
    this.#stores = without(this.#stores, from, to)
    if (write) this.#stores.push([from, to])
  }

  #bytes (at: number, length: number): Uint8Array { return this.place.memory.bytes(this.place.address + at, length) }

  /** Fills the range with what the file holds, zeros past its end where `clear`, again while the file changes meanwhile. */
  async fill (from: number, to: number, clear: boolean): Promise<void> {
    const { file, offset } = this.place
    this.#loading = true
    try {
      let told: number
      let again = false
      do {
        told = this.#told
        let at = from
        while (at < to) {
          const data = await file.unstored(offset + at, Math.min(to - at, MAX_READ))
          if (data.length === 0 || this.empty) break
          this.#bytes(at, data.length).set(data)
          this.seen?.set(data, at)
          at += data.length
        }
        if (this.empty) return
        if (clear || again) this.#bytes(at, to - at).fill(0)
        this.seen?.set(this.#bytes(at, to - at), at)
        again = true
      } while (told !== this.#told)
    } finally {
      this.#loading = false
    }
  }

  /** Writes what was stored in the bytes of the file from `from` to `to`. */
  async write (from = 0, to = Infinity): Promise<void> {
    await this.flush(from, to).catch((error: unknown) => { console.error('orivon WASIX host: what a program stored in a mapped file did not reach it', error) })
  }

  /** As `write`, which tells whoever asked why it could not. */
  async flush (from = 0, to = Infinity, yielding = false): Promise<void> {
    const { offset } = this.place
    const [low, high] = [Math.floor((from - offset) / BLOCK) * BLOCK, to - offset]
    if (within(this.#stores, low, high).length === 0) return
    await storingAlone(this.node, async () => {
      for (const [start, end] of within(this.#stores, low, high)) await this.#changes(start, end, yielding)
    })
  }

  /** Asked again after every wait: the pages may have been given back meanwhile. */
  #isSure (from: number, to: number): boolean { return this.#stores.some(([start, end]) => start <= from && to <= end) }

  /** Whether the bytes may hold a store. Where nothing says what the file held, all may. */
  #changed (at: number, end: number): boolean {
    return this.seen === undefined || differ(this.#bytes(at, end - at), this.seen.subarray(at, end))
  }

  async #changes (from: number, to: number, yielding: boolean): Promise<void> {
    const { offset } = this.place
    const file = this.#writer
    if (from >= to || file === undefined) return
    let end = to
    let known = false
    let turn = from + TURN
    for (let at = from; at < end;) {
      if (yielding && at >= turn) {
        await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
        turn = at + TURN
      }
      let stop = Math.min(end, at + BLOCK)
      if (!this.#isSure(at, stop)) return
      if (!this.#changed(at, stop)) { at = stop; continue }
      if (!known) {
        // As Linux: what lies past the end of the file is never written to it.
        try {
          end = Math.min(end, await file.size() - offset)
        } catch (error) {
          // The file was removed and its handle given back: there is nowhere left to write.
          if (error instanceof PathError && error.errno === E.STALE) return
          throw error
        }
        known = true
        continue
      }
      while (stop < end && stop - at < MAX_READ && this.#isSure(at, Math.min(end, stop + BLOCK)) && this.#changed(stop, Math.min(end, stop + BLOCK))) stop = Math.min(end, stop + BLOCK)
      // Another writer's bytes beside the ones stored here stay: only those go into what the file holds now.
      const before = await this.place.file.unstored(offset + at, stop - at)
      const there = before.slice()
      if (!this.#isSure(at, stop)) return
      const live = this.#bytes(at, there.length)
      const { seen } = this
      let some = false
      for (let index = 0; index < there.length; index++) {
        const byte = live[index] as number
        const file = there[index] as number
        const held = seen === undefined ? file : seen[at + index] as number
        if (byte === held) {
          // Another's store, which is in the file by now and which nobody tells of again. Only what was `seen` can differ from it.
          if (file !== held) {
            Atomics.compareExchange(live, index, held, file)
            ;(seen as Uint8Array)[at + index] = file
          }
          continue
        }
        there[index] = byte
        if (seen !== undefined) seen[at + index] = byte
        some = true
      }
      if (some) await file.put(offset + at, there, before, this)
      at = stop
    }
  }

  /**
   * The file was given these bytes, by a call or, where it is said what they were `before`, by another copy, which changed
   * only some: the program sees them, but for what it stored there and nobody has yet.
   */
  wrote (offset: number, data: Uint8Array, before?: Uint8Array): void {
    if (this.#loading) this.#told++
    const { seen } = this
    const start = offset - this.place.offset
    for (const [from, to] of within(this.#mapped, start, start + data.length)) {
      const given = data.subarray(from - start, to - start)
      const live = this.#bytes(from, to - from)
      const held = seen?.subarray(from, to) ?? before?.subarray(from - start, to - start)
      // Every byte a call wrote is as new as what a thread stored while it did.
      if (held === undefined) live.set(given)
      else exchange(live, held, given)
      seen?.set(given, from)
    }
  }

  /** The file was made `length` long: what a mapping holds past that is zeros, as if it were longer again. */
  resized (length: number): void {
    if (this.#loading) this.#told++
    for (const [from, to] of within(this.#mapped, Math.max(0, length - this.place.offset), Infinity)) {
      this.#bytes(from, to - from).fill(0)
      this.seen?.fill(0, from, to)
    }
  }

  /** Lets the copy go: nothing of it is written from now on, once `last` is done. */
  async forget (last: Promise<void>): Promise<void> {
    await last
    const { node } = this
    this.#mapped = this.#stores = []
    const others = node.copies?.filter((copy) => copy !== this) ?? []
    node.copies = others.length === 0 ? undefined : others
    for (const release of this.#holds.splice(0)) await release()
  }
}

/** Fills a new copy, after what others stored in that part of the file has reached it. */
export async function filled (copy: Copy, from: number, to: number, clear = false): Promise<void> {
  const { offset } = copy.place
  await storesOf(copy.node, offset + from, offset + to, copy)
  await storingAlone(copy.node, async () => { await copy.fill(from, to, clear) })
}
