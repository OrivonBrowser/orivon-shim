// One database file that a program has locked as SQLite does, towards the site's own `node:sqlite`. That one's calls block, so
// it cannot meet a program in the browser's locks: it keeps what it holds in the folder `<database>.lock`, and the kernel
// joins it there, one realm for the whole family. The record locks of the family (../locks.ts) say what it needs (need.ts);
// here the folder is made to hold that much, before a lock is granted and before one that was given back is answered.
// ../../../sqlite/README.md, "Locks", states the folder's protocol, and "Programs" what is here.

import { dirname } from 'path/posix'
import { FolderProtocol, type Step } from '../../../sqlite/lock-protocol.js'
import { type RealmLocks, webLocks } from '../../../sqlite/realm-lock.js'
import { isPassing } from '../../../sqlite/unanswered.js'
import { emptyIndex, saysEmpty, voidIndex } from '../../../sqlite/wal-index.js'
import { E, refuse } from '../errno.js'
import type { Range } from '../locks.js'
import type { Kernel } from '../types.js'
import type { RegularFile } from '../vfs/file.js'
import { isErrno, type ErrnoName } from '../vfs/errno.js'
import { ask, statIfPresent } from '../vfs/host.js'
import { changed } from '../vfs/nodes.js'
import type { Vfs } from '../vfs/vfs.js'
import { folderFiles } from './folder-files.js'
import { type Need, needOf } from './need.js'
import type { KernelRealm } from './realm.js'

const JOURNAL = '-journal'
const LOG = '-wal'
/** How long the family's mark stays after its last read: a program that reads a thousand times a second asks the folder fifty times. Less than another realm's commit waits for readers (lock-timing.ts). */
const KEPT_MS = 20
/** How long a program has to read the log again and come back. Another realm's checkpoint waits for it no longer than that. */
const REMAKE_MS = 1000
/** Where a database's header says whether it is read through a write-ahead log, and what it says then. */
const READ_VERSION = 19
const WAL_VERSION = 2
/** The start of the index: its header twice, then what a checkpoint did and the read marks. */
const HEADERS = 96
const INDEX_START = 136

/** Failures that say this folder can never be made here, for `node:sqlite` as little as for the kernel. */
const NO_FOLDER: readonly ErrnoName[] = ['ENOENT', 'ENOTDIR', 'EACCES', 'EROFS', 'ENAMETOOLONG', 'ENOTSUP']

async function done<T> (step: Step<T>): Promise<T> {
  let at = step.next()
  while (at.done !== true) {
    let value: unknown
    try {
      value = await at.value
    } catch (error) {
      at = step.throw(error)
      continue
    }
    at = step.next(value)
  }
  return at.value
}

export interface Held {
  /** The ranges the family has on the database, and on its index. */
  readonly database: () => readonly Range[]
  readonly index: () => readonly Range[]
}

export class SharedDatabase {
  readonly #vfs: Vfs
  /** The store itself: what the file system remembers of it may be old here. */
  readonly #fs: Kernel['options']['fs']
  readonly #path: string
  readonly #held: Held
  readonly #folder: FolderProtocol
  #turn: Promise<unknown> = Promise.resolve()
  #writing = false
  /** When the writers' mutex was taken. */
  #took = -Infinity
  #giving: ReturnType<typeof setTimeout> | undefined
  #excluded = false
  /** The folder's lock was taken from the family, which was silent for too long: nothing of what it began may go on. */
  #lost = false
  /** No folder can be here, and so no other realm. */
  #none = false
  /** When the folder last said that nobody keeps the family's mark from standing. */
  #looked = -Infinity
  /** Until when the mark stays for a program that makes the index again, and comes back to read by it. */
  #remaking = -Infinity
  #kept: ReturnType<typeof setTimeout> | undefined
  /** The index, through the open files of it that programs locked by. */
  readonly #indexes = new Set<RegularFile>()
  #joined = false
  /** A page puts new files in this one's place, on a system that lets none take the name of an open one: it is open under a lock only. */
  #passing = false
  /** The open files of the database that were locked through. */
  users = 0

  constructor (vfs: Vfs, fs: Kernel['options']['fs'], path: string, realm: KernelRealm, held: Held) {
    this.#vfs = vfs
    this.#fs = fs
    this.#path = path
    this.#held = held
    this.#folder = new FolderProtocol({
      files: folderFiles(fs),
      pause: async (ms) => { await new Promise((resolve) => setTimeout(resolve, ms)) },
      run: (step) => { void this.#inTurn(async () => { await done(step()); this.#look() }).catch(() => {}) },
      own: () => realm.name,
      hasEnded: (name) => realm.hasEnded(name),
      lastCallsLeft: () => realm.lastCallsLeft,
      locks: () => webLocks() as RealmLocks | undefined,
      joined: () => { this.#joined = true },
      left: () => { this.#joined = false },
      keptOut: () => vfs.handles.giveBackNamed(path)
    }, path)
  }

  get #index (): RegularFile | undefined { return this.#indexes.values().next().value }

  /** An open file of the index, for as long as it is open. */
  shows (index: RegularFile): boolean {
    if (this.#indexes.has(index)) return false
    this.#indexes.add(index)
    return true
  }

  hides (index: RegularFile): void { this.#indexes.delete(index) }

  get folder (): string { return `${this.#path}.lock` }
  /** Whether the folder is the family's to hide: programs know of no such name. */
  get joined (): boolean { return this.#joined }

  /** One change of the folder at a time. */
  async #inTurn<T> (task: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(task)
    this.#turn = result.catch(() => {})
    return await result
  }

  get #need (): Need { return needOf(this.#held.database(), this.#held.index(), this.#writing) }

  /** Whether the folder's lock was taken from the family while it held one. */
  #look (): void { if (this.#folder.lost) this.#lost = true }

  /** The lock of the folder is still the family's; else no read of it is to be believed, and no write made. */
  async holds (): Promise<void> {
    if (this.fresh) return
    await this.#inTurn(async () => {
      if (!this.#lost && this.#folder.active) await done(this.#folder.verify())
      this.#look()
      if (this.#lost) refuse(E.IO)
    })
  }

  /** Whether the lock is the family's for certain, or none is held. */
  get fresh (): boolean { return !this.#lost && (this.#folder.fresh || !this.#folder.active) }

  /** The time after which a write under the lock must not be carried out. */
  get deadline (): number | undefined { return this.#writing ? this.#folder.deadline : undefined }

  /**
   * Grants a lock, `take`, once the folder holds what it needs: `after` are the ranges as they are with it, asked for in turn.
   * False where another realm stands in the way.
   */
  async grant (begins: boolean, after: () => { readonly database: readonly Range[], readonly index: readonly Range[] }, take: () => boolean): Promise<boolean> {
    return await this.#inTurn(async () => {
      let granted = false
      try {
        const { database, index: slots } = after()
        granted = await this.#raise(this.#need, needOf(database, slots, this.#writing), begins)
        return granted && take()
      } finally {
        if (!granted) await this.#lower().catch(() => {})
      }
    })
  }

  /** Brings the folder down to what the family's locks still need. */
  settle (): Promise<void> { return this.#inTurn(() => this.#lower()) }

  /** Whether another realm holds what a lock on `database`'s bytes would meet: a writer, or for a write a reader too. */
  async meets (reserved: boolean): Promise<boolean> {
    return await this.#inTurn(async () => {
      if (this.#none || this.#writing || !reserved) return false
      if (!this.#joined && await statIfPresent(this.#fs, this.folder) === undefined) return false
      return await done(this.#folder.reservedElsewhere())
    })
  }

  /** The last open file of the database closed, or its family is over. */
  async leave (): Promise<void> {
    await this.#inTurn(async () => {
      if (this.users > 0) return
      clearTimeout(this.#kept)
      await this.#lower()
      clearTimeout(this.#kept)
      clearTimeout(this.#giving)
      this.#guard(false)
      if (this.#joined) await done(this.#folder.leave())
    })
  }

  /** Leaves the folder where the family holds nothing in it; the next lock joins it again. */
  async rest (): Promise<void> {
    await this.#inTurn(async () => {
      const need = this.#need
      if (!this.#joined || need.reads || need.writes || need.logged) return
      clearTimeout(this.#kept)
      clearTimeout(this.#giving)
      this.#guard(false)
      await done(this.#folder.leave())
    })
  }

  // ---- up --------------------------------------------------------------------

  async #raise (before: Need, need: Need, begins: boolean): Promise<boolean> {
    if (this.#none) return true
    if (this.#lost) {
      if (before.reads || before.writes) refuse(E.IO)
      this.#lost = false
    }
    try {
      if (need.reads && !await this.#share(before, need, begins)) return false
      if (need.writes && !this.#writing && !await this.#reserve(need)) return false
      if (need.alone && !before.alone && !await this.#exclude(before, need)) return false
    } catch (error) {
      this.#look()
      if (this.#lost) refuse(E.IO)
      if (isPassing(error)) return false
      if (this.#joined || !NO_FOLDER.some((name) => isErrno(error, name))) throw error
      this.#none = true
    }
    return true
  }

  async #share (before: Need, need: Need, begins: boolean): Promise<boolean> {
    const folder = this.#folder
    if (folder.active) {
      // Nobody can have written the database under the family's mark; the log is written beside it.
      const beside = need.logged && begins && !this.#writing
      if (before.reads || performance.now() - this.#looked < KEPT_MS) {
        if (beside && await done(folder.ended())) await this.#stamp()
        if (begins) this.#remaking = -Infinity
        return true
      }
      const again = await done(folder.again())
      if (again !== false) {
        this.#looked = performance.now()
        if (again.changed) await this.#changed(need, false)
        else if (begins) this.#remaking = -Infinity
        return true
      }
      await done(folder.unshare())
    }
    // The file is there without its folder: the site ships it, and nobody writes it.
    if (!this.#joined && this.#path.includes('/') && await statIfPresent(this.#fs, dirname(this.#path)) === undefined) { this.#none = true; return true }
    const shared = await done(folder.share())
    if (shared === false) return false
    this.#passing ||= shared.moved
    this.#looked = performance.now()
    this.#guard(true)
    if (shared.changed || shared.replaced) {
      try {
        await this.#changed(need, shared.replaced)
      } catch (error) {
        await done(folder.forget())
        throw error
      }
    }
    return true
  }

  async #reserve (need: Need): Promise<boolean> {
    clearTimeout(this.#giving)
    const kept = this.#folder.keeps
    if (!await done(this.#folder.reserve(need.reserved))) return false
    if (!kept) this.#took = performance.now()
    this.#writing = true
    this.#guard(true)
    if (!this.#folder.current) await this.#changed(need, false)
    return true
  }

  async #exclude (before: Need, need: Need): Promise<boolean> {
    const folder = this.#folder
    this.#excluded = true
    if (!await done(folder.exclude(need.logged ? 20 : undefined))) return false
    // With no RESERVED it is to play back a journal, or it ends the log: a realm that has that open, reading or not, would go on
    // writing to a file nobody sees.
    if (!before.reserved && !this.#overLog(need) && await this.#endsLog(need) && !await done(folder.alone())) return false
    if (need.logged && !folder.active) await done(folder.hold())
    return true
  }

  /** The others are kept out for the log's sake, and not for the database's own lock. */
  #overLog (need: Need): boolean { return need.logged && needOf([], this.#held.index(), true).writes }

  async #endsLog (need: Need): Promise<boolean> {
    if (need.logged) return true
    const fs = this.#fs
    if (await statIfPresent(fs, `${this.#path}${JOURNAL}`) !== undefined) return false
    const handle = await ask(async () => await fs.open(this.#path, 'r'))
    try {
      return (await ask(async () => await handle.read({ position: READ_VERSION, length: 1 })))[0] === WAL_VERSION
    } finally {
      await handle.close()
    }
  }

  // ---- down ------------------------------------------------------------------

  async #lower (): Promise<void> {
    if (this.#none) return
    const need = this.#need
    this.#look()
    if (this.#writing && !need.writes) {
      await this.#written()
      await this.#emptied()
      this.#writing = this.#excluded = false
      // Kept for a moment too: a program that commits a thousand times a second takes the mutex fifty times.
      const left = KEPT_MS - (performance.now() - this.#took)
      await done(this.#folder.unreserve(left > 0))
      if (left > 0) this.#giving = setTimeout(() => { void this.#inTurn(async () => { if (!this.#writing) await done(this.#folder.giveUp()) }).catch(() => {}) }, left)
    } else if (this.#excluded && !need.pending) {
      await this.#written()
      await this.#emptied()
      this.#excluded = false
      if (this.#folder.active || this.#writing) await done(this.#folder.admit())
    }
    if (need.reads) return
    this.#lost = false
    if (!this.#folder.active) { this.#guard(false); return }
    // Kept for a moment: the next read may be under way.
    clearTimeout(this.#kept)
    const left = Math.max(KEPT_MS - (performance.now() - this.#looked), this.#remaking - performance.now())
    const drop = async (): Promise<void> => {
      if (this.#need.reads || !this.#folder.active) return
      // Before the lock goes: a page that waits for it finds the name free.
      if (this.#passing) await this.#vfs.handles.giveBackNamed(this.#path)
      await done(this.#folder.unshare())
      this.#guard(false)
    }
    if (left <= 0) await drop()
    else this.#kept = setTimeout(() => { void this.#inTurn(drop).catch(() => {}) }, left)
  }

  /** What programs wrote is in the files before another realm may read them, a killed one's last writes among it. */
  async #written (): Promise<void> {
    await this.#vfs.late.flush()
    for (const node of this.#nodes()) await node.writes.drained()
  }

  /**
   * After the index was set to write the log from its start again: the file is emptied, with every frame of it in the database.
   * Another realm reads the log from the file alone, and would hold on to frames that the next commit goes over.
   */
  async #emptied (): Promise<void> {
    const index = this.#index
    if (!this.#excluded || this.#lost || index === undefined || !this.#need.logged) return
    const start = await index.readAt(0, INDEX_START)
    if (start.length < INDEX_START || !saysEmpty(start, 0)) return
    const log = `${this.#path}${LOG}`
    if ((await statIfPresent(this.#fs, log))?.size === 0) return
    const handle = await ask(async () => await this.#fs.open(log, 'r+'))
    try {
      await ask(async () => { await handle.truncate(0) })
    } finally {
      await handle.close()
    }
    this.#forget()
  }

  // ---- what others changed ---------------------------------------------------

  * #nodes () {
    for (const suffix of ['', LOG, JOURNAL]) {
      const node = this.#vfs.nodes.find(`${this.#path}${suffix}`)
      if (node !== undefined) yield node
    }
  }

  /** What the kernel remembers of the files is old. */
  #forget (): void {
    for (const suffix of ['', LOG, JOURNAL]) this.#vfs.forget(`${this.#path}${suffix}`)
    for (const node of this.#nodes()) changed(node)
  }

  /** Writes and reads of the files ask `holds` first, for as long as the folder is the family's. */
  #guard (on: boolean): void {
    for (const node of this.#nodes()) {
      if (on) node.lockedBy = this
      else if (node.lockedBy === this) delete node.lockedBy
    }
  }

  async #changed (need: Need, replaced: boolean): Promise<void> {
    this.#forget()
    if (replaced) await this.#vfs.handles.again(this.#path, async (key) => await this.#fs.stat(key))
    if (need.logged) await this.#stamp()
  }

  /**
   * Another realm wrote the log: the index is made void, and SQLite, which compares it with what it read before it had the
   * lock, reads the log again. Of an empty log it is made here, with numbers no index had: SQLite's own would be the same as
   * the last, and a connection would take its pages for good.
   */
  async #stamp (): Promise<void> {
    this.#forget()
    this.#remaking = performance.now() + REMAKE_MS
    const index = this.#index
    if (index === undefined || await index.size() < INDEX_START) return
    const log = await statIfPresent(this.#fs, `${this.#path}${LOG}`)
    const start = new Uint8Array(INDEX_START)
    if (log === undefined || log.size === 0) {
      emptyIndex(start, 0)
      await index.overwrite(0, start)
    } else {
      voidIndex(start, 0)
      await index.overwrite(0, start.subarray(0, HEADERS))
    }
  }

  /** SQLite made the index again and found the log empty: it is given numbers of its own, for the same reason. */
  async remade (): Promise<void> {
    await this.#inTurn(async () => {
      const index = this.#index
      if (this.#none || index === undefined) return
      const start = await index.readAt(0, INDEX_START)
      if (start.length < INDEX_START || !saysEmpty(start, 0)) return
      const fresh = start.slice()
      emptyIndex(fresh, 0)
      await index.overwrite(0, fresh)
    })
  }
}
