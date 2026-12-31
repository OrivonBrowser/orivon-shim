// An open file that has bytes at positions: what `lseek`, `pread` and `ftruncate` mean something on. Every copy of a
// descriptor, in this process or a child, shares the one position, and reads and writes on it are done in turn.

import { fileRoom } from '../jobs/limits.js'
import { Fdflags } from '../../../wasi/preview1/flags.js'
import { IN } from '../events/masks.js'
import type { Call, OpenFile, Readiness } from '../types.js'
import { fail } from './errno.js'
import type { FullFilestat } from './filestat.js'
import { PLACE_ONLY, positionOf, type SharedPart, type SharedReads } from '../../shared-reads.js'
import { afterStores, storesOf, toldWritten, type Mappable, type Mapped, type StoredCopies } from './mapped.js'

export const Right = { FD_READ: 2n, FD_SEEK: 4n, FD_TELL: 32n, FD_WRITE: 64n } as const

/** The most one fetch takes: a program's buffer may be larger than what one orivon.fs answer should carry. A larger read is
 * made of several, for Linux answers a read of a file whole. */
export const MAX_READ = 1 << 23

/** How long a file that is being closed waits for the calls under way on it: past a store that asks a caller to wait, not for one that never answers. */
const LAST_CALLS_MS = 5000

const ALWAYS_READY: Readiness = { readable: true, writable: true, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }

/** The largest position a place in the shared block holds. */
const MOST_SHARED = 0xffffffff
const NO_BYTES: SharedPart = { file: PLACE_ONLY, from: 0, size: 0 }

export abstract class Positioned implements OpenFile {
  abstract readonly kind: OpenFile['kind']
  abstract readonly filetype: number
  flags: number
  readonly rights: { readonly base: bigint, readonly inheriting: bigint }
  #position = 0
  /** Where the position is kept for a file the program's threads read by themselves (shared-reads.ts). */
  #shared: { readonly reads: SharedReads, readonly slot: number } | undefined
  /** What a mapping of the file hangs on, for a file that can be mapped shared. */
  declare readonly node?: Mappable
  /** Where it lies among the site's files in shared memory. */
  sharedFile?: SharedPart | undefined
  /** Told what is read and written (inotify), once the file system has seen the file opened. */
  onUse?: ((mask: number) => void) | undefined
  #turn: Promise<unknown> = Promise.resolve()
  /** How many calls on this file are not done, those that wait their turn included. */
  #underWay = 0
  readonly #settling = new Set<() => void>()

  constructor (flags: number, rightsBase: bigint) {
    this.flags = flags
    this.rights = { base: rightsBase, inheriting: 0n }
  }

  protected get position (): number { return this.#shared === undefined ? this.#position : positionOf(this.#shared.reads.now(this.#shared.slot)) }
  protected set position (at: number) {
    // A place there is one word.
    if (at > MOST_SHARED) this.askKernel()
    if (this.#shared === undefined) this.#position = at
    else {
      const { reads, slot } = this.#shared
      while (!reads.move(slot, reads.now(slot), at)) { /* A thread read meanwhile. */ }
    }
  }

  /** Moves from `from` on by `by`; false where a thread has moved the file since it was at `from`. */
  #advance (from: number, by: number): boolean {
    if (this.#shared !== undefined && from + by > MOST_SHARED) {
      this.askKernel()
      if (this.#position !== from) return false
    }
    if (this.#shared === undefined) { this.#position = from + by; return true }
    const { reads, slot } = this.#shared
    const now = reads.now(slot)
    return positionOf(now) === from && reads.move(slot, now, from + by)
  }

  /** The place of this open file in `reads`, where the program's threads may read it by themselves; undefined for any other. */
  sharedIn (reads: SharedReads): number | undefined {
    const copy = this.sharedFile === undefined && this.mayBeCopied && this.node?.copy?.reads === reads && !this.node.copy.doubted ? this.node.copy : undefined
    if (this.#shared !== undefined) {
      if (this.#shared.reads !== reads) return undefined
      if (copy === undefined || reads.fileOf(this.#shared.slot) !== PLACE_ONLY) return this.#shared.slot
      this.askKernel()
    }
    if (this.#position > MOST_SHARED) return undefined
    const file = (this.readable && !this.writable ? this.sharedFile : undefined) ?? copy?.part ?? (this.placeAlone ? NO_BYTES : undefined)
    const slot = file === undefined ? undefined : reads.open(file)
    if (slot === undefined) return undefined
    reads.move(slot, reads.now(slot), this.#position)
    this.#shared = { reads, slot }
    copy?.users.add(this)
    return slot
  }

  /** Whether the threads of another program than that of `reads` have its place, as where a child inherited it: it has one place alone. */
  placedElsewhere (reads: SharedReads): boolean { return this.#shared !== undefined && this.#shared.reads !== reads }

  /** Whether threads may read it from a copy (thread-copies.ts). */
  get mayBeCopied (): boolean { return false }

  /** Whether threads may move where it is read next though they do not have its bytes. */
  get placeAlone (): boolean { return false }

  /** The copy its threads read is so long now. */
  sharedSize (size: number): void { if (this.#shared !== undefined) this.#shared.reads.resize(this.#shared.slot, size) }

  /** Whether a thread read it from its copy since this was last asked. */
  readByThreads (): boolean { return this.#shared !== undefined && this.#shared.reads.wasRead(this.#shared.slot) }

  /** The threads ask the kernel for its next read; its copy, where it has one, stays. */
  askKernel (): void {
    if (this.#shared === undefined) return
    const { reads, slot } = this.#shared
    this.#shared = undefined
    reads.forget(slot)
    this.#position = reads.close(slot)
  }

  /** The threads read it by themselves no more: the file is released, or its copy is given up. */
  leaveShared (): void {
    this.askKernel()
    const copy = this.node?.copy
    if (copy?.users.delete(this) === true && copy.users.size === 0) copy.giveUp()
  }

  get readable (): boolean { return (this.rights.base & Right.FD_READ) !== 0n }
  get writable (): boolean { return (this.rights.base & Right.FD_WRITE) !== 0n }

  readiness (): Readiness { return ALWAYS_READY }
  onChange (): () => void { return () => {} }

  /** Runs `task` after the reads, writes and seeks already asked of this open file. */
  protected async inTurn<T> (task: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(task, task)
    this.#turn = result.catch(() => {})
    return await this.calling(result)
  }

  /** Counts a call under way until `call` is done. */
  protected async calling<T> (call: Promise<T>): Promise<T> {
    this.#underWay++
    try {
      return await call
    } finally {
      if (--this.#underWay === 0) for (const settled of [...this.#settling]) settled()
    }
  }

  settled (): Promise<void> | undefined {
    if (this.#underWay === 0) return undefined
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.#settling.delete(done)
        resolve()
      }
      const timer = setTimeout(done, LAST_CALLS_MS)
      this.#settling.add(done)
    })
  }

  protected abstract fetch (offset: number, max: number): Promise<Uint8Array>
  /** Writes at `offset`, or at the end when `append`, and answers the offset just after what was written. */
  protected abstract store (offset: number, data: Uint8Array, append: boolean): Promise<{ readonly written: number, readonly end: number }>
  abstract size (): Promise<number>
  abstract setSize (length: number): Promise<void>
  abstract sync (): Promise<void>
  abstract stat (call?: Call): Promise<FullFilestat>
  abstract release (): void | Promise<void>

  async read (_call: Call | undefined, max: number): Promise<Uint8Array> {
    return await this.inTurn(async () => {
      for (;;) {
        const from = this.position
        const data = await this.readAt(from, max)
        if (this.#advance(from, data.length)) return data
      }
    })
  }

  /** `read` in this turn, of a file whose bytes are at hand; undefined where one before it is not done or a mapping may hold others. */
  readNow (_max: number): Uint8Array | undefined { return undefined }

  protected readFrom (bytes: Uint8Array, max: number): Uint8Array | undefined {
    if (this.#underWay > 0 || !this.readable || this.node?.mapped !== undefined || this.node?.copies !== undefined) return undefined
    for (;;) {
      const from = this.position
      const data = bytes.subarray(from, from + Math.min(max, MAX_READ))
      if (!this.#advance(from, data.length)) continue
      if (data.length > 0) this.onUse?.(IN.ACCESS)
      return data
    }
  }

  /** The bytes between the position and the end of the file: `FIONREAD`. */
  async unread (): Promise<number> {
    return await this.inTurn(async () => Math.max(0, await this.size() - this.position))
  }

  async readAt (offset: number, max: number): Promise<Uint8Array> {
    if (!this.readable) fail('EBADF')
    if (max === 0) return new Uint8Array()
    if (this.node?.copies !== undefined) await storesOf(this.node, offset, offset + max)
    const data = await this.#wholeAt(offset, max)
    if (data.length > 0) this.onUse?.(IN.ACCESS)
    return data
  }

  /** The bytes there without what a program stored in a copy of its own and the file has not got yet. */
  async unstored (offset: number, max: number): Promise<Uint8Array> { return await this.#wholeAt(offset, max) }

  /** Writes what a program stored in `from`, a copy of its own, over what was there `before`: at `offset` even on an appending file, and out of turn, since a read in turn may wait for it. */
  async put (offset: number, data: Uint8Array, before: Uint8Array, from: StoredCopies): Promise<void> { await this.#placed(offset, data, false, { before, from }) }

  async #wholeAt (offset: number, max: number): Promise<Uint8Array> {
    const first = await this.#bytesAt(offset, Math.min(max, MAX_READ))
    if (max <= MAX_READ || first.length < MAX_READ) return first
    const pieces = [first]
    let length = first.length
    while (length < max) {
      const wanted = Math.min(max - length, MAX_READ)
      const piece = await this.#bytesAt(offset + length, wanted)
      pieces.push(piece)
      length += piece.length
      if (piece.length < wanted) break
    }
    const whole = new Uint8Array(length)
    let at = 0
    for (const piece of pieces) {
      whole.set(piece, at)
      at += piece.length
    }
    return whole
  }

  async #bytesAt (offset: number, most: number): Promise<Uint8Array> {
    if (this.#mapped !== undefined) {
      const size = await this.size()
      // Asked for again: the last mapping may have gone meanwhile, its bytes in the file and its pages given back.
      const held = this.#mapped?.read(offset, most, size)
      if (held !== undefined) return held
    }
    return await this.calling(this.fetch(offset, most))
  }

  get #mapped (): Mapped | undefined { return this.node?.mapped }

  async #stored (offset: number, data: Uint8Array, append: boolean): Promise<{ readonly written: number, readonly end: number }> {
    // What is appended lies where no copy has bytes.
    return await afterStores(this.node, offset, append ? offset : offset + data.length, async () => await this.#placed(offset, data, append))
  }

  /** Stores, and tells a mapping of the file what is there now. */
  async #placed (offset: number, data: Uint8Array, append: boolean, stored?: { readonly before: Uint8Array, readonly from: StoredCopies }): Promise<{ readonly written: number, readonly end: number }> {
    const mapped = this.#mapped
    const told = <T extends { readonly written: number, readonly end: number }>(done: T): T => {
      toldWritten(this.node, done.end - done.written, data.subarray(0, done.written), stored?.before, stored?.from)
      return done
    }
    if (mapped === undefined || (!append && offset >= mapped.end)) return told(await this.calling(this.store(offset, data, append)))
    return await this.calling(mapped.ordered(async () => told(await this.store(offset, data, append))))
  }

  /** `fsync`: what is stored in mappings of the file goes with it, as on Linux. */
  async syncStored (): Promise<void> {
    if (this.node?.copies !== undefined) await storesOf(this.node)
    await this.sync()
  }

  /** Writes what a mapping of the file holds back to it, over what was there `before`. */
  async writeBack (offset: number, data: Uint8Array, before: Uint8Array): Promise<void> {
    await this.calling(this.storeBack(offset, data))
    for (const copy of this.node?.copies ?? []) copy.wrote?.(offset, data, before)
  }

  protected async storeBack (offset: number, data: Uint8Array): Promise<unknown> {
    return await this.store(offset, data, false)
  }

  /** Sealed against writes, so no mapping made from now on writes to it. */
  get writeSealed (): boolean { return false }

  async write (call: Call | undefined, data: Uint8Array): Promise<number> {
    return await this.inTurn(async () => {
      if (!this.writable) fail('EBADF')
      if (data.length === 0) return 0
      const append = (this.flags & Fdflags.APPEND) !== 0
      const room = call === undefined ? data.length : fileRoom(call, append ? await this.size() : this.position, data.length)
      if (append) {
        const { written, end } = await this.#stored(this.position, data.subarray(0, room), true)
        this.position = end
        if (written > 0) this.onUse?.(IN.MODIFY)
        return written
      }
      // Moved first: a thread that reads there meanwhile by itself goes on behind these bytes, as after the write.
      let from: number
      do from = this.position; while (!this.#advance(from, room))
      let written = 0
      try {
        written = (await this.#stored(from, data.subarray(0, room), false)).written
      } finally {
        if (written < room && this.position === from + room) this.position = from + written
      }
      if (written > 0) this.onUse?.(IN.MODIFY)
      return written
    })
  }

  /** `pwrite`: the position stays. As Linux, an appending file appends whatever the offset. */
  async writeAt (offset: number, data: Uint8Array): Promise<number> {
    if (!this.writable) fail('EBADF')
    if (data.length === 0) return 0
    const { written } = await this.#stored(offset, data, (this.flags & Fdflags.APPEND) !== 0)
    if (written > 0) this.onUse?.(IN.MODIFY)
    return written
  }

  /** Writes at `offset` even on an appending file, whose position stays: what punching a hole does. */
  async overwrite (offset: number, data: Uint8Array): Promise<{ readonly written: number }> {
    return await this.inTurn(async () => {
      const stored = await this.#stored(offset, data, false)
      this.onUse?.(IN.MODIFY)
      return stored
    })
  }

  tell (): number { return this.position }

  /** `whence` as preview1 numbers it: set, current, end. */
  async seek (offset: bigint, whence: number): Promise<number> {
    return await this.inTurn(async () => {
      if (whence < 0 || whence > 2) fail('EINVAL')
      for (;;) {
        const from = whence === 0 ? 0 : whence === 1 ? this.position : await this.size()
        const next = BigInt(from) + offset
        if (next < 0n || next > BigInt(Number.MAX_SAFE_INTEGER)) fail('EINVAL')
        if (whence !== 1) this.position = Number(next)
        // Another thread may read there meanwhile: one that only asks for the place must not take it back.
        else if (!this.#advance(from, Number(offset))) continue
        return Number(next)
      }
    })
  }
}
