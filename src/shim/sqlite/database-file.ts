// One database file of the realm: the single buffered handle every connection
// to it shares, SQLite's lock states between those connections, and the lock
// folder (lock-folder.ts) that stands for all of them towards other realms.

import { bufferedFile, type BufferedFile } from './buffered-file.js'
import type { SqliteFile, SqliteFiles, SqliteOpenMode } from './files.js'
import { FolderLock } from './lock-folder.js'
import { busyHandler, lockTiming } from './lock-timing.js'

export const LOCK_NONE = 0
export const LOCK_SHARED = 1
export const LOCK_RESERVED = 2
export const LOCK_PENDING = 3
export const LOCK_EXCLUSIVE = 4

/** A connection's hold on a database file: `level` is SQLite's lock state for it. */
export interface Connection { level: number }

export interface DatabaseFileEvents {
  /** The folder was just taken: another realm may have written since the file was last looked at. */
  readonly acquired: (path: string) => void
  /** Bytes are about to reach the file: what must be on disk first (its journal) is written out. */
  readonly beforeWrite: (path: string) => void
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
  #parked: ReturnType<typeof setTimeout> | undefined
  readonly #events: DatabaseFileEvents

  constructor (path: string, files: SqliteFiles, mode: SqliteOpenMode, events: DatabaseFileEvents) {
    this.path = path
    this.#files = files
    this.#events = events
    this.#raw = files.open(path, mode)
    this.#writable = mode !== 'read'
    this.#folder = new FolderLock(files, path)
    const raw = (): SqliteFile => this.#raw
    this.file = bufferedFile({
      get most () { return raw().most },
      read: (position, length) => { this.verify(); return this.#raw.read(position, length) },
      write: (position, data) => { this.verify(); this.#events.beforeWrite(path); this.#raw.write(position, data) },
      size: () => { this.verify(); return this.#raw.size() },
      truncate: (length) => { this.verify(); this.#events.beforeWrite(path); this.#raw.truncate(length) },
      sync: () => { this.verify(); this.#raw.sync() },
      close: () => { this.#raw.close() },
      commit: () => { this.verify(); this.#raw.commit?.() },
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
    if (this.#lost) throw new Error('the database lock was taken over: this thread was silent for too long while holding it')
  }

  get reserved (): boolean {
    return this.#reserved !== undefined || this.#pending !== undefined || this.#exclusive !== undefined
  }

  /** Raises `connection` to `level`; false is SQLITE_BUSY. A refused EXCLUSIVE keeps PENDING, as SQLite's own VFS does. */
  lock (connection: Connection, level: number): boolean {
    const retry = busyHandler.slept
    busyHandler.slept = false
    if (connection.level >= level) return true
    if (connection.level === LOCK_NONE) {
      if ((this.#pending ?? this.#exclusive) !== undefined || !this.#hold(retry)) return false
      this.#shared.add(connection)
      connection.level = LOCK_SHARED
    }
    if (level === LOCK_SHARED) return true
    const other = (holder: Connection | undefined): boolean => holder !== undefined && holder !== connection
    if (other(this.#reserved) || other(this.#pending) || other(this.#exclusive)) return false
    if (level === LOCK_RESERVED) {
      this.#reserved = connection
      connection.level = LOCK_RESERVED
      return true
    }
    this.#pending = connection
    connection.level = LOCK_PENDING
    if (this.#shared.size > 1) return false
    this.#exclusive = connection
    connection.level = LOCK_EXCLUSIVE
    return true
  }

  unlock (connection: Connection, level: number): void {
    if (connection.level <= level) return
    if (this.#reserved === connection) this.#reserved = undefined
    if (this.#pending === connection) this.#pending = undefined
    if (this.#exclusive === connection) this.#exclusive = undefined
    connection.level = level
    if (level === LOCK_NONE && this.#shared.delete(connection) && this.#shared.size === 0) this.#park()
  }

  /** The realm holds the folder, taking it or taking it back from a park. */
  #hold (retry: boolean): boolean {
    if (this.#shared.size > 0) return !this.#lost
    clearTimeout(this.#parked)
    this.#lost = false
    if (this.#folder.held) {
      if (this.#folder.wanted()) this.#folder.yield()
      else if (this.#folder.verify()) return true
    }
    if (!this.#folder.acquire(retry)) return false
    this.#reopen()
    this.file.forget()
    this.#events.acquired(this.path)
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

  /** Keeps the folder a moment, so the next statement costs no file call, and lets go when the thread is idle. */
  #park (): void {
    if (!this.#folder.held) return
    if (this.#lost) { this.release(); return }
    this.#parked = setTimeout(() => { this.release() }, lockTiming.parkMs)
  }

  release (): void {
    clearTimeout(this.#parked)
    try { this.#folder.release() } catch { /* the file calls are gone with the thread's bridge */ }
  }

  close (): void {
    try {
      this.file.close()
    } finally {
      this.release()
    }
  }
}
