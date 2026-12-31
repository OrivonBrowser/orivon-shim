// What the file system remembers of a file that orivon.fs does not say: an inode number that stays with the file when it
// is renamed, the times a program set, and whether an open file's name is gone. A record is kept while the file is open,
// has times set or has a number that is not its name's; any other path answers a number derived from its name, so the
// numbers of files that stay are the same from one run to the next. A name that was removed or renamed away counts it,
// and what is made there next has another number, as on Linux. A file with several names has one record, under the hidden
// file its bytes are in.

import type { FileStat } from '../../../../contracts/handles.js'
import { onBytesMoved } from '../../../fs/links.js'
import { steadyNow } from '../../../fs/notices.js'
import { inodeFor } from '../../../wasi/fds.js'
import type { FileRecord } from '../../../fs/link-store.js'
import { pickOf, isPickedPath } from '../../../worker/picked-client.js'
import { PICKED_KEY } from '../../../worker/picked-protocol.js'
import { msToNs } from '../../../wasi/time.js'
import { LIMITS, MAX_RETIRED_NAMES } from '../limits.js'
import type { Mappable } from './mapped.js'
import { Writes } from './writes.js'

export interface Times {
  readonly atimNs: bigint
  readonly mtimNs: bigint
  readonly ctimNs: bigint
}

export interface LockedBy {
  /** Throws once the lock was taken from the family; made only where `fresh` says it may have been. */
  readonly holds: () => Promise<void>
  readonly fresh: boolean
  /** After when a write under the lock must not be carried out. */
  readonly deadline: number | undefined
}

export interface Node extends Mappable {
  readonly ino: bigint
  /** Undefined once the file has no name: it is read and written until its last descriptor closes. */
  key: string | undefined
  /** The last name it had, once it has none. */
  was?: string
  /** What the store kept of it, held here once the file has no name. */
  kept?: FileRecord
  /** Times a program set on a file with no name, which hold while the store reports the file as it was then. */
  set: (Times & { readonly size: number, readonly hostMtimeMs: number }) | undefined
  /** Rises with every change made through the kernel (`changed`), so a stat taken before is known to be old. */
  changes: number
  /** Appends to one file are done in turn, whichever open file they come through. */
  turn: Promise<unknown>
  readonly writes: Writes
  /** When the family last changed it. */
  wroteAt?: number
  /** Writes under way that go to the store by themselves, each in its turn where the file has a copy. */
  putting?: number
  /** A write answered before the store took it, which then refused it: the next call that can say so does. */
  refused?: unknown
  /** Made with no name (anonymous.ts): it counts no link. */
  unnamed?: boolean
  /** The database whose lock towards other realms stands for this file (../database/): asked before a write, and after a read, whether it is still held. */
  lockedBy?: LockedBy
  /** The open files of this record. */
  opens: number
  /** A Unix socket was bound here: `stat` calls it a socket and `open` refuses it. */
  socket?: boolean
}

/** The same of a change that the copy threads read is told of (thread-copies.ts). */
export function followed (node: Node): void {
  node.changes++
  node.wroteAt = Date.now()
}

/** The file changes, or is about to: what was read of it before is old. */
export function changed (node: Node): void {
  followed(node)
  node.copy?.changed()
}

export function timesOf (node: Node | undefined, stat: FileStat): Times {
  const set = node?.set
  if (set !== undefined) {
    if (set.size === stat.size && set.hostMtimeMs === stat.mtimeMs) return { atimNs: set.atimNs, mtimNs: set.mtimNs, ctimNs: set.ctimNs }
    node!.set = undefined
  }
  const host = msToNs(stat.mtimeMs)
  return { atimNs: host, mtimNs: host, ctimNs: host }
}

/** Dates set on a file whose disk holds none: they hold while the file is as it was, for this family alone. */
export function holdTimes (node: Node, stat: FileStat, atimNs: bigint | undefined, mtimNs: bigint | undefined): void {
  const current = timesOf(node, stat)
  node.set = { atimNs: atimNs ?? current.atimNs, mtimNs: mtimNs ?? current.mtimNs, ctimNs: msToNs(Date.now()), size: stat.size, hostMtimeMs: stat.mtimeMs }
}

/**
 * The name a file's number comes from. A pick's id is new each time the folder is picked, and a number that changed with it
 * would have git read every file again, so it is left out; the device tells two picks apart.
 */
const numberedAs = (key: string): string => isPickedPath(key) ? `${PICKED_KEY}${key.slice(PICKED_KEY.length + 1 + (pickOf(key) as string).length)}` : key

function under (key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

export class Nodes {
  readonly #byKey = new Map<string, Node>()
  readonly #held = new Set<bigint>()
  /** How often each name lost its file in this run: the oldest are forgotten past the bound. */
  readonly #gone = new Map<string, number>()
  /** The files this family made, by where they are now, while no other writer of theirs is known. */
  readonly #ours = new Set<string>()
  /** When another writer last had its turn (`steadyNow`): a file opened before may have another name since, and a second record under it. */
  turned = 0
  /** How many records lie inside each folder, so that only the removal of one that has some looks through them. */
  readonly #within = new Map<string, number>()
  /** Where a new record begins to count changes: at no less than any that was forgotten, so that what was read under one never passes for what is there under the next. */
  #counted = 0

  /** `fileAt` answers the path a name's bytes are under, which is the name itself but for a hard link's. */
  constructor (readonly fileAt: (key: string) => string = (key) => key) {
    onBytesMoved((from, to) => {
      if (this.#byKey.has(to)) this.drop(from)
      else if (this.#byKey.has(from)) this.move(from, to)
    })
  }

  inoOf (key: string): bigint {
    const file = this.fileAt(key)
    const node = this.#byKey.get(file)
    if (node !== undefined) return node.ino
    // A number that is not the path's own is recorded, so that it stays when the file that holds the path's is gone.
    const number = this.#numberOf(file)
    return this.#held.has(number) ? this.#recordOf(file).ino : number
  }

  find (key: string): Node | undefined {
    return this.#byKey.get(this.fileAt(key))
  }

  /** The changes of the file at `key`, as a record made for it now would count them. */
  changesOf (key: string): number {
    return this.find(key)?.changes ?? this.#counted
  }

  /** The record of the file at `key`, made if it has none. */
  of (key: string): Node {
    return this.#recordOf(this.fileAt(key))
  }

  #recordOf (key: string): Node {
    let node = this.#byKey.get(key)
    if (node === undefined) {
      node = { ino: this.#freshIno(key), key, set: undefined, changes: this.#counted, turn: Promise.resolve(), writes: new Writes(), opens: 0 }
      this.#add(key, node)
      this.#held.add(node.ino)
    }
    return node
  }

  hold (node: Node): void {
    node.opens++
  }

  /** An open file let go of its record, which is forgotten if nothing about it differs from a new one. */
  letGo (node: Node): void {
    node.opens--
    const { key } = node
    // The last open file of a removed name gives its number back.
    if (node.opens === 0 && key === undefined) this.#held.delete(node.ino)
    if (node.opens > 0 || key === undefined || node.set !== undefined || node.ino !== this.#numberOf(key)) return
    if (this.#byKey.get(key) !== node) return
    this.#delete(key)
    this.#held.delete(node.ino)
  }

  /** The number of what is at this name now. */
  #numberOf (key: string): bigint {
    const gone = this.#gone.get(key)
    return inodeFor(gone === undefined ? numberedAs(key) : `${numberedAs(key)}\0/${gone}`)
  }

  /** The file at `key` is no longer there: the next one made is another. */
  #retire (key: string): void {
    const times = (this.#gone.get(key) ?? 0) + 1
    this.#gone.delete(key)
    this.#gone.set(key, times)
    if (this.#gone.size > MAX_RETIRED_NAMES) this.#gone.delete(this.#gone.keys().next().value as string)
  }

  /** A number derived from the path, moved on while another file holds it: one renamed away, or removed and still open. */
  #freshIno (key: string): bigint {
    let ino = this.#numberOf(key)
    for (let salt = 1; this.#held.has(ino); salt++) ino = inodeFor(`${numberedAs(key)}\0${salt}`)
    return ino
  }

  #add (key: string, node: Node): void {
    this.#byKey.set(key, node)
    this.#count(key, 1)
  }

  #delete (key: string): void {
    this.#counted = Math.max(this.#counted, this.#byKey.get(key)?.changes ?? 0)
    if (this.#byKey.delete(key)) this.#count(key, -1)
  }

  #count (key: string, by: number): void {
    for (let end = key.lastIndexOf('/'); end > 0; end = key.lastIndexOf('/', end - 1)) {
      const folder = key.slice(0, end)
      const count = (this.#within.get(folder) ?? 0) + by
      if (count === 0) this.#within.delete(folder)
      else this.#within.set(folder, count)
    }
  }

  /** The records at `key` and inside it. */
  #at (key: string): Array<[string, Node]> {
    if (this.#within.has(key)) return [...this.#byKey].filter(([name]) => under(name, key))
    const node = this.#byKey.get(key)
    return node === undefined ? [] : [[key, node]]
  }

  /** The family made a file at `key`. */
  made (key: string): void {
    if (this.#ours.size >= LIMITS.seenPaths) this.#ours.delete(this.#ours.values().next().value as string)
    this.#ours.add(key)
  }

  isOurs (key: string): boolean { return this.#ours.has(key) }
  /** Another writer had its turn: any of them may have another name by now, or a second one. */
  noneOurs (): void { this.#ours.clear(); this.turned = steadyNow() }
  notOurs (key: string): void { this.#ours.delete(key) }

  /** The name is gone; an open file keeps its record, and its number with it. */
  drop (key: string): void {
    this.#ours.delete(key)
    this.#retire(key)
    for (const [name, node] of this.#at(key)) {
      node.was = name
      node.key = undefined
      this.#delete(name)
      if (node.opens === 0) this.#held.delete(node.ino)
    }
  }

  /** `from` and everything in it is now `to`; what was at `to` is gone. */
  move (from: string, to: string): void {
    if (from === to) return
    this.#recordOf(from)
    this.drop(to)
    for (const name of this.#ours.has(from) ? [from] : [...this.#ours].filter((each) => under(each, from))) {
      this.#ours.delete(name)
      this.#ours.add(`${to}${name.slice(from.length)}`)
    }
    for (const [name, node] of this.#at(from)) {
      this.#delete(name)
      this.#retire(name)
      node.key = `${to}${name.slice(from.length)}`
      this.#add(node.key, node)
    }
  }
}
