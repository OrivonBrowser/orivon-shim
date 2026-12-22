// One database file of the realm: the single buffered handle every connection
// to it shares, SQLite's lock states between those connections, and the lock
// folder (lock-folder.ts) that stands for all of them towards other realms.

import { bufferedFile, type BufferedFile } from './buffered-file.js'
import type { SqliteFile, SqliteFiles, SqliteOpenMode } from './files.js'
import { carriedOutBefore } from '../worker/call-deadline.js'
import { FolderLock, takenOver } from './lock-folder.js'

export const LOCK_NONE = 0
export const LOCK_SHARED = 1
export const LOCK_RESERVED = 2
export const LOCK_PENDING = 3
export const LOCK_EXCLUSIVE = 4

/** A connection's hold on a database file: `level` is SQLite's lock state for it. */
export interface Connection { level: number }

export interface DatabaseFileEvents {
  /** A realm that writes has held the lock since this one last did: what is remembered of the files is stale. */
  readonly changed: (path: string) => void
  /** Bytes are about to reach the file: what must be on disk first (its journal) is written out. */
  readonly beforeWrite: (path: string) => void
  /** Other realms may use the database's log from now on: the index this one kept of it is stale. */
  readonly sharedAgain: (database: DatabaseFile) => void
}

export class DatabaseFile {
  readonly path: string
  readonly file: BufferedFile
  connections = 0
  readonly #files: SqliteFiles
  #raw: SqliteFile
  #writable: boolean
  readonly #folder: FolderLock
  readonly #shared = new Set<Connection>()
  #reserved: Connection | undefined
  #pending: Connection | undefined
  #exclusive: Connection | undefined
  #lost = false
  /** This realm keeps every other out for as long as it uses a write-ahead log: the log's index is its own memory. */
  #alone = false
  readonly #events: DatabaseFileEvents

  constructor (path: string, files: SqliteFiles, mode: SqliteOpenMode, events: DatabaseFileEvents) {
    this.path = path
    this.#files = files
    this.#events = events
    this.#raw = files.open(path, mode)
    this.#writable = mode !== 'read'
    this.#folder = new FolderLock(files, path)
    if (this.#raw.make !== undefined) this.#folder.asWriter(() => { this.#raw.make?.() })
    const raw = (): SqliteFile => this.#raw
    this.file = bufferedFile({
      get most () { return raw().most },
      read: (position, length) => this.#asked(() => this.#raw.read(position, length)),
      // The journal is waited for first, and that can be long: the lock is looked at again after it.
      write: (position, data) => { this.verify(); this.#events.beforeWrite(path); this.held(() => { this.#raw.write(position, data) }) },
      size: () => this.#asked(() => this.#raw.size()),
      truncate: (length) => { this.verify(); this.#events.beforeWrite(path); this.held(() => { this.#raw.truncate(length) }) },
      sync: () => { this.held(() => { this.#announce(); this.#raw.sync() }) },
      close: () => { this.#raw.close() },
      commit: () => { this.held(() => { this.#announce(); this.#raw.commit?.() }) },
      forget: () => { this.#raw.forget?.() }
    })
  }

  /** One more connection. One that writes to a file only read so far opens the handle again, for writing. */
  join (mode: SqliteOpenMode): void {
    if (mode !== 'read' && !this.#writable) {
      const raw = this.#files.open(this.path, mode)
      this.#raw.close()
      this.#raw = raw
      this.#writable = true
    }
    this.connections++
  }

  /** Throws once the lock was taken from this realm: nothing this realm holds in memory may reach the file. */
  verify (): void {
    if (!this.#lost && this.#shared.size > 0 && !this.#folder.verify()) this.#lost = true
    if (this.#lost) throw takenOver()
  }

  /** What `call` reads of the database: looked at only if the lock was still this realm's once it was answered, which can be long after it was asked. */
  #asked<T> (call: () => T): T {
    this.verify()
    const found = call()
    this.verify()
    return found
  }

  /** Runs `call`, which changes the database, its journal or its log, under the lock: not at all once the lock was taken, and refused where it would be carried out after it could have been. */
  held<T> (call: () => T): T {
    this.verify()
    return this.#shared.size === 0 ? call() : carriedOutBefore(this.#folder.deadline, call)
  }

  /** Keeps every other realm out until `shareAgain`, for a connection that holds the shared lock; false is SQLITE_BUSY. */
  keepAlone (): boolean {
    if (this.#alone) return true
    const writer = this.#writer()
    if (writer === undefined && !this.#folder.reserve(true)) return false
    this.#alone = this.#folder.exclude()
    if (!this.#alone && writer === undefined) this.#folder.unreserve()
    return this.#alone
  }

  shareAgain (): void {
    if (!this.#alone) return
    this.#alone = false
    this.#events.sharedAgain(this)
    if (this.#writer() === undefined) this.#folder.unreserve()
  }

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
      if ((this.#pending ?? this.#exclusive) !== undefined || !this.#share()) return false
      this.#shared.add(connection)
      connection.level = LOCK_SHARED
    }
    if (level === LOCK_SHARED) return true
    // What this connection read is what it is about to write from.
    this.verify()
    const writer = this.#writer()
    if (writer !== undefined && writer !== connection) return false
    // The first step above SHARED takes the writers' mutex for the realm.
    if (writer === undefined && !this.#alone) {
      if (!this.#folder.reserve(level === LOCK_RESERVED)) return false
      // Without RESERVED it is to play back a journal, looked for again now: the writer it was seen beside may have ended it since.
      if (level !== LOCK_RESERVED) this.#events.changed(this.path)
    }
    if (level === LOCK_RESERVED) {
      this.#reserved = connection
      connection.level = LOCK_RESERVED
      return true
    }
    this.#pending = connection
    connection.level = LOCK_PENDING
    const alone = this.#alone || this.#folder.exclude()
    if (!alone || this.#shared.size > 1) return false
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
      if (wrote && !this.#alone) this.#folder.unreserve()
    } finally {
      if (this.#shared.size === 0) {
        this.shareAgain()
        this.#folder.unshare()
      }
    }
  }

  /** The realm's shared lock, taken for its first connection. */
  #share (): boolean {
    if (this.#shared.size > 0) return !this.#lost
    this.#lost = false
    const shared = this.#folder.share()
    if (shared === false) return false
    try {
      // Held since before the file took this name: the new one is opened.
      if (shared.replaced && this.file.most === undefined) this.#reopen()
      if (shared.changed) {
        // A database read whole is read again: it was read before this lock.
        if (this.file.most !== undefined) this.#reopen()
        this.file.forget()
        this.#events.changed(this.path)
      }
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
    this.#raw.close()
    this.#raw = raw
  }

  /** A page that holds the database whole commits by renaming a new file over it: a thread's open handle is then on the old one. */
  #announce (): void {
    if (this.#raw.replacing?.() === true) this.#folder.replaced()
  }

  /** Tells the other realms this file is about to be replaced, under this realm's EXCLUSIVE lock. */
  replaced (): void {
    this.#folder.replaced()
  }

  close (): void {
    try {
      this.file.close()
    } finally {
      try { this.#folder.leave() } catch { /* the file calls are gone with the thread's bridge */ }
    }
  }
}
