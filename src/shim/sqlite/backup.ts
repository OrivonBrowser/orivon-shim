// `node:sqlite`'s `backup(sourceDb, path, options)`: a copy of a database written to a file of the app's files.
// The engine has no online backup API, so the copy is the one `better-sqlite3`'s adapter makes (backup-copy.ts):
// README.md, Design notes says what that changes.

import { codedError } from '../node-errors.js'
import { directoryOf, heldAs, notADatabase, replaceWithCopy, schemaIdentifier, writeCopy } from './backup-copy.js'
import { DatabaseSync } from './database.js'
import { sqliteEngine } from './engine.js'
import { invalidArgType, invalidState, sqliteError } from './errors.js'
import { orivonSqliteFiles } from './files.js'

const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1

interface Progress {
  readonly totalPages: number
  readonly remainingPages: number
}

interface Request {
  readonly destination: string
  /** The database of `sourceDb` to copy. */
  readonly source: string
  /** The database of the destination to copy into: only `main` is a file. */
  readonly target: string
  readonly progress: ((info: Progress) => unknown) | undefined
}

const isObject = (value: unknown): value is Record<string, unknown> => (typeof value === 'object' && value !== null) || typeof value === 'function'

/** The destination as a path: a string, the bytes of one, or a `file:` URL, as the constructor of `DatabaseSync` takes it. */
function pathOf (path: unknown): string {
  if (path instanceof URL) {
    if (path.protocol !== 'file:') throw codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file:')
    return decodeURIComponent(path.pathname)
  }
  const text = path instanceof Uint8Array ? new TextDecoder().decode(path) : path
  if (typeof text !== 'string' || text.includes('\0')) {
    throw invalidArgType('The "path" argument must be a string, Uint8Array, or URL without null bytes.')
  }
  return text
}

function optionalString (options: Record<string, unknown>, name: string, fallback: string): string {
  const value = options[name]
  if (value === undefined) return fallback
  if (typeof value !== 'string') throw invalidArgType(`The "options.${name}" argument must be a string.`)
  return value
}

/** `backup`'s arguments as Node checks them, in Node's order, so the first bad one is the error. */
function checked (sourceDb: unknown, path: unknown, rest: readonly unknown[]): { readonly database: DatabaseSync, readonly request: Request } {
  if (!isObject(sourceDb)) throw invalidArgType('The "sourceDb" argument must be an object.')
  if (!(sourceDb instanceof DatabaseSync)) throw invalidArgType('The "sourceDb" argument must be an instance of DatabaseSync.')
  if (!sourceDb.isOpen) throw invalidState('database is not open')
  const destination = pathOf(path)
  let source = 'main'
  let target = 'main'
  let progress: unknown
  if (rest.length > 0) {
    const options = rest[0]
    if (!isObject(options)) throw invalidArgType('The "options" argument must be an object.')
    const rate = options.rate
    if (rate !== undefined && !(typeof rate === 'number' && Number.isInteger(rate) && rate >= INT32_MIN && rate <= INT32_MAX)) {
      throw invalidArgType('The "options.rate" argument must be an integer.')
    }
    source = optionalString(options, 'source', source)
    target = optionalString(options, 'target', target)
    progress = options.progress
    if (progress !== undefined && typeof progress !== 'function') throw invalidArgType('The "options.progress" argument must be a function.')
  }
  return { database: sourceDb, request: { destination, source, target, progress: progress as Request['progress'] } }
}

/** The one row a `PRAGMA` of `schema` answers, as a number. */
function pragma (database: DatabaseSync, schema: string, name: string): number {
  return Number((database.prepare(`PRAGMA ${schemaIdentifier(schema)}.${name}`).get() as Record<string, number | bigint>)[name])
}

async function copyDatabase (database: DatabaseSync, request: Request): Promise<number> {
  const sqlite3 = sqliteEngine()
  const { destination, source, target } = request
  // `:memory:` and the empty name are databases that vanish when the copy is done, and so is the `temp` schema of any file.
  const targetName = target.toLowerCase()
  const kept = destination !== '' && destination !== ':memory:' && targetName !== 'temp'
  const files = kept ? orivonSqliteFiles() : undefined
  const directory = directoryOf(destination)
  if (files !== undefined && directory !== '' && !files.exists(directory)) {
    throw Object.assign(sqliteError(sqlite3, 0, 'unable to open database file'), { errcode: sqlite3.capi.SQLITE_CANTOPEN, errstr: sqlite3.capi.sqlite3_errstr(sqlite3.capi.SQLITE_CANTOPEN) })
  }
  if (targetName !== 'main' && targetName !== 'temp') throw sqliteError(sqlite3, 0, `unknown database ${target}`)
  // Asked before anything is written, so a source that does not exist leaves no file. Node words it as the backup's own failure.
  // Database names are not case sensitive.
  const known = (database.prepare('PRAGMA database_list').all() as Array<{ name: string }>).some(({ name }) => name.toLowerCase() === source.toLowerCase())
  if (!known && source.toLowerCase() !== 'temp') throw sqliteError(sqlite3, 0, `unknown database ${source}`)
  const sourcePages = pragma(database, source, 'page_count')
  const held = files === undefined ? undefined : heldAs(files, destination)
  if (held === 'log') throw notADatabase(sqlite3)
  if (held === 'database') throw sqliteError(sqlite3, 0, 'cannot back up over a database this connection has open')
  if (database.isTransaction) throw sqliteError(sqlite3, 0, 'cannot back up a database from within a transaction')
  const done = (pages: number): void => { if (request.progress !== undefined) Reflect.apply(request.progress, null, [{ totalPages: pages, remainingPages: 0 } satisfies Progress]) }
  if (files === undefined) {
    done(sourcePages)
    return sourcePages
  }
  const pageSize = pragma(database, source, 'page_size')
  let pages = sourcePages
  replaceWithCopy(files, destination, (copy) => {
    writeCopy(files, database, source, copy)
    pages = Math.ceil(files.size(copy) / pageSize)
  }, () => { done(pages) })
  return pages
}

/**
 * Copies the database `options.source` (`'main'`) of `sourceDb` into the file `path` and answers the number of pages
 * written. Arguments are checked at the call and throw; a failure of the copy rejects. It differs from Node's in what
 * README.md, Design notes says: the copy is made at once and compacted, so `progress` is called once, with the totals
 * and no pages remaining.
 */
export function backup (sourceDb: unknown, path: unknown, ...rest: [options?: unknown]): Promise<number> {
  const { database, request } = checked(sourceDb, path, rest)
  return copyDatabase(database, request)
}
