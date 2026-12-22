// `better-sqlite3`'s `Database#backup`, as a copy written to a file beside the
// destination and renamed over it (README.md, Design notes says why).

import { directoryOf, heldAs, notADatabase, replaceWithCopy, schemaIdentifier, writeCopy } from './backup-copy.js'
import type { DatabaseSync } from './database.js'
import { sqliteEngine } from './engine.js'
import { orivonSqliteFiles } from './files.js'
import { guarded, notOpen, SqliteError, translate } from './better-sqlite3-errors.js'

export interface BackupInfo {
  readonly totalPages: number
  readonly remainingPages: number
}

interface Checked {
  readonly destination: string
  readonly attached: string
  readonly progress: ((info: BackupInfo) => unknown) | null
}

/** The arguments of `backup(destination, options)` as `better-sqlite3` checks them, with its messages. */
function checked (destination: unknown, options: unknown): Checked {
  if (typeof destination !== 'string') throw new TypeError('Expected first argument to be a string')
  if (options !== undefined && options !== null && typeof options !== 'object') throw new TypeError('Expected second argument to be an options object')
  const settings = (options ?? {}) as { attached?: unknown, progress?: unknown }
  const attached = 'attached' in settings ? settings.attached : 'main'
  const progress = 'progress' in settings ? settings.progress : null
  const path = destination.trim()
  if (path === '') throw new TypeError('Backup filename cannot be an empty string')
  if (path === ':memory:') throw new TypeError('Invalid backup filename ":memory:"')
  if (path.includes('\0')) throw new TypeError('Backup filename cannot contain a null byte')
  if (typeof attached !== 'string') throw new TypeError('Expected the "attached" option to be a string')
  if (attached === '') throw new TypeError('The "attached" option cannot be an empty string')
  if (progress !== null && progress !== undefined && typeof progress !== 'function') throw new TypeError('Expected the "progress" option to be a function')
  return { destination: path, attached, progress: (progress ?? null) as Checked['progress'] }
}

/**
 * A copy of the committed database `attached` of `source`, written to `destination` in one step: a file
 * beside it receives the copy and replaces `destination`, so a failure leaves `destination` as it was.
 * It resolves after the copy is in place, with the page counts `better-sqlite3` reports.
 */
export async function backupDatabase (source: DatabaseSync, destination: unknown, options: unknown): Promise<BackupInfo> {
  const request = checked(destination, options)
  const files = orivonSqliteFiles()
  const directory = directoryOf(request.destination)
  if (directory !== '' && !files.exists(directory)) throw new TypeError('Cannot save backup because the directory does not exist')
  if (!source.isOpen) throw notOpen()
  const held = heldAs(files, request.destination)
  if (held === 'log') throw translate(notADatabase(sqliteEngine()))
  if (held === 'database') throw new TypeError('Cannot save backup over a database this connection has open')
  if (source.isTransaction) throw new SqliteError('cannot back up a database from within a transaction', 'SQLITE_ERROR')
  // Asked first, so an attached database that does not exist is reported by the engine before anything is written.
  const totalPages = guarded(() => Number((source.prepare(`PRAGMA ${schemaIdentifier(request.attached)}.page_count`).get() as { page_count: number }).page_count))
  const info = { totalPages, remainingPages: 0 }
  guarded(() => {
    replaceWithCopy(files, request.destination, (copy) => { writeCopy(files, source, request.attached, copy) }, () => request.progress?.(info))
  })
  return info
}
