// What the file system remembers of a file that orivon.fs does not say: an inode number that stays with the file when it
// is renamed, the times a program set, and whether an open file's name is gone. A record is kept while the file is open,
// has times set or has a number that is not its path's; any other path answers a number derived from it, so the numbers
// are the same from one run to the next. A file with several names has one record, under the hidden file its bytes are in.

import type { FileStat } from '../../../../contracts/handles.js'
import { onBytesMoved } from '../../../fs/links.js'
import { inodeFor } from '../../../wasi/fds.js'
import { msToNs } from '../../../wasi/time.js'

export interface Times {
  readonly atimNs: bigint
  readonly mtimNs: bigint
  readonly ctimNs: bigint
}

export interface Node {
  readonly ino: bigint
  /** Undefined once the file has no name: it is read and written until its last descriptor closes. */
  key: string | undefined
  /** Times a program set, which hold while the store reports the file as it was then. */
  set: (Times & { readonly size: number, readonly hostMtimeMs: number }) | undefined
  /** Rises with every change made through the kernel, so a stat taken before is known to be old. */
  changes: number
  /** Appends to one file are done in turn, whichever open file they come through. */
  turn: Promise<unknown>
  /** The open files of this record. */
  opens: number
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

function under (key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

export class Nodes {
  readonly #byKey = new Map<string, Node>()
  readonly #held = new Set<bigint>()
  /** How many records lie inside each folder, so that only the removal of one that has some looks through them. */
  readonly #within = new Map<string, number>()

  /** `fileAt` answers the path a name's bytes are under, which is the name itself but for a hard link's. */
  constructor (readonly fileAt: (key: string) => string = (key) => key) {
    onBytesMoved((from, to) => {
      if (this.#byKey.has(to)) this.drop(from)
      else if (this.#byKey.has(from)) this.move(from, to)
    })
  }

  inoOf (key: string): bigint {
    const file = this.fileAt(key)
    return this.#byKey.get(file)?.ino ?? this.#freshIno(file)
  }

  find (key: string): Node | undefined {
    return this.#byKey.get(this.fileAt(key))
  }

  /** The record of the file at `key`, made if it has none. */
  of (key: string): Node {
    return this.#recordOf(this.fileAt(key))
  }

  #recordOf (key: string): Node {
    let node = this.#byKey.get(key)
    if (node === undefined) {
      node = { ino: this.#freshIno(key), key, set: undefined, changes: 0, turn: Promise.resolve(), opens: 0 }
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
    if (node.opens > 0 || key === undefined || node.set !== undefined || node.ino !== inodeFor(key)) return
    if (this.#byKey.get(key) !== node) return
    this.#delete(key)
    this.#held.delete(node.ino)
  }

  /** A number derived from the path, moved on when a file that has been renamed away from here still holds it. */
  #freshIno (key: string): bigint {
    let ino = inodeFor(key)
    for (let salt = 1; this.#held.has(ino); salt++) ino = inodeFor(`${key}\0${salt}`)
    return ino
  }

  #add (key: string, node: Node): void {
    this.#byKey.set(key, node)
    this.#count(key, 1)
  }

  #delete (key: string): void {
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

  /** The name is gone; an open file keeps its record. */
  drop (key: string): void {
    for (const [name, node] of this.#at(key)) {
      node.key = undefined
      this.#delete(name)
      this.#held.delete(node.ino)
    }
  }

  /** `from` and everything in it is now `to`; what was at `to` is gone. */
  move (from: string, to: string): void {
    if (from === to) return
    this.#recordOf(from)
    this.drop(to)
    for (const [name, node] of this.#at(from)) {
      this.#delete(name)
      node.key = `${to}${name.slice(from.length)}`
      this.#add(node.key, node)
    }
  }
}
