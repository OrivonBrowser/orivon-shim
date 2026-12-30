// One database file of the realm: the single buffered handle every connection
// to it shares, SQLite's lock states between those connections, and the lock
// folder (lock-folder.ts) that stands for all of them towards other realms.

import { bufferedFile, type BufferedFile } from './buffered-file.js'
import type { SqliteFile, SqliteFiles, SqliteOpenMode } from './files.js'
import { onWindows } from '../fs/host-system.js'
import { carriedOutBefore } from '../worker/call-deadline.js'
import { FolderLock, takenOver } from './lock-folder.js'
import { logOutOfReach } from './page-database-files.js'
import { hearsWanted } from './name-wanted.js'

export const LOCK_NONE = 0
export const LOCK_SHARED = 1
export const LOCK_RESERVED = 2
export const LOCK_PENDING = 3
export const LOCK_EXCLUSIVE = 4

/** How long a checkpoint waits for the statements other realms are reading: it is tried again later, so it does not hold them up for long. */
const CHECKPOINT_GRACE_MS = 20
/** Where a database's header says whether it is read through a write-ahead log, and what it says then. */
const READ_VERSION = 19
const WAL_VERSION = 2

/** A write to the log, or its checkpoint: SQLite has a lock for each, which two connections may hold at once. */
export type LogPart = 'write' | 'checkpoint'

/** A connection's hold on a database file: `level` is SQLite's lock state for it. */
export interface Connection { level: number }

export interface DatabaseFileEvents {
  /** A realm that writes has held the lock since this one last did: what is remembered of the files is stale. */
  readonly changed: (path: string) => void
  /** Bytes are about to reach the file: what must be on disk first (its journal) is written out. */
  readonly beforeWrite: (path: string) => void
  /**
   * Another realm may have written the log since this one's index was made, or `replaced` it: the index is made void, or
   * one of an empty log. Answers whether there is one: SQLite then finds under the shared lock that it changed, lets go of
   * the lock, reads what there is, and asks again.
   */
  readonly logMoved: (database: DatabaseFile, replaced: boolean) => boolean
}

export class DatabaseFile {
  readonly path: string
  readonly file: BufferedFile
  connections = 0
  readonly #files: SqliteFiles
  /** Undefined while the file is given back: it is opened again when next used. */
  #open: SqliteFile | undefined
  #writable: boolean
  readonly #folder: FolderLock
  readonly #shared = new Set<Connection>()
  #reserved: Connection | undefined
  #pending: Connection | undefined
  #exclusive: Connection | undefined
  #lost = false
  /** The log is open here: the folder's shared lock then stands for the read transactions, and no longer for the connections. */
  #logged = false
  /** The files that read the log in a transaction. */
  readonly #logReaders = new Set<number>()
  /** What this realm holds the writers' mutex for, where that is the log. */
  readonly #logParts = new Set<LogPart>()
  /** How many times SQLite is still to ask for the shared lock before it reads an index made anew under it: it is kept until then. */
  #recovering = 0
  /** No other realm reads the log, and none begins to. */
  #excluded = false
  readonly #events: DatabaseFileEvents
  readonly #wanted: ReturnType<typeof hearsWanted>
  /** A page commits here by putting a new file in this one's place, on a system that lets none take the name of an open one: it is open under a lock only. */
  #passing = false

  constructor (path: string, files: SqliteFiles, mode: SqliteOpenMode, events: DatabaseFileEvents) {
    this.path = path
    this.#files = files
    this.#events = events
    this.#open = files.open(path, mode)
    this.#writable = mode !== 'read'
    this.#folder = new FolderLock(files, path, () => { if (onWindows()) this.#giveBack() })
    this.#wanted = hearsWanted((wanted) => { if (wanted === path) this.#giveBack() })
    if (this.#raw.make !== undefined) this.#folder.asWriter(() => { this.#raw.make?.() })
    const limit = (): number | undefined => this.#open?.most
    this.file = bufferedFile({
      get most () { return limit() },
      read: (position, length) => this.asked(() => this.#raw.read(position, length)),
      // The journal is waited for first, and that can be long: the lock is looked at again after it.
      write: (position, data) => { this.verify(); this.#events.beforeWrite(path); this.held(() => { this.#raw.write(position, data) }) },
      size: () => this.asked(() => this.#raw.size()),
      truncate: (length) => { this.verify(); this.#events.beforeWrite(path); this.held(() => { this.#raw.truncate(length) }) },
      sync: () => { this.held(() => { this.#announce(); this.#open?.sync() }) },
      close: () => { this.#open?.close() },
      commit: () => { this.held(() => { this.#announce(); this.#open?.commit?.() }) },
      forget: () => { this.#open?.forget?.() }
    })
  }

  get #raw (): SqliteFile { return this.#open ??= this.#files.open(this.path, this.#writable ? 'readwrite' : 'read') }

  /** Closes the file until it is next used, where no transaction uses it. One held whole is not open, and a log's readers go on with theirs. */
  #giveBack (): void {
    if (this.#open === undefined || this.#open.most !== undefined || this.#logged || this.#shared.size > 0) return
    const open = this.#open
    this.#open = undefined
    try { open.close() } catch { /* the file calls are gone with the thread's bridge */ }
  }

  /** One more connection. One that writes to a file only read so far opens the handle again, for writing. */
  join (mode: SqliteOpenMode): void {
    if (mode !== 'read' && !this.#writable) {
      const raw = this.#files.open(this.path, mode)
      this.#open?.close()
      this.#open = raw
      this.#writable = true
    }
    this.connections++
  }

  /** Throws once the lock was taken from this realm: nothing this realm holds in memory may reach the file. */
  verify (): void {
    if (!this.#lost && this.#holding && !this.#folder.verify()) this.#lost = true
    if (this.#lost) throw takenOver()
  }

  /** Whether this realm holds a lock of the folder, for its connections or for the log. */
  get #holding (): boolean {
    return this.#logged ? this.#folder.active || this.#logReaders.size > 0 || this.#logParts.size > 0 || this.#writer() !== undefined : this.#shared.size > 0
  }

  /** What `call` reads of the database or its log: looked at only if the lock was still this realm's once it was answered, which can be long after it was asked. */
  asked<T> (call: () => T): T {
    this.verify()
    const found = call()
    this.verify()
    return found
  }

  /** Runs `call`, which changes the database, its journal or its log, under the lock: not at all once the lock was taken, and refused where it would be carried out after it could have been. */
  held<T> (call: () => T): T {
    this.verify()
    return this.#holding ? carriedOutBefore(this.#folder.deadline, call) : call()
  }

  // ---- the write-ahead log -------------------------------------------------
  //
  // Each realm has an index of the log of its own (wal-index.ts). The folder says when it is stale, and SQLite makes it
  // again from the log, as after a crash. README.md, "The write-ahead log".

  /** A connection has the log open. */
  openLog (): void { this.#logged = true }

  /** No connection has the log open any more. */
  closeLog (): void {
    this.#logged = false
    this.#recovering = 0
    this.#logReaders.clear()
  }

  /** The lock of a read transaction of the log; false is SQLITE_BUSY. */
  readLog (reader: number): boolean {
    // Nobody else writes.
    if (this.#logParts.size > 0) this.verify()
    // SQLite found the index void when it came first, let go of this lock, read the log, and is back. Or it is another
    // statement, after one that failed in between: what others wrote meanwhile is not in the index then.
    else if (this.#recovering > 0 && this.#folder.active) {
      this.verify()
      this.#recovering--
      if (this.#folder.ended()) this.#remake(false)
    } else if (this.#logReaders.size > 0) {
      this.verify()
      if (this.#folder.moved()) this.#remake(false)
    } else if (!this.#share()) return false
    this.#logReaders.add(reader)
    return true
  }

  /** The shared lock to read the log under and make the index again, kept until a transaction reads it; false is SQLITE_BUSY. */
  recoverLog (): boolean {
    if (!this.#folder.active) {
      if (!this.#share()) return false
      if (this.#recovering === 0) this.#keepForReader()
    }
    this.verify()
    return true
  }

  /** The index was changed after SQLite made it: it finds that out under the lock, lets go of it, and comes once more. */
  indexStamped (): void { if (this.#recovering > 0) this.#recovering++ }

  endReadLog (reader: number): void {
    if (this.#logReaders.delete(reader)) this.#rest()
  }

  /** The writers' mutex for `part`; false is SQLITE_BUSY. */
  ownLog (part: LogPart): boolean {
    if (this.#logParts.size === 0) {
      if (this.#writer() !== undefined) return false
      // A checkpoint may be asked for with no transaction begun.
      if (this.#logReaders.size === 0 && !this.#share()) return false
      this.verify()
      if (!this.#folder.reserve(true)) { this.#letGo(); return false }
      this.#excluded = false
      this.#recovering = 0
      // SQLite finds the index void: a write is refused, since what it read is old, and a checkpoint reads the log first.
      if (!this.#folder.current) this.#events.logMoved(this, false)
    }
    this.#logParts.add(part)
    return true
  }

  ownsLog (part: LogPart): boolean { return this.#logParts.has(part) }

  leaveLog (part: LogPart): void {
    if (!this.#logParts.delete(part)) return
    if (this.#logParts.size > 0) { this.admitToLog(); return }
    this.#excluded = false
    try {
      this.#folder.unreserve()
    } finally {
      this.#rest()
    }
  }

  /**
   * Waits for the other realms' read transactions to end and lets none begin, for the holder of the writers' mutex: what is
   * read from the database is about to be written, or the log emptied. False is SQLITE_BUSY.
   */
  excludeFromLog (): boolean {
    if (this.#excluded) return true
    this.#excluded = this.#folder.exclude(CHECKPOINT_GRACE_MS)
    if (!this.#excluded) this.#folder.admit()
    return this.#excluded
  }

  /** Lets the other realms read again. */
  admitToLog (): void {
    if (!this.#excluded) return
    this.#excluded = false
    this.#folder.admit()
  }

  /** Whether the log may be emptied by its checkpointer: other realms have the database open, none reads, and nobody writes. */
  get logIsIdle (): boolean { return this.#excluded && this.#folder.company && !this.#logParts.has('write') }

  /** Whether other realms have the database open. */
  hasCompany (): boolean { return this.#folder.hasCompany() }

  /** Makes the index void. While SQLite reads the log again, the shared lock is kept: the log only grows meanwhile. */
  #remake (replaced: boolean): void {
    if (replaced) {
      const [version] = this.file.read(READ_VERSION, 1)
      // Taken for dead while it slept, and the only one left changed the journal mode.
      if (version !== undefined && version !== WAL_VERSION) throw new Error('the database is not in write-ahead log mode any more')
    }
    this.#recovering = 0
    if (this.#events.logMoved(this, replaced)) this.#keepForReader()
  }

  /** Keeps the shared lock until SQLite asks for it once more. */
  #keepForReader (): void {
    this.#recovering = 1
    // Every call of the engine ends within its task: one that failed in between leaves the lock no longer than that.
    const timer = setTimeout(() => {
      try { this.#letGo() } catch { /* the file calls are gone */ }
    }, 0)
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }

  /** After a refusal, or in another task: nothing is about to read the index. */
  #letGo (): void {
    this.#recovering = 0
    this.#rest()
  }

  /** Lets the shared lock go once nothing reads the log. */
  #rest (): void {
    if (this.#logged && this.#logReaders.size === 0 && this.#logParts.size === 0 && this.#recovering === 0 && this.#writer() === undefined) this.#folder.unshare()
  }

  /** Whether an EXCLUSIVE lock taken straight from SHARED ends the log: with a journal there it is to play that back. */
  #endsLog (): boolean {
    if (this.#logged) return true
    return !this.#files.exists(`${this.path}-journal`) && this.#raw.read(READ_VERSION, 1)[0] === WAL_VERSION
  }

  // ---- SQLite's locks on the database --------------------------------------

  /** Whether any connection, here or in another realm, holds RESERVED or more. */
  get reserved (): boolean {
    return this.#writer() !== undefined || this.#folder.reservedElsewhere()
  }

  #writer (): Connection | undefined {
    return this.#exclusive ?? this.#pending ?? this.#reserved
  }

  /** Raises `connection` to `level`; false is SQLITE_BUSY. A refused EXCLUSIVE keeps PENDING, as SQLite's own VFS does. */
  lock (connection: Connection, level: number): boolean {
    if (connection.level >= level) return true
    if (connection.level === LOCK_NONE) {
      if ((this.#pending ?? this.#exclusive) !== undefined || !this.#join()) return false
      if (this.file.most !== undefined && this.#shared.size === 0 && this.file.read(READ_VERSION, 1)[0] === WAL_VERSION) {
        this.#folder.forget()
        throw logOutOfReach(this.path)
      }
      this.#shared.add(connection)
      connection.level = LOCK_SHARED
    }
    if (level === LOCK_SHARED) return true
    // What this connection read is what it is about to write from.
    this.verify()
    const writer = this.#writer()
    if (writer !== undefined && writer !== connection) return false
    let endsLog = false
    // The first step above SHARED takes the writers' mutex for the realm.
    if (writer === undefined) {
      endsLog = level !== LOCK_RESERVED && this.#endsLog()
      if (endsLog && (this.#shared.size > 1 || this.#logParts.size > 0)) return false
      if (this.#logged && !this.#folder.active && !this.#share()) return false
      if (!this.#folder.reserve(level === LOCK_RESERVED)) { this.#letGo(); return false }
      // Without RESERVED it is to play back a journal, looked for again now: the writer it was seen beside may have ended it since.
      if (level !== LOCK_RESERVED) this.#events.changed(this.path)
      this.#recovering = 0
      // The checkpoint before the log is removed must know every commit in it.
      if (this.#logged && !this.#folder.current) this.#events.logMoved(this, false)
    }
    if (level === LOCK_RESERVED) {
      this.#reserved = connection
      connection.level = LOCK_RESERVED
      return true
    }
    this.#pending = connection
    connection.level = LOCK_PENDING
    // The log is removed under this lock: a realm that has it open, reading or not, would go on writing to a file nobody sees.
    if (!this.#folder.exclude() || this.#shared.size > 1 || (endsLog && !this.#folder.alone())) return false
    if (this.#logged) this.#folder.hold()
    this.#exclusive = connection
    connection.level = LOCK_EXCLUSIVE
    return true
  }

  unlock (connection: Connection, level: number): void {
    if (connection.level <= level) return
    const wrote = this.#writer() === connection
    if (this.#reserved === connection) this.#reserved = undefined
    if (this.#pending === connection) this.#pending = undefined
    if (this.#exclusive === connection) this.#exclusive = undefined
    connection.level = level
    if (level === LOCK_NONE) this.#shared.delete(connection)
    try {
      if (wrote) this.#folder.unreserve()
    } finally {
      if (this.#shared.size === 0) {
        // Before the lock goes: a page that waits for it finds the name free.
        if (this.#passing) this.#giveBack()
        this.#folder.unshare()
      } else this.#rest()
    }
  }

  /** The shared lock for one more connection: the realm's, taken for the first, or taken anew where the log's readers have let it go. */
  #join (): boolean {
    if (this.#logged ? this.#holding : this.#shared.size > 0) return !this.#lost
    return this.#share()
  }

  /** The realm's shared lock, for a realm that holds nothing. */
  #share (): boolean {
    this.#lost = false
    const shared = this.#folder.share()
    if (shared === false) return false
    if (shared.moved && onWindows()) this.#passing = true
    try {
      // Held since before the file took this name: the new one is opened.
      if (shared.replaced && this.file.most === undefined) this.#reopen()
      if (shared.changed) {
        // A database read whole is read again: it was read before this lock.
        if (this.file.most !== undefined) this.#reopen()
        this.file.forget()
        this.#events.changed(this.path)
      }
      if (this.#logged && (shared.changed || shared.replaced)) this.#remake(shared.replaced)
    } catch (error) {
      this.#folder.forget()
      throw error
    }
    return true
  }

  /** Another thread may have replaced the file by renaming over it: the handle is opened again. A file since removed keeps the old one. */
  #reopen (): void {
    let raw: SqliteFile
    try {
      raw = this.#files.open(this.path, this.#writable ? 'readwrite' : 'read')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return
      throw error
    }
    this.#open?.close()
    this.#open = raw
  }

  /** A page that holds the database whole commits by renaming a new file over it: a thread's open handle is then on the old one. */
  #announce (): void {
    if (this.#open?.replacing?.() === true) this.#folder.replaced()
  }

  /** Tells the other realms this file is about to be replaced, under this realm's EXCLUSIVE lock. */
  replaced (): void {
    this.#folder.replaced()
  }

  close (): void {
    this.#wanted?.close()
    try {
      this.file.close()
    } finally {
      try { this.#folder.leave() } catch { /* the file calls are gone with the thread's bridge */ }
    }
  }
}
