// Copies of files the program made itself, kept in memory its threads share so that they read them without a call to the
// kernel (../../shared-reads.ts). A program that keeps a font, an index or a library it unpacked open reads it a few bytes at a
// time, and each such read would cross to the kernel, the page and the store: the kernel alone can answer it from memory
// only until something from outside reaches the program (fresh.ts), which in one that uses the network is all the time.
//
// A file this family made is copied, or one that nobody has written for a while, once it was read a few times. What the family writes
// or cuts goes into the copy as well (file.ts), which is then compared with the store byte by byte at the next look. It is given up at once
// when the family maps the file, or another realm says it changed it (fs/notices.ts).
// So is every copy as the program takes its turn with other writers, by a lock or by a name that one alone gets to make: what
// they wrote before is what it reads next, whatever has been heard of it.
// What the site itself says to the program (a message on stdin, a page's socket, another program's) may come before the notice of what it
// wrote: the next read of each copy then looks at the file first.
// A writer that tells nobody (the page through orivon.fs itself, a person's file manager) is noticed by looking at the
// file while the copy is in use, so its change is seen within LOOK_MS; a copy that was not read since the last look is looked at
// before it is read again. So is one of a file that is not the family's own when something arrives from the network.

import { othersExist, subscribeToOthersBytes } from '../../../fs/notices.js'
import { onArrival, onTold } from '../../../fs/outside.js'
import type { FileStat } from '../../../../contracts/handles.js'
import { COPY, type SharedPart, type SharedReads } from '../../shared-reads.js'
import type { FileEvents } from '../events/file-events.js'
import type { DescriptorTable } from '../types.js'
import type { RegularFile } from './file.js'
import type { Freshness } from './fresh.js'
import type { Node, Nodes } from './nodes.js'
import { MAX_READ, type Positioned } from './positioned.js'
import { LIFE_MS } from './seen.js'
import { LIMITS } from '../limits.js'

/** Reads the kernel has to answer before a file is worth a copy. */
const READS_FIRST = 3
/** Reads more that it answers of a file that was too new, or changed as it was copied: most are being written, and stay so. */
export const READS_LATER = 20
/** A file that was written this often while it had a copy is read as any other. */
const MOST_GIVEN_UP = 2
const LOOK_MS = LIFE_MS
/** The largest file that is copied for being asked what it is. */
const MOST_FOR_STAT = 1 << 20
/** How old a file's date has to be: one written again within the tick of the clock that files are dated by keeps its date, and nothing would show it. */
export const SETTLED_MS = 40
/** How far apart the clock of this computer and the date a write leaves may be. */
const SAME_MS = 40
/** A file nobody has written for so long is read as the family's own though it did not make it, where no other writer is known in the site. */
export const LEFT_ALONE_MS = 10_000
/** After this many copies given up at a turn, the reads that a new one takes do not double any more. */
const MOST_DOUBLED = 8

/** The most the memory of the copies grows by beyond what is asked. */
const MOST_AHEAD = 32 << 20

/** A file's stat, and at which count of the family's changes it was answered. */
interface Known { readonly stat: FileStat, readonly changes: number }

/** The memory of one program's copies, given out first fit. */
class Room {
  /** What is free: where it begins and ends, in order. */
  #free: Array<[number, number]> = []
  constructor (readonly memory: SharedArrayBuffer) {}

  take (length: number): number | undefined {
    const wanted = Math.max(8, Math.ceil(length / 8) * 8)
    for (const range of this.#free) {
      if (range[1] - range[0] < wanted) continue
      const start = range[0]
      range[0] += wanted
      if (range[0] === range[1]) this.#free.splice(this.#free.indexOf(range), 1)
      return start
    }
    const growing = this.memory as SharedArrayBuffer & { readonly maxByteLength: number, grow: (length: number) => void }
    const end = growing.byteLength
    const last = this.#free.at(-1)
    const start = last !== undefined && last[1] === end ? last[0] : end
    if (start + wanted > growing.maxByteLength) return undefined
    // Ahead of what is asked, as a program's memory is (../../memory-size.ts). A program that reads one small file takes no more than that.
    const ahead = Math.min(growing.maxByteLength, end + Math.min(MOST_AHEAD, end >> 4 << 3))
    try { growing.grow(Math.max(start + wanted, ahead)) } catch {
      try { growing.grow(start + wanted) } catch { return undefined }
    }
    if (start < end) this.#free.pop()
    if (start + wanted < growing.byteLength) this.#free.push([start + wanted, growing.byteLength])
    return start
  }

  give (start: number, length: number): void {
    const end = start + Math.max(8, Math.ceil(length / 8) * 8)
    const joined: Array<[number, number]> = []
    for (const range of [...this.#free, [start, end] as [number, number]].sort((a, b) => a[0] - b[0])) {
      const before = joined.at(-1)
      if (before !== undefined && before[1] === range[0]) before[1] = range[1]
      else joined.push([range[0], range[1]])
    }
    this.#free = joined
  }
}

/** The copy of one file: what its threads read by themselves, and what the kernel answers from for every program of the family. */
export class ThreadCopy {
  /** Whether the file has to be looked at before it is read from the copy again. */
  doubted = false
  /** The open files that are read from it. */
  readonly users = new Set<Positioned>()
  /**
   * The open files it is known to be the bytes of. A record is of a name, and where another program puts a new file at that name, an open file of
   * the old one and one of the new have one record: each is held to what the store says of its own before it is answered from here.
   */
  readonly #of = new WeakSet<Positioned>()
  /** What the store last said of the file, good while the family has not changed it since. */
  known: Known
  /** Whether the bytes are known to be the store's as of `known`: not where the family wrote since they were compared, nor where a second change would not show in the date. */
  compared: boolean
  /** The kernel answered from it since it was last looked at. */
  #used = false
  #start: number
  #capacity: number
  #size: number
  #over = false

  constructor (readonly fds: DescriptorTable, readonly reads: SharedReads, readonly room: Room, readonly node: Node, at: { readonly start: number, readonly size: number }, known: Known, compared: boolean, first: Positioned, readonly ends: (copy: ThreadCopy) => void, readonly byFamily: () => void) {
    this.#start = at.start
    this.#capacity = this.#size = at.size
    this.known = known
    this.compared = compared
    this.#of.add(first)
  }

  isOf (file: Positioned): boolean { return this.#of.has(file) }
  /** `stat` is what the store says of `file` now, or as it was opened; false where the copy is of another file. */
  meets (file: Positioned, stat: FileStat): boolean {
    if (unlike(this.known.stat, stat)) return false
    this.#of.add(file)
    return true
  }

  /** Whether the copy is of `file` too, asked of the store once. False also where the family writes meanwhile. */
  async takesIn (file: RegularFile): Promise<boolean> {
    if (this.isOf(file)) return true
    const reader = this.users.values().next().value as RegularFile | undefined
    await file.stored()
    const { changes } = this.node
    const still = (): boolean => this.node.changes === changes && !this.node.writes.busy && !this.#over
    const known = this.statNow() ?? await reader?.current().catch(() => undefined)
    const now = await file.current()
    if (known === undefined || !still() || !this.told(known, changes)) return false
    return this.meets(file, now)
  }

  /** Where its bytes lie in the memory of the copies. */
  get part (): SharedPart { return { file: COPY, from: this.#start, size: this.#size } }
  get size (): number { this.#used = true; return this.#size }

  #bytes (from: number, length: number): Uint8Array { return new Uint8Array(this.room.memory, this.#start + from, length) }

  read (offset: number, max: number): Uint8Array {
    this.#used = true
    const from = Math.min(offset, this.#size)
    return this.#bytes(from, Math.min(max, this.#size - from)).slice()
  }

  /** What the store says of the file, where that was asked since the family last changed it. */
  statNow (): FileStat | undefined {
    if (this.known.changes !== this.node.changes || this.node.writes.busy) return undefined
    this.#used = true
    return this.known.stat
  }

  /** The store answered, with nothing of the family's under way: a size that is not the copy's is another writer's. */
  told (stat: FileStat, changes: number): boolean {
    if (stat.size !== this.#size || (this.known.changes === changes && unlike(this.known.stat, stat))) return false
    if (this.known.changes !== changes) this.compared = false
    this.known = { stat, changes }
    return true
  }

  /** The family wrote `data` there, and the store has it or will before anybody could tell. */
  wrote (offset: number, data: Uint8Array): void {
    const end = offset + data.length
    if (!this.#fits(end)) return
    if (offset > this.#size) this.#bytes(this.#size, offset - this.#size).fill(0)
    this.#bytes(offset, data.length).set(data)
    if (end > this.#size) this.#sized(end)
  }

  /** The family appended `data`, which ends there. */
  appended (end: number, data: Uint8Array): void {
    if (end - data.length === this.#size) this.wrote(this.#size, data)
    else this.giveUp()
  }

  resized (length: number): void {
    if (!this.#fits(length)) return
    if (length > this.#size) this.#bytes(this.#size, length - this.#size).fill(0)
    this.#sized(length)
  }

  #sized (size: number): void {
    this.#size = size
    for (const user of this.users) user.sharedSize(size)
  }

  /** Makes room for a file of `size` bytes, elsewhere where it has to; gives the copy up where there is none. */
  #fits (size: number): boolean {
    if (this.#over) return false
    if (size <= this.#capacity) return true
    const capacity = Math.min(MAX_READ, size * 2 + 4096)
    const start = size > MAX_READ || this.fds.reads !== this.reads ? undefined : this.room.take(capacity)
    if (start === undefined) { this.giveUp(); return false }
    new Uint8Array(this.room.memory, start, this.#size).set(this.#bytes(0, this.#size))
    const [old, length] = [this.#start, this.#capacity]
    ;[this.#start, this.#capacity] = [start, capacity]
    for (const user of [...this.users]) user.askKernel()
    this.fds.shareAll(this.node)
    this.room.give(old, length)
    return true
  }

  holds (data: Uint8Array): boolean {
    const own = this.#bytes(0, this.#size)
    if (own.length !== data.length) return false
    for (let at = 0; at < own.length; at++) if (own[at] !== data[at]) return false
    return true
  }

  /** Whether it was read since this was last asked. */
  wasUsed (): boolean {
    const used = this.#used
    this.#used = false
    return [...this.users].map((user) => user.readByThreads()).includes(true) || used
  }

  /** Has no thread read it until it was looked at. */
  doubt (): void {
    if (this.doubted) return
    this.doubted = true
    this.#letGo()
  }

  #letGo (): void {
    for (const user of [...this.users]) user.askKernel()
    if (this.fds.reads === this.reads) this.fds.shareAll(this.node)
  }

  /** Gives the copy up: who reads the file from now on asks the store. */
  giveUp (): void {
    if (this.#over) return
    this.#over = true
    this.node.copy = undefined
    this.#letGo()
    this.users.clear()
    this.room.give(this.#start, this.#capacity)
    this.ends(this)
  }

  /** The same because the family changes the file in a way the copy does not follow. */
  changed (): void {
    this.byFamily()
    this.giveUp()
  }
}

export class ThreadCopies {
  readonly #rooms = new WeakMap<SharedReads, Room>()
  readonly #all = new Set<ThreadCopy>()
  /** The files somebody else was seen to write. */
  readonly #theirs = new Set<string>()
  readonly #begun = new WeakSet<Node>()
  readonly #givenUp = new WeakMap<Node, number>()
  /** How many copies of a file ended at a turn. */
  readonly #ended = new WeakMap<Node, number>()
  /** Rises with each turn: a copy begun before it may hold what was there before. */
  #turns = 0
  /** Rises with each time the copies are doubted. */
  #doubts = 0
  #timer: ReturnType<typeof setInterval> | undefined
  #stopHearing: (() => void) | undefined
  readonly #stopBeingTold: () => void

  /** The page has little room left for its programs (../holdings.ts): what is copied already stays, and no more is. */
  full = false

  constructor (readonly nodes: Nodes, readonly events: FileEvents, readonly fresh: Freshness) {
    fresh.onTurn = () => { this.#turn() }
    const stopTold = onTold(() => { this.#doubt() })
    const stopArrivals = onArrival(() => {
      for (const copy of this.#all) if (copy.node.key === undefined || !this.nodes.isOurs(copy.node.key)) copy.doubt()
    })
    this.#stopBeingTold = () => { stopTold(); stopArrivals() }
    events.onReadsWatched = () => { for (const copy of [...this.#all]) copy.giveUp() }
  }

  /** A program took its turn: no copy is good any more. A file read little between two turns is worth fewer copies each time. */
  #turn (): void {
    this.#turns++
    // A file that another gave a second name has two records here until this kernel hears of it, and what goes by one is not told of the other.
    if (othersExist()) { this.nodes.noneOurs(); this.fresh.turned = this.nodes.turned }
    for (const copy of [...this.#all]) {
      const { node } = copy
      this.#ended.set(node, Math.min(MOST_DOUBLED, (this.#ended.get(node) ?? 0) + 1))
      for (const user of copy.users) (user as RegularFile).asked = 0
      copy.giveUp()
    }
  }

  #doubt (): void {
    this.#doubts++
    if (othersExist()) { this.#turn(); return }
    for (const copy of this.#all) copy.doubt()
  }

  /** Has the threads read a doubted copy again, where the file is as it was. */
  async #believe (copy: ThreadCopy): Promise<void> {
    const doubts = this.#doubts
    const same = await this.#asItWas(copy)
    if (same === undefined || copy.node.copy !== copy) return
    if (!same) { this.#others(copy.node); return }
    if (doubts !== this.#doubts) return
    copy.doubted = false
    copy.fds.shareAll(copy.node)
  }

  /**
   * Whether the file holds what its copy does: by its date where the family left it alone since they were compared, else by its bytes. Undefined where the
   * family wrote meanwhile, which is no answer.
   */
  async #asItWas (copy: ThreadCopy): Promise<boolean | undefined> {
    const { node } = copy
    const file = copy.users.values().next().value as RegularFile | undefined
    if (file === undefined) return undefined
    try {
      await file.stored()
      const { changes } = node
      const still = (): boolean => node.changes === changes && !node.writes.busy && node.copy === copy
      if (!still()) return undefined
      const now = await file.current()
      if (!still()) return undefined
      if (!copy.told(now, changes)) return false
      if (copy.compared) return true
      const old = isOld(now)
      const data = await file.fromStore(now.size)
      const after = await file.current()
      if (!still()) return undefined
      if (unlike(now, after) || !copy.holds(data)) return false
      copy.compared = old
      return true
    } catch {
      return copy.users.has(file) ? false : undefined
    }
  }

  /** `file` was asked what it is: a program that asks often is answered from a copy too, which says when the file has changed. */
  async asked (fds: DescriptorTable, file: RegularFile, size: number): Promise<void> {
    if (size <= MOST_FOR_STAT) await this.read(fds, file)
  }

  /** `file` was read by a call: makes its copy where it is worth one, and has the program's threads read it there. */
  async read (fds: DescriptorTable, file: RegularFile): Promise<void> {
    const { reads } = fds
    const { node } = file
    if (node.copy?.doubted === true) { await this.#believe(node.copy); return }
    if (node.copy !== undefined && !node.copy.isOf(file)) {
      const { copy } = node
      if (file.asked === Number.NEGATIVE_INFINITY || copy.reads !== reads) return
      if (await copy.takesIn(file)) fds.shareAll(node)
      // It is another file, or was written meanwhile: not asked at every read.
      else file.asked = Number.NEGATIVE_INFINITY
      return
    }
    if (reads?.copies === undefined || this.full || node.copy !== undefined || this.events.readsWatched || !file.mayBeCopied || file.placedElsewhere(reads) || ++file.asked < READS_FIRST << (this.#ended.get(node) ?? 0)) return
    if (this.#theirs.has(node.key ?? '') || (this.#givenUp.get(node) ?? 0) >= MOST_GIVEN_UP || this.#begun.has(node)) return
    this.#begun.add(node)
    try {
      const copy = await this.#make(fds, reads, node, file)
      if (copy === undefined) return
      fds.shareAll(node)
      // Nobody can read it, as where its descriptor was closed meanwhile: made once more at each read, it would cost the whole file.
      if (copy.users.size === 0) { copy.giveUp(); file.asked = Number.NEGATIVE_INFINITY }
    } catch {
      // The read itself was answered; the next asks the kernel as before.
      file.asked = Number.NEGATIVE_INFINITY
    } finally {
      this.#begun.delete(node)
    }
  }

  async #make (fds: DescriptorTable, reads: SharedReads, node: Node, file: RegularFile): Promise<ThreadCopy | undefined> {
    this.#hear()
    await file.stored()
    const { changes } = node
    const [turns, doubts] = [this.#turns, this.#doubts]
    const stat = await file.current()
    // Asked again after some reads more, each of which would else cost this look; a file that is too large, never by this descriptor.
    file.asked = stat.size > MAX_READ ? Number.NEGATIVE_INFINITY : -READS_LATER
    if (stat.size === 0 || stat.size > MAX_READ) return undefined
    const age = Date.now() - stat.mtimeMs
    // One the family writes is new again and again, and is compared with the store while it is read.
    const old = isOld(stat)
    if (!old && (node.wroteAt === undefined || Math.abs(node.wroteAt - stat.mtimeMs) > SAME_MS)) return undefined
    // One that another writer moved is changed by its new name too, through a record that tells this one nothing.
    if ((!this.nodes.isOurs(node.key as string) || file.opened < this.nodes.turned) && (othersExist(file.opened) || (age < LEFT_ALONE_MS && node.key))) return undefined
    const data = await file.fromStore(stat.size)
    const after = await file.current()
    // Written meanwhile, by this family or another.
    if (node.changes !== changes || turns !== this.#turns || doubts !== this.#doubts || node.writes.busy || this.events.readsWatched || !file.mayBeCopied || data.length !== stat.size || unlike(stat, after)) return undefined
    let room = this.#rooms.get(reads)
    if (room === undefined) this.#rooms.set(reads, room = new Room(reads.copies as SharedArrayBuffer))
    const start = room.take(data.length)
    if (start === undefined) { file.asked = Number.NEGATIVE_INFINITY; return undefined }
    new Uint8Array(reads.copies as SharedArrayBuffer, start, data.length).set(data)
    const copy = new ThreadCopy(fds, reads, room, node, { start, size: data.length }, { stat, changes }, old, file, () => {
      this.#all.delete(copy)
      if (this.#all.size === 0) this.#rest()
    }, () => { this.#givenUp.set(node, (this.#givenUp.get(node) ?? 0) + 1) })
    file.asked = READS_FIRST
    node.copy = copy
    this.#all.add(copy)
    this.#timer ??= setInterval(() => { this.#look() }, LOOK_MS)
    ;(this.#timer as { unref?: () => void }).unref?.()
    return copy
  }

  /** The file was opened again, and is `now`: what somebody else changed is read by who opens it. */
  opened (file: RegularFile, now: FileStat): void {
    const { node } = file
    if (node.copy?.statNow() !== undefined && !node.copy.meets(file, now)) this.#others(node)
  }

  /** Somebody else writes the file: it is read as any other from now on. */
  #others (node: Node): void {
    if (node.key !== undefined) this.#isTheirs(node.key)
    node.copy?.giveUp()
  }

  #isTheirs (key: string): void {
    this.nodes.notOurs(key)
    if (this.#theirs.size >= LIMITS.seenPaths) this.#theirs.delete(this.#theirs.values().next().value as string)
    this.#theirs.add(key)
  }

  /** Looks at the files whose copies were read since the last look; the others are looked at when they are read next. */
  #look (): void {
    for (const copy of this.#all) {
      if (copy.doubted) continue
      if (!copy.wasUsed()) { copy.doubt(); continue }
      void this.#asItWas(copy).then((same) => { if (same === false && copy.node.copy === copy) this.#others(copy.node) })
    }
  }

  /** Another realm says which files it changes: those are not this family's alone any more. */
  #hear (): void {
    this.#stopHearing ??= subscribeToOthersBytes((path, _kind, others) => {
      for (const key of [path, ...others ?? []]) {
        this.#isTheirs(key)
        this.nodes.find(key)?.copy?.giveUp()
      }
    })
  }

  #rest (): void {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
  }

  /** The family is over. */
  release (): void {
    this.#rest()
    this.#stopBeingTold()
    this.#stopHearing?.()
    this.#stopHearing = undefined
  }
}

const isOld = (stat: FileStat): boolean => Date.now() - stat.mtimeMs >= SETTLED_MS
const unlike = (a: FileStat, b: FileStat): boolean => a.size !== b.size || a.mtimeMs !== b.mtimeMs
