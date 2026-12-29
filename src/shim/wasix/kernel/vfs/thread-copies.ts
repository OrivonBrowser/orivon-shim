// Copies of files the program made itself, kept in memory its threads share so that they read them without a call to the
// kernel (../../shared-reads.ts). A program that keeps a font, an index or a library it unpacked open reads it a few bytes at a
// time, and each such read would cross to the kernel, the page and the store: the kernel alone can answer it from memory
// only until something from outside reaches the program (fresh.ts), which in one that uses the network is all the time.
//
// Only a file this family made is copied, once it was read a few times through a descriptor that cannot write. The copy is
// given up at once when the family writes, resizes or maps the file, or another realm says it changed it (fs/notices.ts).
// So is every copy as the program takes its turn with other writers, by a lock or by a name that one alone gets to make: what
// they wrote before is what it reads next, whatever has been heard of it.
// What the site itself says to the program (a message on stdin, a page's socket, another program's) may come before the notice of what it
// wrote: the next read of each copy then looks at the file first.
// A writer that tells nobody (the page through orivon.fs itself, a person's file manager) is noticed by looking at the
// file while the copy is in use, so its change is seen within LOOK_MS.

import { subscribeToOthersBytes } from '../../../fs/notices.js'
import { onTold } from '../../../fs/outside.js'
import type { FileStat } from '../../../../contracts/handles.js'
import { COPY, type SharedPart, type SharedReads } from '../../shared-reads.js'
import type { FileEvents } from '../events/file-events.js'
import type { DescriptorTable } from '../types.js'
import type { RegularFile } from './file.js'
import type { Freshness } from './fresh.js'
import type { Node, Nodes } from './nodes.js'
import { MAX_READ, type Positioned } from './positioned.js'
import { LIFE_MS } from './seen.js'

/** Reads the kernel has to answer before a file is worth a copy. */
const READS_FIRST = 3
/** Reads more that it answers of a file that was too new, or changed as it was copied: most are being written, and stay so. */
export const READS_LATER = 20
/** A file that was written this often while it had a copy is read as any other. */
const MOST_GIVEN_UP = 2
const LOOK_MS = LIFE_MS
/** How old a file's date has to be: one written again within the tick of the clock that files are dated by keeps its date, and nothing would show it. */
export const SETTLED_MS = 40
/** After this many copies given up at a turn, the reads that a new one takes do not double any more. */
const MOST_DOUBLED = 8

export interface ThreadCopy {
  readonly reads: SharedReads
  /** Where its bytes lie in the memory of the copies. */
  readonly part: SharedPart
  /** Whether the file has to be looked at before it is read from the copy again. */
  doubted: boolean
  /** The open files that are read from it. */
  readonly users: Set<Positioned>
  /** Gives the copy up: who reads the file from now on asks the kernel. */
  readonly giveUp: () => void
  /** The same because the family changes the file. */
  readonly changed: () => void
}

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
    try { growing.grow(start + wanted) } catch { return undefined }
    if (start < end) this.#free.pop()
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

export class ThreadCopies {
  readonly #rooms = new WeakMap<SharedReads, Room>()
  readonly #all = new Map<ThreadCopy, { readonly node: Node, readonly file: RegularFile, readonly stat: FileStat }>()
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

  constructor (readonly nodes: Nodes, readonly events: FileEvents, fresh: Freshness) {
    fresh.onTurn = () => { this.#turn() }
    this.#stopBeingTold = onTold(() => { this.#doubt() })
    events.onReadsWatched = () => { for (const copy of [...this.#all.keys()]) copy.giveUp() }
  }

  /** A program took its turn: no copy is good any more. A file read little between two turns is worth fewer copies each time. */
  #turn (): void {
    this.#turns++
    for (const [copy, { node }] of [...this.#all]) {
      this.#ended.set(node, Math.min(MOST_DOUBLED, (this.#ended.get(node) ?? 0) + 1))
      for (const user of copy.users) (user as RegularFile).asked = 0
      copy.giveUp()
    }
  }

  #doubt (): void {
    this.#doubts++
    for (const copy of this.#all.keys()) {
      if (copy.doubted) continue
      copy.doubted = true
      for (const user of copy.users) user.askKernel()
    }
  }

  /** Has the threads read a doubted copy again, where the file is as it was. */
  async #believe (fds: DescriptorTable, node: Node, copy: ThreadCopy): Promise<void> {
    const held = this.#all.get(copy)
    if (held === undefined) return
    const doubts = this.#doubts
    const now = await held.file.current().catch(() => undefined)
    if (node.copy !== copy) return
    if (now === undefined || unlike(held.stat, now)) { this.#others(node); return }
    if (doubts !== this.#doubts) return
    copy.doubted = false
    fds.shareAll(node)
  }

  /** `file` was read by a call: makes its copy where it is worth one, and has the program's threads read it there. */
  async read (fds: DescriptorTable, file: RegularFile): Promise<void> {
    const { reads } = fds
    const { node } = file
    if (node.copy?.doubted === true && node.copy.reads === reads) { await this.#believe(fds, node, node.copy); return }
    if (reads?.copies === undefined || this.full || node.copy !== undefined || this.events.readsWatched || !file.mayBeCopied || ++file.asked < READS_FIRST << (this.#ended.get(node) ?? 0)) return
    if (node.key === undefined || !this.nodes.isOurs(node.key) || (this.#givenUp.get(node) ?? 0) >= MOST_GIVEN_UP || this.#begun.has(node)) return
    this.#begun.add(node)
    try {
      const copy = await this.#make(reads, node, file)
      if (copy !== undefined) fds.shareAll(node)
    } catch {
      // The read itself was answered; the next asks the kernel as before.
      file.asked = Number.NEGATIVE_INFINITY
    } finally {
      this.#begun.delete(node)
    }
  }

  async #make (reads: SharedReads, node: Node, file: RegularFile): Promise<ThreadCopy | undefined> {
    this.#hear()
    const { changes } = node
    const [turns, doubts] = [this.#turns, this.#doubts]
    const stat = await file.current()
    // Asked again after some reads more, each of which would else cost this look; a file that is too large, never by this descriptor.
    file.asked = stat.size > MAX_READ ? Number.NEGATIVE_INFINITY : -READS_LATER
    if (stat.size === 0 || stat.size > MAX_READ || Date.now() - stat.mtimeMs < SETTLED_MS) return undefined
    const data = await file.fromStore(stat.size)
    const after = await file.current()
    // Written meanwhile, by this family or another.
    if (node.changes !== changes || turns !== this.#turns || doubts !== this.#doubts || node.writes.busy || this.events.readsWatched || !file.mayBeCopied || data.length !== stat.size || unlike(stat, after)) return undefined
    let room = this.#rooms.get(reads)
    if (room === undefined) this.#rooms.set(reads, room = new Room(reads.copies as SharedArrayBuffer))
    const start = room.take(data.length)
    if (start === undefined) { file.asked = Number.NEGATIVE_INFINITY; return undefined }
    new Uint8Array(reads.copies as SharedArrayBuffer, start, data.length).set(data)
    const taken = room
    const copy: ThreadCopy = {
      reads,
      part: { file: COPY, from: start, size: data.length },
      doubted: false,
      users: new Set(),
      giveUp: () => {
        if (!this.#all.delete(copy)) return
        node.copy = undefined
        for (const user of [...copy.users]) user.leaveShared()
        taken.give(start, data.length)
        if (this.#all.size === 0) this.#rest()
      },
      changed: () => {
        this.#givenUp.set(node, (this.#givenUp.get(node) ?? 0) + 1)
        copy.giveUp()
      }
    }
    file.asked = READS_FIRST
    node.copy = copy
    this.#all.set(copy, { node, file, stat })
    this.#timer ??= setInterval(() => { this.#look() }, LOOK_MS)
    ;(this.#timer as { unref?: () => void }).unref?.()
    return copy
  }

  /** The file was opened again, and is `now`: what somebody else changed is read by who opens it. */
  opened (node: Node, now: FileStat): void {
    const held = node.copy === undefined ? undefined : this.#all.get(node.copy)
    if (held !== undefined && unlike(held.stat, now)) this.#others(node)
  }

  /** Somebody else writes the file: it is read as any other from now on. */
  #others (node: Node): void {
    if (node.key !== undefined) this.nodes.notOurs(node.key)
    node.copy?.giveUp()
  }

  /** Looks at the files whose copies were read since the last look. */
  #look (): void {
    for (const [copy, { node, file, stat }] of this.#all) {
      if (![...copy.users].some((user) => user.readByThreads())) continue
      const other = (): void => { if (node.copy === copy) this.#others(node) }
      file.current().then((now) => { if (unlike(stat, now)) other() }, other)
    }
  }

  /** Another realm says which files it changes: those are not this family's alone any more. */
  #hear (): void {
    this.#stopHearing ??= subscribeToOthersBytes((path, _kind, others) => {
      for (const key of [path, ...others ?? []]) {
        this.nodes.notOurs(key)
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

const unlike = (a: FileStat, b: FileStat): boolean => a.size !== b.size || a.mtimeMs !== b.mtimeMs
