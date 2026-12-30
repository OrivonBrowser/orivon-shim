// The databases a family has locked as SQLite does (shared-database.ts), by their path in the site's files.

import { hearsWanted } from '../../../sqlite/name-wanted.js'
import { onReleased } from '../descriptors.js'
import type { LockManagerLike } from '../lock-holds.js'
import { type Beside, type LockRequest, type Range } from '../locks.js'
import { mappingsFor } from '../shared/mappings.js'
import type { Kernel, OpenFile } from '../types.js'
import { RegularFile, ShippedFile } from '../vfs/file.js'
import { vfsFor } from '../vfs/index.js'
import { isPickedPath } from '../picked/place.js'
import { beginsRead, INDEX, ofDatabase, ofIndex, recovers, saysReserved } from './need.js'
import { KernelRealm } from './realm.js'
import { SharedDatabase } from './shared-database.js'

/** The ranges held on a file, and what they would be with one more request. */
interface Ranges {
  of (identity: object | undefined): readonly Range[]
  with (identity: object, wanted: LockRequest): readonly Range[]
}

interface Known {
  readonly database: SharedDatabase
  /** What the ranges on the database, and on its index, are kept by. */
  main: object | undefined
  index: object | undefined
}

export class Databases {
  readonly #kernel: Kernel
  readonly #ranges: Ranges
  readonly #realm: KernelRealm
  readonly #known = new Map<string, Known>()
  readonly #of = new WeakMap<object, Known>()
  readonly #counted = new WeakSet<OpenFile>()

  constructor (kernel: Kernel, manager: () => LockManagerLike | undefined, ranges: Ranges) {
    this.#kernel = kernel
    this.#ranges = ranges
    const over = (kernel as Kernel & { readonly ended?: Promise<unknown> }).ended ?? new Promise(() => {})
    this.#realm = new KernelRealm(manager, over)
    const vfs = vfsFor(kernel)
    vfs.databases = this
    const wanted = hearsWanted((path) => { void vfs.handles.giveBackNamed(path) })
    void over.then(() => { wanted?.close() })
  }

  #at (path: string): Known {
    let known = this.#known.get(path)
    if (known === undefined) {
      const made: Known = known = {
        main: undefined,
        index: undefined,
        database: new SharedDatabase(vfsFor(this.#kernel), this.#kernel.options.fs, path, this.#realm, {
          database: () => this.#ranges.of(made.main),
          index: () => this.#ranges.of(made.index)
        })
      }
      this.#known.set(path, made)
    }
    return known
  }

  /** The file is open for as long as the family is of the folder. */
  #count (file: RegularFile, path: string, database: SharedDatabase): void {
    if (this.#counted.has(file)) return
    this.#counted.add(file)
    database.users++
    onReleased(file, async () => {
      if (--database.users > 0) return
      await mappingsFor(this.#kernel).track(database.leave())
      if (database.users === 0 && this.#known.get(path)?.database === database) this.#known.delete(path)
    })
  }

  /** What a lock on `file` has to agree with beside the kernels' own locks; undefined where it is none of SQLite's. */
  beside (file: OpenFile, wanted: LockRequest): Beside | undefined {
    // One the site ships is written by nobody.
    if (!(file instanceof RegularFile) || file instanceof ShippedFile) return undefined
    const { node } = file
    const { key } = node
    if (key === undefined || isPickedPath(key)) return undefined
    // SQLite gives back all it has with one unlock of the whole file, and any lock of a file that is known may meet it.
    const before = this.#of.get(node)
    const index = before === undefined ? key.endsWith(INDEX) && ofIndex(wanted) : before.index === node
    if (before === undefined && !index && !ofDatabase(wanted)) return undefined
    const path = index ? key.slice(0, -INDEX.length) : key
    // An index is locked by a program that has the database locked already.
    if (index && !this.#known.has(path)) return undefined
    const known = this.#at(path)
    const { database } = known
    if (index) {
      known.index = node
      if (database.shows(file)) onReleased(file, () => { database.hides(file) })
    }
    else {
      known.main = node
      this.#count(file, path, database)
    }
    this.#of.set(node, known)
    return {
      grant: async (take) => {
        await this.#realm.ready()
        return await database.grant(index && beginsRead(wanted), () => ({
          database: index ? this.#ranges.of(known.main) : this.#ranges.with(node, wanted),
          index: index ? this.#ranges.with(node, wanted) : this.#ranges.of(known.index)
        }), take)
      },
      before: async () => { if (index && recovers(wanted)) await database.remade() },
      settle: async () => { await database.settle() },
      meets: async () => await database.meets(!index && saysReserved(wanted))
    }
  }

  /** Locks on the file went with a descriptor or a program. */
  released (identity: object): void {
    const known = this.#of.get(identity)
    if (known !== undefined) void mappingsFor(this.#kernel).track(known.database.settle())
  }

  /** Whether `key` is a folder the family keeps beside a database: no program is shown one. */
  hides (key: string): boolean {
    if (!key.endsWith('.lock')) return false
    return this.#known.get(key.slice(0, -'.lock'.length))?.database.joined === true
  }

  /** Before `folder` is removed: databases that are gone from it leave nothing there. */
  async leaveIn (folder: string): Promise<void> {
    for (const [path, { database }] of [...this.#known]) if (path.startsWith(`${folder}/`)) await database.rest()
  }

}
