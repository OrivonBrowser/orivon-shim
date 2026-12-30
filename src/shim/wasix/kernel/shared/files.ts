// A file mapped shared: one region for the file, whoever maps it. It is filled from the file when first mapped, the
// family's reads and writes of the file go through it, and what is changed through memory is written back.
//
// The life of a region, which everything here follows:
//  - loading: the node has it at once. Reads go to the file; writes and changes of length wait in the region's chain.
//  - mapped: reads and writes go through the arena. The chain runs write-backs, `ftruncate` and writes that touch
//    mapped bytes one after another, so that none undoes another. A piece is taken from memory as it is written.
//  - grown: a mapping that reaches further fills the new part in the chain, and only then is it read, written back or
//    mapped. Writes wait in the chain meanwhile.
//  - written back: on `msync`, once a second, at `munmap` (which answers after it) and at the end of a process.
//  - given back: with the last mapping, after a write-back in the chain, unless it was mapped again meanwhile. From
//    then on nothing here touches its pages.
//  - a process ends: its mappings go once no thread of it can still run, and the family's end waits for the writing.

import { PathError } from '../../../wasi/fds.js'
import { ARENA, PAGE } from '../../arena/layout.js'
import { holdFile } from '../descriptors.js'
import { E, fail } from '../errno.js'
import { storesOf, type Mappable, type Mapped } from '../vfs/mapped.js'
import { openedPath } from '../vfs/made/opened.js'
import { MAX_READ, type Positioned } from '../vfs/positioned.js'
import { zero } from './arena.js'
import { exchange } from './exchange.js'
import { writeChanged } from './write-back.js'
import { pagesOf, type Mappings, type Region } from './mappings.js'

/** A region starts at least this long, so that a file that grows a little stays where it is. */
const LEAST_PAGES = 16

interface Holder { readonly file: Positioned, readonly release: () => void | Promise<void> }

class FileRegion implements Region, Mapped {
  address = 0
  pages = 0
  maps = 0
  label: string | undefined
  inode: number | undefined
  /** What the file holds, as far as this region last saw: the blocks that differ from it are to be written. */
  #seen = new Uint8Array(0)
  #size = 0
  /** A file of the region that may be written, and one that may be read. */
  #writer: Holder | undefined
  #reader: Holder | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  #ticking = false
  #chain: Promise<unknown> = Promise.resolve()
  #loaded = false
  #gone = false
  /** The bytes from the start that hold the file: nothing past them is read from memory or written back. */
  #filled = 0
  /** The pages counted against the family's limit: those the file fills, not those reserved. */
  #counted = 0
  /** Given less than the mapping asked for, so it never grows. */
  #capped = false
  #growing = 0
  /** Mappings on the way, which the region is not given back under. */
  #claims = 0
  /** What the file system told of while a part loaded: what was read before it may be old. */
  #told = 0
  /** Resolves once the region is filled. */
  ready: Promise<void> = Promise.resolve()
  readonly #mappings: Mappings
  readonly #node: Mappable

  constructor (mappings: Mappings, node: Mappable) {
    this.#mappings = mappings
    this.#node = node
  }

  get gone (): boolean { return this.#gone }

  get mappedForWriting (): boolean { return this.#timer !== undefined && this.maps > 0 }

  /** Where the mapped bytes end; every offset while that is not yet known. */
  get end (): number { return this.#loaded && this.#growing === 0 ? this.#filled : Infinity }

  async ordered<T> (task: () => Promise<T>): Promise<T> {
    const result = this.#chain.then(task)
    this.#chain = result.catch(() => {})
    return await result
  }

  /** The first task of the chain. */
  load (file: Positioned, end: number): void {
    this.ready = this.ordered(async () => {
      try {
        await this.#fill(file, end)
      } catch (error) {
        await Promise.all(this.#giveBack())
        throw error
      }
    })
  }

  async #fill (file: Positioned, end: number): Promise<void> {
    this.#reader = hold(file)
    this.inode = Number((await file.stat()).ino)
    const size = await file.size()
    const asked = pagesOf(Math.max(size, end))
    let wanted = LEAST_PAGES
    while (wanted < asked) wanted *= 2
    const counted = Math.max(1, pagesOf(size))
    const room = this.#mappings.arena.reserve(wanted, asked, pagesOf(size), counted)
    this.address = room.address
    this.pages = room.pages
    this.#counted = counted
    this.#capped = room.capped
    await this.#read(file)
    this.label = openedPath(file)
    this.#loaded = true
  }

  /** Fills what the region's pages hold of the file past `#filled`, again while the family changes it meanwhile. */
  async #read (file: Positioned): Promise<void> {
    const from = this.#filled
    let told: number
    let to = from
    do {
      told = this.#told
      // What a try before left, which the file may hold no longer.
      if (to > from) this.#bytes(from, to - from).fill(0)
      const size = await file.size()
      to = Math.max(from, Math.min(size, this.pages * PAGE))
      this.#charge(pagesOf(to))
      for (let at = from; at < to;) {
        const data = await file.unstored(at, Math.min(to - at, MAX_READ))
        if (data.length === 0) break
        this.#bytes(at, data.length).set(data)
        at += data.length
      }
      this.#size = size
    } while (told !== this.#told)
    this.#saw(to)
    this.#seen.fill(0, from)
    this.#seen.set(this.#bytes(from, to - from), from)
    this.#filled = this.pages * PAGE
  }

  #charge (pages: number): void {
    if (pages <= this.#counted) return
    this.#mappings.arena.charge(pages - this.#counted)
    this.#counted = pages
  }

  /** As `#charge` for what is there already, up or down. */
  #holds (pages: number): void {
    this.#mappings.arena.grew(pages - this.#counted)
    this.#counted = pages
  }

  /** Takes a descriptor open for writing, which the region writes back through: `mprotect` may allow writing later. */
  writable (file: Positioned, timed: boolean): void {
    if (this.#writer === undefined && file.writable && !file.writeSealed) this.#writer = hold(file)
    if (!timed || this.#timer !== undefined) return
    this.#timer = setInterval(() => {
      if (this.#ticking) return
      this.#ticking = true
      this.sync().catch(failed).finally(() => { this.#ticking = false })
    }, this.#mappings.writeBackMs)
  }

  /**
   * Makes the region hold the file up to `end`: more pages where what follows is free (ENOMEM otherwise), filled in the
   * chain. Undefined where it does already.
   */
  cover (asked: number): Promise<void> | undefined {
    const end = this.#capped ? Math.min(asked, this.pages * PAGE) : asked
    if (this.#loaded && end <= this.#filled) return undefined
    this.#growing++
    return this.ordered(async () => {
      if (this.#gone || end <= this.#filled || this.#reader === undefined) return
      const more = pagesOf(end) - this.pages
      if (more > 0) {
        if (!this.#mappings.arena.extend(this.address, this.pages, more, 0)) throw fail(E.NOMEM)
        this.pages += more
      }
      await this.#read(this.#reader.file)
    }).finally(() => { this.#growing-- })
  }

  /** Keeps the region until `drop`, so that a mapping under way finds it. */
  claim (): () => void {
    this.#claims++
    return () => { this.#claims-- }
  }

  #bytes (offset: number, length: number): Uint8Array {
    return this.#mappings.arena.bytes(this.address + offset, length)
  }

  read (offset: number, max: number, size: number): Uint8Array | undefined {
    if (!this.#loaded || this.#gone) return undefined
    this.#size = size
    const end = Math.min(offset + max, size, this.#filled)
    if (offset >= this.#filled) return undefined
    return offset >= end ? new Uint8Array(0) : this.#bytes(offset, end - offset).slice()
  }

  #saw (length: number): void {
    if (length <= this.#seen.length) return
    const seen = new Uint8Array(Math.max(length, this.#seen.length * 2))
    seen.set(this.#seen)
    this.#seen = seen
  }

  wrote (offset: number, data: Uint8Array, before?: Uint8Array): void {
    if (!this.#loaded || this.#growing > 0) this.#told++
    if (!this.#loaded || this.#gone) return
    const end = Math.min(offset + data.length, this.#filled)
    this.#size = Math.max(this.#size, offset + data.length)
    if (end <= offset) return
    const [live, given] = [this.#bytes(offset, end - offset), data.subarray(0, end - offset)]
    // From a copy, which changed only some of them: what a program stored here since is not undone.
    if (before === undefined) live.set(given)
    else exchange(live, before.subarray(0, end - offset), given)
    this.#saw(end)
    this.#seen.set(given, offset)
    this.#holds(Math.max(this.#counted, pagesOf(end)))
  }

  resized (length: number): void {
    if (!this.#loaded || this.#growing > 0) this.#told++
    if (!this.#loaded || this.#gone) return
    this.#size = length
    const all = this.pages * PAGE
    if (length >= all) return
    const from = this.address - ARENA + length
    zero(this.#mappings.arena.memory.buffer, from, from + all - length)
    this.#holds(Math.min(this.#counted, Math.max(1, pagesOf(length))))
    this.#seen.fill(0, Math.min(length, this.#seen.length))
  }

  /** Writes the blocks that differ from what the file was last seen to hold. */
  async #flush (): Promise<void> {
    const writer = this.#writer
    if (writer === undefined || this.#gone) return
    // As Linux: what lies past the end of the file is never written to it.
    try {
      this.#size = await writer.file.size()
    } catch (error) {
      // The file was removed and its handle given back: there is nowhere left to write.
      if (error instanceof PathError && error.errno === E.STALE) return
      throw error
    }
    const size = Math.min(this.#size, this.#filled)
    this.#saw(size)
    await writeChanged(writer.file, size, () => this.#bytes(0, size), this.#seen)
  }

  async sync (): Promise<void> {
    await this.ordered(async () => { await this.#flush() })
  }

  /** A mapping went and others are left; the last one is `unused`'s. */
  unmapped (): Promise<void> | undefined {
    return this.maps === 0 ? undefined : this.sync().catch(failed)
  }

  /** The last mapping went: the region stays until its bytes are written, and for good if it was mapped again meanwhile. */
  async unused (): Promise<void> {
    await this.ordered(async () => {
      await this.#flush().catch(failed)
      // Not waited for: closing waits for the calls under way, and those may wait in this chain.
      if (this.maps === 0 && this.#claims === 0 && !this.#gone) for (const released of this.#giveBack()) this.#mappings.track(released)
    })
  }

  #giveBack (): Array<Promise<void>> {
    this.#gone = true
    if (this.#node.mapped === this) this.#node.mapped = undefined
    clearInterval(this.#timer)
    if (this.pages > 0) this.#mappings.arena.give(this.address, this.pages, this.#counted)
    const closing: Array<Promise<void>> = []
    for (const holder of [this.#writer, this.#reader]) {
      const released = holder?.release()
      if (released !== undefined) closing.push(released)
    }
    return closing
  }
}

function hold (file: Positioned): Holder {
  return { file, release: holdFile(file) }
}

function failed (error: unknown): void {
  console.error('orivon WASIX host: a mapped file was not written back', error)
}

/**
 * Answers `map` of the region of the file `node` stands for, which holds `file` and reaches `end`, filled once however
 * many ask at once. `map` is called with nothing in between, so the region cannot be given back before it has it.
 */
export async function fileRegion (mappings: Mappings, node: Mappable, file: Positioned, end: number, write: boolean, map: (region: Region) => number): Promise<number> {
  // Now, for what fills a region runs in its chain, which waits for no store and which a store waits for.
  await storesOf(node)
  let region = node.mapped as FileRegion | undefined
  if (region === undefined) {
    region = new FileRegion(mappings, node)
    node.copy?.giveUp()
    node.mapped = region
    region.load(file, end)
  }
  const drop = region.claim()
  try {
    await region.ready
    await region.cover(end)
  } catch (error) {
    drop()
    if (region.maps === 0 && !region.gone) mappings.track(region.unused())
    throw error
  }
  drop()
  region.writable(file, write)
  return map(region)
}
