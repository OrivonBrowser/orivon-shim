// The copy both `backup` entry points make (`backup` of `node:sqlite` in backup.ts, `better-sqlite3`'s in
// better-sqlite3-backup.ts), because the engine has no online backup API: a file beside the destination
// receives the copy and is renamed over it, so a failure leaves the destination as it was and a reader never sees
// half a file. README.md, Design notes says why a copy of this kind and what it differs in.

import { DatabaseSync, exportDatabase, heldDatabaseFiles } from './database.js'
import type { Sqlite3 } from './engine.js'
import { sqliteError, type SqliteError } from './errors.js'
import type { SqliteFiles } from './files.js'
import { announceReplacedFile, forgetDatabaseFile } from './vfs.js'

/** The directory part of `path`, empty when there is none. */
export function directoryOf (path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : slash === 0 ? '/' : path.slice(0, slash)
}

function randomName (): string {
  return [...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** `name` as an SQL identifier. */
export const schemaIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`

/**
 * How `destination` is held, when it is: `database` for a file any connection of this engine has open (the main
 * database or an attached one) or the journal of one, which a copy over it would overwrite in use; `log` for the
 * `-wal` or `-shm` of one, which holds commits the database file does not yet.
 */
export function heldAs (files: SqliteFiles, destination: string): 'database' | 'log' | undefined {
  let held: 'log' | undefined
  for (const file of heldDatabaseFiles()) {
    if (files.isSameFile(file, destination) || files.isSameFile(`${file}-journal`, destination)) return 'database'
    if (files.isSameFile(`${file}-wal`, destination) || files.isSameFile(`${file}-shm`, destination)) held = 'log'
  }
  return held
}

/** The error SQLite gives for bytes that are not a database, which is what a copy over a log is to it. */
export function notADatabase (sqlite3: Sqlite3): SqliteError {
  const { capi } = sqlite3
  return Object.assign(sqliteError(sqlite3, 0, 'file is not a database'), { errcode: capi.SQLITE_NOTADB, errstr: capi.sqlite3_errstr(capi.SQLITE_NOTADB) })
}

function removeIfPresent (files: SqliteFiles, path: string): void {
  if (files.exists(path)) files.remove(path)
}

/**
 * Leaves `destination` as a file the copy can replace whole. A file that is there is opened as a database through
 * the VFS and closed: SQLite plays back a hot journal, replays and checkpoints a log, and refuses bytes that are not a
 * database with its error 26, leaving the file untouched. Whatever log or journal is still beside the file, or beside
 * where one was, belongs to the database the copy replaces and would otherwise be replayed onto the copy.
 */
export function settleDestination (files: SqliteFiles, destination: string): void {
  if (files.exists(destination)) {
    const database = new DatabaseSync(destination)
    try {
      database.prepare('SELECT count(*) FROM sqlite_schema').get()
    } catch (error) {
      try { database.close() } catch { /* the failure that matters is the one thrown */ }
      throw error
    }
    database.close()
  }
  removeIfPresent(files, `${destination}-wal`)
  removeIfPresent(files, `${destination}-journal`)
}

/** Writes the database `attached` of `source` to `copy`: `VACUUM INTO` for a file, whose own VFS then writes it, and the engine's export for a database in memory, which that VFS does not serve. */
export function writeCopy (files: SqliteFiles, source: DatabaseSync, attached: string, copy: string): void {
  if (source.location(attached) !== null) {
    source.prepare(`VACUUM ${schemaIdentifier(attached)} INTO ?`).run(copy)
    return
  }
  const bytes = exportDatabase(source, attached)
  const file = files.open(copy, 'create-exclusive')
  try {
    file.write(0, bytes)
    file.sync()
  } finally {
    file.close()
  }
}

/** A copy written beside its destination and not yet in its place. */
export interface PendingCopy {
  /** Puts the copy in the destination's place. */
  replace (): void
  /** Removes the copy. */
  discard (): void
}

/**
 * Settles `destination` (a file that is not a database throws here, before anything is written), then has
 * `make(copy)` write the copy to a file beside it. When `make` throws, the copy is removed and `destination` is as it was.
 */
export function writeBeside (files: SqliteFiles, destination: string, make: (copy: string) => void): PendingCopy {
  settleDestination(files, destination)
  const copy = `${destination}.backup-${randomName()}`
  const discard = (): void => {
    try { files.remove(copy) } catch { /* the copy was never made, or is gone */ }
  }
  try {
    make(copy)
  } catch (error) {
    discard()
    throw error
  }
  return {
    replace: () => {
      // Under the destination's exclusive lock: a reader in another thread is waited for by the caller, and every
      // thread that has the file open sees that it changed and opens the new one.
      const guard = files.exists(destination) ? new DatabaseSync(destination) : undefined
      try {
        guard?.exec('BEGIN EXCLUSIVE')
        files.rename(copy, destination)
        announceReplacedFile(destination)
        forgetDatabaseFile(destination)
      } finally {
        guard?.close()
      }
    },
    discard
  }
}

/**
 * Makes `destination` the file `make` writes: `make(copy)` writes a file beside it, `beforeReplace` runs once that
 * file is complete, and the file replaces `destination`. When any of the three throws, the copy is removed
 * and `destination` is as it was.
 */
export function replaceWithCopy (files: SqliteFiles, destination: string, make: (copy: string) => void, beforeReplace: () => void): void {
  const pending = writeBeside(files, destination, make)
  try {
    beforeReplace()
    pending.replace()
  } catch (error) {
    pending.discard()
    throw error
  }
}
