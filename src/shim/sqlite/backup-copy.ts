// The copy both `backup` entry points make (`backup` of `node:sqlite` in backup.ts, `better-sqlite3`'s in
// better-sqlite3-backup.ts), because the engine has no online backup API: a file beside the destination
// receives the copy and is renamed over it, so a failure leaves the destination as it was and a reader never sees
// half a file. README.md, Design notes says why a copy of this kind and what it differs in.

import { exportDatabase, type DatabaseSync } from './database.js'
import type { SqliteFiles } from './files.js'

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

/** Whether `destination` is a file this connection has open (the main database or an attached one), or the journal of one: a copy over it would overwrite a file in use. */
export function holdsFile (files: SqliteFiles, source: DatabaseSync, destination: string): boolean {
  for (const { file } of source.prepare('PRAGMA database_list').all() as Array<{ file: string }>) {
    if (file === '') continue
    if (files.isSameFile(file, destination) || files.isSameFile(`${file}-journal`, destination)) return true
  }
  return false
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

/**
 * Makes `destination` the file `make` writes: `make(copy)` writes a file beside it, `beforeReplace` runs once that
 * file is complete, and the file replaces `destination`. When any of the three throws, the copy is removed
 * and `destination` is as it was.
 */
export function replaceWithCopy (files: SqliteFiles, destination: string, make: (copy: string) => void, beforeReplace: () => void): void {
  const copy = `${destination}.backup-${randomName()}`
  try {
    make(copy)
    beforeReplace()
    files.rename(copy, destination)
  } catch (error) {
    try { files.remove(copy) } catch { /* the copy was never made, or is gone */ }
    throw error
  }
}
