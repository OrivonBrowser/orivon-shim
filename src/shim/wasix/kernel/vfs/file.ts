// A regular file of the site, open: an orivon.fs handle (from the family's pool, handles.ts), read and written at explicit
// positions. It goes on working after the file is renamed or removed, as a descriptor does.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { Fdflags, SYNC_FDFLAGS } from '../../../wasi/preview1/flags.js'
import { msToNs } from '../../../wasi/time.js'
import type { Call } from '../types.js'
import { fail } from './errno.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'
import type { Freshness, Stamp } from './fresh.js'
import type { PooledHandle } from './handles.js'
import { ask } from './host.js'
import { linkCount } from './links.js'
import { type Node, timesOf } from './nodes.js'
import { Positioned } from './positioned.js'
import { appendingAlone, appendsWhereTold } from './system.js'

export function fileStatOf (node: Node | undefined, ino: bigint, stat: FileStat, nlink = 1n): FullFilestat {
  const times = timesOf(node, stat)
  return { dev: FILES_DEVICE, ino, filetype: Filetypes.REGULAR_FILE, nlink, size: BigInt(stat.size), ...times, mtimNs: times.mtimNs }
}

/**
 * How much a read that goes on from the last one asks for, so that a program reading a line at a time does not cross to the
 * store for each. A read answering less than this was at the end of the file. Where what was read ahead grew old unread
 * (two files read in turn), only what is wanted is asked for, until a read is left in peace again.
 */
export const READ_AHEAD = 1 << 16

interface Ahead {
  readonly start: number
  readonly data: Uint8Array
  /** True where `data` ends at the end of the file. */
  readonly ended: boolean
  readonly stamp: Stamp
}

/** The handle a file is read through: the pool's (handles.ts), which can also be made to write only at the end. */
export type OpenHandle = Pick<FileHandle, 'read' | 'write' | 'stat' | 'truncate' | 'sync' | 'close'> & Partial<Pick<PooledHandle, 'appending'>>

/** A stat as it was answered, for as long as its stamp holds. */
export interface Seen {
  readonly stat: FileStat
  readonly stamp: Stamp
}

export class RegularFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly node: Node
  readonly #handle: OpenHandle
  readonly #fresh: Freshness
  #ahead: Ahead | undefined
  /** Where the last read ended: a read from there goes on. */
  #next = 0
  /** The last stat of the handle; what opening saw answers the `fstat` that follows it. */
  #seen: Seen | undefined
  /** The stamp of the last read of the store. */
  #last: Stamp | undefined

  constructor (handle: OpenHandle, node: Node, flags: number, rightsBase: bigint, fresh: Freshness, seen?: Seen) {
    super(flags, rightsBase)
    this.#handle = handle
    this.node = node
    this.#fresh = fresh
    this.#seen = seen
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    const held = this.#heldFrom(offset, max)
    if (held !== undefined) {
      this.#next = offset + held.length
      return held
    }
    const undisturbed = this.#last === undefined || this.#fresh.unbroken(this.#last, this.node.changes)
    const length = offset === this.#next && undisturbed && max < READ_AHEAD ? READ_AHEAD : max
    const left = this.#fresh.stamp(this.node.changes)
    const data = await ask(async () => await this.#handle.read({ position: offset, length }))
    const stamp = this.#fresh.arrived(left)
    this.#last = stamp
    this.#ahead = length > READ_AHEAD ? undefined : { start: offset, data, ended: data.length < length, stamp }
    const answer = data.subarray(0, max)
    this.#next = offset + answer.length
    return answer
  }

  /** The bytes of a read that what was read before still answers whole. */
  #heldFrom (offset: number, max: number): Uint8Array | undefined {
    const ahead = this.#ahead
    // A file opened to read through to the store's own copy is asked each time.
    if (ahead === undefined || (this.flags & SYNC_FDFLAGS) !== 0 || !this.#fresh.holds(ahead.stamp, this.node.changes)) return undefined
    const skip = offset - ahead.start
    const left = ahead.data.length - skip
    if (skip < 0 || left < 0 || (left < max && !ahead.ended)) return undefined
    return ahead.data.subarray(skip, skip + max)
  }

  protected async store (offset: number, data: Uint8Array, append: boolean): Promise<{ written: number, end: number }> {
    if (!append) {
      await this.#handle.appending?.(false)
      return await this.#put(offset, data)
    }
    const result = this.node.turn.then(async () => await this.#append(data))
    this.node.turn = result.catch(() => {})
    return await result
  }

  /** Through a handle of the store's own append mode, so that no other writer's bytes are written over. */
  async #append (data: Uint8Array): Promise<{ written: number, end: number }> {
    // A file whose name is gone has no other writer to meet: its end is asked for.
    if (!await ask(async () => await this.#handle.appending?.(true) ?? false)) return await this.#put((await this.current()).size, data)
    const { written } = appendsWhereTold()
      ? await appendingAlone(this.node.key ?? '', async () => await this.#put((await this.current()).size, data))
      : await this.#put(0, data)
    return { written, end: (await this.current()).size }
  }

  async #put (offset: number, data: Uint8Array): Promise<{ written: number, end: number }> {
    if (offset + data.length > Number.MAX_SAFE_INTEGER) fail('EFBIG')
    this.node.changes++
    let written = 0
    while (written < data.length) {
      const wrote = await ask(async () => await this.#handle.write({ position: offset + written, data: data.subarray(written) }))
      if (wrote <= 0) break
      written += wrote
    }
    // Again, for a read that was on its way while this wrote.
    this.node.changes++
    if (written === 0) fail('EIO')
    if ((this.flags & (SYNC_FDFLAGS | Fdflags.DSYNC)) !== 0) await this.sync()
    return { written, end: offset + written }
  }

  async #hostStat (): Promise<FileStat> {
    const seen = this.#seen
    if (seen !== undefined && this.#fresh.holds(seen.stamp, this.node.changes)) return seen.stat
    const left = this.#fresh.stamp(this.node.changes)
    const stat = await this.current()
    this.#seen = { stat, stamp: this.#fresh.arrived(left) }
    return stat
  }

  async size (): Promise<number> {
    return (await this.#hostStat()).size
  }

  async stat (_call?: Call): Promise<FullFilestat> {
    return fileStatOf(this.node, this.node.ino, await this.#hostStat(), this.node.key === undefined ? 0n : BigInt(linkCount(this.node.key)))
  }

  async setSize (length: number): Promise<void> {
    this.node.changes++
    await ask(async () => { await this.#handle.truncate(length) })
    this.node.changes++
  }

  async sync (): Promise<void> {
    await ask(async () => { await this.#handle.sync() })
  }

  async release (): Promise<void> {
    await this.#handle.close()
  }

  /** The host's own stat, as the file is now. */
  async current (): Promise<FileStat> {
    return await ask(async () => await this.#handle.stat())
  }
}

/** Bytes that are only read: the running program's own module behind `/proc/self/exe`. */
export class BytesFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly #bytes: Uint8Array
  readonly #ino: bigint

  constructor (bytes: Uint8Array, ino: bigint, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#bytes = bytes
    this.#ino = ino
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    return this.#bytes.slice(offset, offset + max)
  }

  protected async store (): Promise<never> {
    fail('EBADF')
  }

  async size (): Promise<number> { return this.#bytes.length }
  async setSize (): Promise<never> { fail('EINVAL') }
  async sync (): Promise<void> {}
  release (): void {}

  async stat (): Promise<FullFilestat> {
    const zero = msToNs(0)
    return { dev: FILES_DEVICE, ino: this.#ino, filetype: this.filetype, size: BigInt(this.#bytes.length), mtimNs: zero }
  }
}
