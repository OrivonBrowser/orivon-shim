// What the file system remembers of a file that orivon.fs does not say: an inode number that stays with the file when it
// is renamed, the times a program set, and whether an open file's name is gone. A path nothing was done to has no record
// and answers a number derived from it, so the numbers are the same from one run to the next.

import type { FileStat } from '../../../../contracts/handles.js'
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

  inoOf (key: string): bigint {
    return this.#byKey.get(key)?.ino ?? this.#freshIno(key)
  }

  find (key: string): Node | undefined {
    return this.#byKey.get(key)
  }

  /** The record of `key`, made if it has none. */
  of (key: string): Node {
    let node = this.#byKey.get(key)
    if (node === undefined) {
      node = { ino: this.#freshIno(key), key, set: undefined, changes: 0, turn: Promise.resolve() }
      this.#byKey.set(key, node)
      this.#held.add(node.ino)
    }
    return node
  }

  /** A number derived from the path, moved on when a file that has been renamed away from here still holds it. */
  #freshIno (key: string): bigint {
    let ino = inodeFor(key)
    for (let salt = 1; this.#held.has(ino); salt++) ino = inodeFor(`${key}\0${salt}`)
    return ino
  }

  /** The name is gone; an open file keeps its record. */
  drop (key: string): void {
    for (const [name, node] of this.#byKey) {
      if (!under(name, key)) continue
      node.key = undefined
      this.#byKey.delete(name)
      this.#held.delete(node.ino)
    }
  }

  /** `from` and everything in it is now `to`; what was at `to` is gone. */
  move (from: string, to: string): void {
    if (from === to) return
    const source = this.of(from)
    this.drop(to)
    for (const [name, node] of [...this.#byKey]) {
      if (node !== source && !under(name, from)) continue
      this.#byKey.delete(name)
      node.key = `${to}${name.slice(from.length)}`
      this.#byKey.set(node.key, node)
    }
  }
}
