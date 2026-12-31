// A regular file of the site, open: an orivon.fs handle (from the family's pool, handles.ts), read and written at explicit
// positions. It goes on working after the file is renamed or removed, as a descriptor does.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { FIRST_READ } from '../../../fs/named-fs.js'
import { ownBytes } from '../../../fs/own-bytes.js'
import { Fdflags, SYNC_FDFLAGS } from '../../../wasi/preview1/flags.js'
import { msToNs } from '../../../wasi/time.js'
import { IN } from '../events/masks.js'
import { recordedFields, type StatWithMode } from '../meta/record.js'
import { onItsDevice } from '../picked/place.js'
import type { Call } from '../types.js'
import { fail } from './errno.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'
import type { Freshness, Stamp } from './fresh.js'
import type { PooledHandle } from './handles.js'
import { othersWere } from './seen.js'
import { ask } from './host.js'
import { linkCount } from './links.js'
import { type LateWrites, SMALL } from './late-writes.js'
import { inOrder, toldResized, toldWritten } from './mapped.js'
import { followed, type Node, timesOf, type Nodes } from './nodes.js'
import { Positioned, Right } from './positioned.js'
import type { ThreadCopy } from './thread-copies.js'
import { appendingAlone, appendsWhereTold } from './system.js'

export function fileStatOf (node: Node | undefined, ino: bigint, stat: FileStat, nlink = 1n, recorded: Partial<FullFilestat> = {}): FullFilestat {
  const times = timesOf(node, stat)
  const socket = node?.socket === true
  return { dev: FILES_DEVICE, ino, filetype: socket ? Filetypes.SOCKET : Filetypes.REGULAR_FILE, nlink, size: socket ? 0n : BigInt(stat.size), ...times, ...((stat as StatWithMode).uid === 0 ? { uid: 0 } : {}), ...recorded }
}

/**
 * How much a read that goes on from the last one asks for, so that a program reading a line at a time does not cross to the
 * store for each. A read answering less than this was at the end of the file. Where what was read ahead grew old unread
 * (two files read in turn), only what is wanted is asked for, until a read is left in peace again.
 */
export const READ_AHEAD = 1 << 16
/** Two small writes further apart than this are not one stream: the second goes to the store as it is. */
const SMALL_APART_MS = 50

export { FIRST_READ }

/** The first bytes of a file, asked for as it was opened; undefined where they could not be read, which the read itself then says. */
export interface First {
  readonly data: Promise<Uint8Array | undefined>
  readonly stamp: Stamp
}

interface Ahead {
  readonly start: number
  readonly data: Uint8Array
  /** True where `data` ends at the end of the file. */
  readonly ended: boolean
  readonly stamp: Stamp
}

/** Whether what is in a file from `offset` on, up to its end with `ended`, is not what was read of it before. */
function differs (before: Ahead, offset: number, data: Uint8Array, ended: boolean): boolean {
  const [end, last] = [offset + data.length, before.start + before.data.length]
  if ((before.ended && end > last) || (ended && last > end)) return true
  for (let at = Math.max(offset, before.start); at < Math.min(end, last); at++) if (data[at - offset] !== before.data[at - before.start]) return true
  return false
}

/** The handle a file is read through: the pool's (handles.ts), which can also be made to write only at the end. */
export type OpenHandle = Pick<FileHandle, 'read' | 'write' | 'stat' | 'truncate' | 'sync' | 'close'> & Partial<Pick<PooledHandle, 'writeAs' | 'givenBack'>>

/** A stat as it was answered, for as long as its stamp holds. */
export interface Seen {
  readonly stat: FileStat
  readonly stamp: Stamp
}

export class RegularFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  override readonly node: Node
  readonly #handle: OpenHandle
  readonly #fresh: Freshness
  #ahead: Ahead | undefined
  /** Where the last read ended: a read from there goes on. */
  #next = 0
  /** The last stat of the handle; what opening saw answers the `fstat` that follows it. */
  #seen: Seen | undefined
  /** The stamp of the last read of the store. */
  #last: Stamp | undefined

  /** The writes of the family that wait to go together (late-writes.ts). */
  readonly #late: LateWrites | undefined
  #first: First | undefined
  /** How many calls read it, for what is worth a copy its program's threads read (thread-copies.ts). */
  asked = 0
  /** When the last write came, where it was a small one: the next may wait for others. */
  #small = -Infinity

  /** `opened`: when the open began (`steadyNow`); what another writer did to the file's name since is not known. 0 where nobody said. */
  constructor (handle: OpenHandle, node: Node, flags: number, rightsBase: bigint, fresh: Freshness, seen?: Seen, late?: LateWrites, first?: First, readonly opened = 0) {
    super(flags, rightsBase)
    this.#handle = handle
    this.node = node
    this.#fresh = fresh
    this.#seen = seen
    this.#late = late
    this.#first = first
  }

  /** Another open file on the same handle, which closes with the last of them. */
  again (flags: number, rightsBase: bigint): RegularFile {
    const handle = this.#handle as OpenHandle & Partial<Pick<PooledHandle, 'share'>>
    handle.share?.()
    return new RegularFile(handle, this.node, flags, rightsBase, this.#fresh, undefined, this.#late, undefined, this.opened)
  }

  /** Whether what threads read by themselves would be what the kernel answers: nobody asked for the store's own copy or maps the file, and no database's lock is asked of each read. */
  override get mayBeCopied (): boolean { return this.readable && this.#copyIsGood }

  override get placeAlone (): boolean { return (this.rights.base & Right.FD_SEEK) !== 0n }

  get #copyIsGood (): boolean {
    const { node } = this
    return (this.flags & SYNC_FDFLAGS) === 0 && this.#handle.givenBack !== true && node.mapped === undefined && node.copies === undefined && node.lockedBy === undefined && node.copy?.isOf(this) !== false
  }

  /** The copy of the file where it stands for the store. */
  get #copy (): ThreadCopy | undefined {
    const { copy } = this.node
    return copy?.doubted === false && this.#copyIsGood ? copy : undefined
  }

  /** Before a change through this open file: a copy that is not known to be of it is held to it, or given up. */
  async #meetsCopy (): Promise<void> {
    const { copy } = this.node
    if (copy?.isOf(this) === false && !await copy.takesIn(this).catch(() => false)) copy.giveUp()
  }

  #followed (): void {
    followed(this.node)
    this.#fresh.changed(this.opened)
  }

  /** Once what was written and waits is in the store, or was refused. */
  async stored (): Promise<void> { if (this.#late?.pending === true) await this.#late.flush() }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    const data = await this.#fetched(offset, max)
    // What came after the lock was another's may be half of what that one wrote.
    if (this.node.lockedBy?.fresh === false) await this.node.lockedBy.holds()
    return data
  }

  async #fetched (offset: number, max: number): Promise<Uint8Array> {
    const copy = this.#copy
    if (copy !== undefined) return copy.read(offset, max)
    if (this.#late?.pending === true) await this.#late.flush()
    const held = this.#heldFrom(offset, max)
    if (held !== undefined) {
      this.#next = offset + held.length
      return held
    }
    const first = this.#first
    this.#first = undefined
    // Given back, the handle may meet another file at the path.
    if (first !== undefined && offset === 0 && this.#handle.givenBack !== true) {
      const data = await first.data
      if (data !== undefined && (data.length >= max || data.length < FIRST_READ) && first.stamp.changes === this.node.changes && this.#fresh.holdsFirst(first.stamp)) {
        this.#ahead = { start: 0, data, ended: data.length < FIRST_READ, stamp: this.#last = this.#fresh.stamp(this.node.changes) }
        this.#next = Math.min(max, data.length)
        return data.subarray(0, max)
      }
    }
    const undisturbed = this.#last === undefined || this.#fresh.unbroken(this.#last, this.node.changes, this.opened)
    // A read that starts inside what was just read goes on too, as a program that skips from line to line does.
    const near = this.#ahead !== undefined && offset >= this.#ahead.start && offset <= this.#ahead.start + this.#ahead.data.length
    const length = (offset === this.#next || near) && undisturbed && max < READ_AHEAD ? READ_AHEAD : max
    const left = this.#fresh.stamp(this.node.changes)
    const data = await ask(async () => await this.#handle.read({ position: offset, length }))
    // Bytes that nobody here wrote may be how a program is told of what else was made.
    const before = this.#ahead
    if (before !== undefined && before.stamp.changes === this.node.changes && differs(before, offset, data, data.length < length)) othersWere()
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
    if (ahead === undefined || (this.flags & SYNC_FDFLAGS) !== 0 || !this.#fresh.holds(ahead.stamp, this.node.changes, this.opened)) return undefined
    const skip = offset - ahead.start
    const left = ahead.data.length - skip
    if (skip < 0 || left < 0 || (left < max && !ahead.ended)) return undefined
    return ahead.data.subarray(skip, skip + max)
  }

  /** Whether a write may be answered now and go to the store with those after it: one of several small ones, on a file nothing else is particular about. */
  #waits (offset: number, data: Uint8Array): boolean {
    const now = performance.now()
    const again = now - this.#small < SMALL_APART_MS
    this.#small = data.length <= SMALL ? now : -Infinity
    const { node, flags } = this
    if (this.#late === undefined || data.length > SMALL || (flags & (SYNC_FDFLAGS | Fdflags.DSYNC)) !== 0) return false
    if (node.mapped !== undefined || node.copies !== undefined || node.writes.held !== undefined || node.refused !== undefined || (node.putting ?? 0) > 0) return false
    return (again || this.#late.continues(this, offset)) && offset + data.length <= Number.MAX_SAFE_INTEGER
  }

  /** The error of a write that was answered before it failed. Those answered after it are dropped first: none of them is to be found without it. */
  async #refusal (): Promise<void> {
    if (this.node.refused === undefined) return
    await this.#late?.flush()
    const { refused } = this.node
    // Told by another call meanwhile.
    if (refused === undefined) return
    delete this.node.refused
    throw refused
  }

  #later (late: LateWrites, offset: number, data: Uint8Array): boolean {
    const { node } = this
    if (!late.take(this, offset, data, async (at, joined) => {
      try {
        // Without the one before it, this one would be a later moment's.
        if (node.refused !== undefined) return
        const cut: { error?: unknown } = {}
        const written = await this.#sendAll(at, joined, false, cut) ?? 0
        if (written < joined.length) { if (cut.error !== undefined) throw cut.error; fail('EIO') }
      } catch (error) {
        node.refused = error
        node.copy?.giveUp()
        console.error('orivon WASIX host: bytes a program wrote to a file could not be stored', error)
      } finally {
        this.#followed()
        node.writes.end()
      }
    }, () => { node.writes.begin() })) return false
    this.#followed()
    node.copy?.wrote(offset, data)
    return true
  }

  protected async store (offset: number, data: Uint8Array, append: boolean): Promise<{ written: number, end: number }> {
    if (this.node.refused !== undefined) await this.#refusal()
    if (this.node.lockedBy?.fresh === false) await this.node.lockedBy.holds()
    if (this.node.copy !== undefined) await this.#meetsCopy()
    if (!append && this.#waits(offset, data) && this.#later(this.#late as LateWrites, offset, data)) return { written: data.length, end: offset + data.length }
    if (this.#late?.pending === true) await this.#late.flush()
    const { node } = this
    node.putting = (node.putting ?? 0) + 1
    try {
      // The copy is given the writes in the order the store has them.
      if (!append && node.copy === undefined) return await this.#put(offset, data)
      const result = node.turn.then(async () => append ? await this.#append(data) : await this.#put(offset, data))
      node.turn = result.catch(() => {})
      return await result
    } finally {
      node.putting--
    }
  }

  /** Through a handle of the store's own append mode, so that no other writer's bytes are written over. */
  async #append (data: Uint8Array): Promise<{ written: number, end: number }> {
    const appended = appendsWhereTold()
      ? await appendingAlone(this.node.key ?? '', async () => await this.#put((await this.current()).size, data, true))
      : await this.#put(0, data, true)
    // A file whose name is gone has no other writer to meet: its end is asked for.
    if (appended === undefined) return await this.#put((await this.current()).size, data)
    const end = (await this.current()).size
    this.node.copy?.appended(end, data.subarray(0, appended.written))
    return { written: appended.written, end }
  }

  async #put (offset: number, data: Uint8Array): Promise<{ written: number, end: number }>
  /** At the end of the file, through a handle that appends. Undefined, with nothing written, where there is none to be had. */
  async #put (offset: number, data: Uint8Array, append: true): Promise<{ written: number, end: number } | undefined>
  async #put (offset: number, data: Uint8Array, append = false): Promise<{ written: number, end: number } | undefined> {
    if (offset + data.length > Number.MAX_SAFE_INTEGER) fail('EFBIG')
    const { writes } = this.node
    while (writes.held !== undefined) await writes.held
    writes.begin()
    let written: number | undefined
    try {
      written = await this.#send(offset, data, append)
    } catch (error) {
      // How much of it the store has is not known.
      this.node.copy?.giveUp()
      throw error
    } finally {
      writes.end()
    }
    if (written === undefined) return undefined
    if (written === 0) fail('EIO')
    if (!append) this.node.copy?.wrote(offset, data.subarray(0, written))
    if ((this.flags & (SYNC_FDFLAGS | Fdflags.DSYNC)) !== 0) await this.sync()
    return { written, end: offset + written }
  }

  async #send (offset: number, data: Uint8Array): Promise<number>
  async #send (offset: number, data: Uint8Array, append: boolean): Promise<number | undefined>
  async #send (offset: number, data: Uint8Array, append = false): Promise<number | undefined> {
    this.#followed()
    const written = await this.#sendAll(offset, data, append)
    // Again, for a read that was on its way while this wrote.
    this.#followed()
    return written
  }

  async #sendAll (offset: number, data: Uint8Array): Promise<number>
  async #sendAll (offset: number, data: Uint8Array, append: boolean, cut?: { error?: unknown }): Promise<number | undefined>
  /** `cut` is told why a write stopped part way: the count answered then is what is in the file, as Linux answers it. */
  async #sendAll (offset: number, data: Uint8Array, append = false, cut?: { error?: unknown }): Promise<number | undefined> {
    const handle = this.#handle
    if (append && handle.writeAs === undefined) return undefined
    let written = 0
    while (written < data.length) {
      const piece = { position: offset + written, data: ownBytes(data.subarray(written)) }
      let wrote: number | undefined
      try {
        wrote = await ask(async () => (handle.writeAs === undefined ? await handle.write(piece) : await handle.writeAs(append, piece)))
      } catch (error) {
        if (written === 0) throw error
        if (cut !== undefined) cut.error = error
        break
      }
      // Its name went between two pieces: the rest goes where the first ended up, by the caller's next call.
      if (wrote === undefined) return written === 0 ? undefined : written
      if (wrote <= 0) break
      written += wrote
    }
    return written
  }

  /**
   * Makes the file at least `end` long by writing its last byte where the store says it is shorter, never by setting its
   * length, which would cut what another wrote past `end`. No write of this family is lost under that byte: it is written
   * only where none came or was under way since the size was asked.
   */
  async grow (end: number): Promise<void> {
    await this.inTurn(async () => { await this.#grow(end) })
  }

  async #grow (end: number): Promise<void> {
    const { node } = this
    if (node.copy !== undefined) await this.#meetsCopy()
    let free: (() => void) | undefined
    try {
      for (;;) {
        await node.writes.drained()
        const before = node.changes
        if ((await this.current()).size >= end) return
        if (node.changes === before && !node.writes.busy) break
        // Somebody wrote meanwhile: the next look is made with new writes held off.
        free ??= await node.writes.hold()
      }
      free ??= await node.writes.hold()
      const last = new Uint8Array(1)
      if (await this.#send(end - 1, last) === 0) fail('EIO')
      if ((this.flags & (SYNC_FDFLAGS | Fdflags.DSYNC)) !== 0) await this.sync()
      node.copy?.wrote(end - 1, last)
      toldWritten(node, end - 1, last)
      this.onUse?.(IN.MODIFY)
    } finally {
      free?.()
    }
  }

  async #hostStat (): Promise<FileStat> {
    const known = this.#copy?.statNow()
    if (known !== undefined) return known
    if (this.#late?.pending === true) await this.#late.flush()
    const seen = this.#seen
    const { changes } = this.node
    if (seen !== undefined && this.#fresh.holds(seen.stamp, changes, this.opened)) return seen.stat
    const left = this.#fresh.stamp(this.node.changes)
    const stat = await this.current()
    this.#seen = { stat, stamp: this.#fresh.arrived(left) }
    // What the copy cannot be, another wrote.
    const copy = this.#copy
    if (copy !== undefined && this.node.changes === changes && !this.node.writes.busy && !copy.told(stat, changes)) copy.giveUp()
    return stat
  }

  async size (): Promise<number> {
    return this.#copy?.size ?? (await this.#hostStat()).size
  }

  async stat (_call?: Call): Promise<FullFilestat> {
    const stat = await this.#hostStat()
    const { key, kept } = this.node
    // Once the name is gone the node holds what the store kept.
    const recorded = key === undefined ? (kept?.mode === undefined ? {} : { mode: kept.mode }) : await recordedFields(key, stat)
    return onItsDevice(key, fileStatOf(this.node, this.node.ino, stat, key === undefined || this.node.unnamed === true ? 0n : BigInt(linkCount(key)), recorded))
  }

  async setSize (length: number): Promise<void> {
    if (this.#late?.pending === true) await this.#late.flush()
    await this.#refusal()
    if (this.node.lockedBy?.fresh === false) await this.node.lockedBy.holds()
    if (this.node.copy !== undefined) await this.#meetsCopy()
    await this.calling(inOrder(this.node, async () => {
      const { node } = this
      this.#followed()
      try {
        await ask(async () => { await this.#handle.truncate(length) })
      } catch (error) {
        node.copy?.giveUp()
        throw error
      }
      this.#followed()
      node.copy?.resized(length)
      toldResized(this.node, length)
    }))
    this.onUse?.(IN.MODIFY)
  }

  async sync (): Promise<void> {
    if (this.#late?.pending === true) await this.#late.flush()
    await this.calling(ask(async () => { await this.#handle.sync() }))
    await this.#refusal()
  }

  release (): void | Promise<void> { return this.#released() }

  async #released (): Promise<void> {
    this.leaveShared()
    if (this.#late?.pending === true) await this.#late.flush()
    await this.#handle.close()
    await this.#refusal()
  }

  /** The host's own stat, as the file is now. */
  async current (): Promise<FileStat> {
    return await ask(async () => await this.#handle.stat())
  }

  /** The first `length` bytes as the store has them now, whatever was read of them before. */
  async fromStore (length: number): Promise<Uint8Array> {
    if (this.#late?.pending === true) await this.#late.flush()
    return await this.calling(ask(async () => await this.#handle.read({ position: 0, length })))
  }
}

/** A file the site ships in its folder, only read: its bytes are at hand and never change, so what most programs ask of one is answered in the same turn. */
export class ShippedFile extends RegularFile {
  readonly #bytes: Uint8Array
  readonly #letGo: () => void

  constructor (bytes: Uint8Array, stat: StatWithMode, node: Node, nodes: Nodes, flags: number, rightsBase: bigint, fresh: Freshness, late: LateWrites) {
    const refuse = async (): Promise<never> => fail('EBADF')
    super({ read: async ({ position, length }) => bytes.slice(position, position + length), stat: async () => stat, close: async () => {}, sync: async () => {}, write: refuse, truncate: refuse },
      node, flags, rightsBase, fresh, { stat, stamp: fresh.stamp(node.changes) }, late)
    this.#bytes = bytes
    nodes.hold(node)
    this.#letGo = () => { nodes.letGo(node) }
  }

  override readNow (max: number): Uint8Array | undefined { return this.readFrom(this.#bytes, max) }

  override release (): void {
    this.leaveShared()
    this.#letGo()
  }
}

/** Bytes that are not known yet: a read waits for them. Its size is 0, as a pipe's is, so that a program reads it to its end. */
export class LateFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly #bytes: Promise<Uint8Array>
  readonly #ino: bigint
  /** Resolves once a read has met the end. */
  readonly readOut: Promise<void>
  #met: () => void = () => {}

  constructor (bytes: Promise<Uint8Array>, ino: bigint, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#bytes = bytes
    this.#ino = ino
    this.readOut = new Promise((resolve) => { this.#met = resolve })
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    const bytes = await this.#bytes
    if (offset >= bytes.length) this.#met()
    return bytes.slice(offset, offset + max)
  }

  protected async store (): Promise<never> { fail('EBADF') }
  async size (): Promise<number> { return 0 }
  async setSize (): Promise<never> { fail('EINVAL') }
  async sync (): Promise<void> {}
  release (): void {}

  async stat (): Promise<FullFilestat> {
    return { dev: FILES_DEVICE, ino: this.#ino, filetype: this.filetype, size: 0n, mtimNs: msToNs(0) }
  }
}

/** Bytes that are only read: the running program's own module behind `/proc/self/exe`. */
export class BytesFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly #bytes: Uint8Array
  readonly #ino: bigint

  /** `about` is what `stat` of its path says, where it has one. */
  constructor (bytes: Uint8Array, ino: bigint, flags: number, rightsBase: bigint, readonly about?: () => Promise<FullFilestat>) {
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

  async stat (_call?: Call): Promise<FullFilestat> {
    if (this.about !== undefined) return await this.about()
    const zero = msToNs(0)
    return { dev: FILES_DEVICE, ino: this.#ino, filetype: this.filetype, size: BigInt(this.#bytes.length), mtimNs: zero }
  }
}
