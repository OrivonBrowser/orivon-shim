// A SQLite VFS over the app's files (files.ts), registered through the
// package's JavaScript VFS interface. The connections to one database share
// its handle, its locks and its write-ahead log's index (database-file.ts);
// every other file (a journal, a log, a temporary file) is one opening's own.
// The rollback journal, or the write-ahead log, is a real file beside the
// database, so a commit is durable and only the pages a transaction changed
// are written. The index is shared memory in the engine's heap, not a file.

import { bufferedFile, type BufferedFile } from './buffered-file.js'
import { DatabaseFile, LOCK_SHARED, type Connection } from './database-file.js'
import { orivonSqliteFiles, type SqliteFile, type SqliteOpenMode } from './files.js'
import { pauseForLock } from './lock-timing.js'
import { NameHeld } from './name-wanted.js'
import { isPassing } from './unanswered.js'
import type { Sqlite3 } from './engine.js'
import { SLOT_CHECKPOINT, SLOT_READ, SLOT_RECOVER, SLOT_WRITE, WalIndex, emptyIndex, logCounts, saysEmpty, voidIndex } from './wal-index.js'

export const ORIVON_VFS_NAME = 'orivon-fs'

const SECTOR_SIZE = 4096
const MAX_PATHNAME = 1024
/** `sqlite3_open_v2`'s flag for the file that holds a database, the only kind SQLite locks. */
const OPEN_MAIN_DB = 0x100
const SQLITE_BUSY = 5
/** The first byte of the codes a failed file call gives. */
export const SQLITE_IOERR = 10
export const SQLITE_CANTOPEN = 14
const SQLITE_FULL = 13
const SQLITE_IOERR_LOCK = 10 | (15 << 8)
const SQLITE_IOERR_UNLOCK = 10 | (8 << 8)
const FCNTL_COMMIT_PHASETWO = 22
const SHM_UNLOCK = 1
const SHM_EXCLUSIVE = 8
const WAL_HEADER_BYTES = 32
const WAL_FRAME_HEADER_BYTES = 24
/**
 * The frames after which a log that other realms have open is copied into its database and emptied: each of them reads the
 * whole log again after a commit that is not its own.
 */
const SHARED_LOG_FRAMES = 32
/** What is read of a log at once when its index is made again. */
const READ_AHEAD_BYTES = 256 * 1024
/** The journal header's fields: the bytes SQLite rewrites at offset 0 to mark records valid or, in exclusive mode, the journal finished. */
const JOURNAL_HEADER_FIELDS = 28

interface OpenFile {
  readonly file: BufferedFile
  readonly path: string
  readonly deleteOnClose: boolean
  /** Set for a database: the file its connections share, and this one's lock on it. */
  readonly database: DatabaseFile | undefined
  /** Set for a log: its database. */
  readonly log: DatabaseFile | undefined
  readonly connection: Connection
  /** Set for a log that can be written: opens its file again by its path. */
  readonly reopen: (() => void) | undefined
}

/** The databases whose log is to be copied and emptied once the statement that wrote it is over. */
const crowded = new Set<DatabaseFile>()
/** How long each database's log was when it could not be emptied: not tried again before it is twice as long. */
const triedAt = new WeakMap<DatabaseFile, number>()

/** Whether a log waits for `PRAGMA wal_checkpoint` on a connection between two of its statements; asked for once. */
export function takeCrowdedLogs (): boolean {
  const found = crowded.size > 0
  crowded.clear()
  return found
}

/** The database files open in this realm, by `identity`. One module instance serves one realm. */
const databases = new Map<string, DatabaseFile>()

/** Why the last call failed where it was the shim that refused it by name: SQLite would say "unable to open" or "disk I/O error". */
let refusal: Error | undefined

export function takeRefusal (): Error | undefined {
  const taken = refusal
  refusal = undefined
  return taken
}

/** The error of the file call that failed last, whose words SQLite does not pass on. */
let failure: unknown

/** `error`, with what the file call behind it said as its `cause`: not Node's, which has no more to say, but "disk I/O error" alone names neither the file nor the call. */
export function withFailure<T extends { errcode?: number }> (error: T): T {
  const cause = failure
  failure = undefined
  if (cause !== undefined && [SQLITE_IOERR, SQLITE_CANTOPEN].includes((error.errcode ?? 0) & 0xff)) Object.defineProperty(error, 'cause', { value: cause, configurable: true, writable: true })
  return error
}

/** For a caller that replaced the file at `path` while a connection of this realm holds EXCLUSIVE on it. */
export function announceReplacedFile (path: string): void {
  databases.get(orivonSqliteFiles().identity(path))?.replaced()
}

/** For a caller that replaces a database file behind the VFS: connections open now keep the old one, later ones open the new one. */
export function forgetDatabaseFile (path: string): void {
  databases.delete(orivonSqliteFiles().identity(path))
}

const installed = new WeakSet<object>()

/** `file`, whose place another opening of its path can take. */
function againByPath (file: SqliteFile): { readonly file: SqliteFile, replace (next: SqliteFile): void } {
  let current = file
  return {
    file: {
      read: (position, length) => current.read(position, length),
      write: (position, data) => { current.write(position, data) },
      size: () => current.size(),
      truncate: (length) => { current.truncate(length) },
      sync: () => { current.sync() },
      close: () => { current.close() },
      commit: () => { current.commit?.() },
      forget: () => { current.forget?.() },
      most: file.most
    },
    replace: (next) => {
      current.close()
      current = next
    }
  }
}

/** Counts the times a log is read to make its index again, and is 0 between them. */
interface Making { now: number, count: number }

/**
 * `file` read many frames at once while its index is made again, when SQLite reads all of it, a frame at a time. Nothing
 * is kept after that: another connection's writes go through another opening of the file.
 */
function readAhead (file: SqliteFile, making: Making): SqliteFile {
  let of = 0
  let from = 0
  let ahead = new Uint8Array(0)
  return {
    ...file,
    read: (position, length) => {
      if (making.now === 0) { ahead = new Uint8Array(0); return file.read(position, length) }
      if (of !== making.now || position < from || position + length > from + ahead.length) {
        ahead = file.read(position, Math.max(length, READ_AHEAD_BYTES)) as Uint8Array<ArrayBuffer>
        ;[of, from] = [making.now, position]
      }
      return ahead.subarray(position - from, position - from + length)
    }
  }
}

/** Registers the VFS on `sqlite3` once. A database file opens through it by name. */
export function installOrivonVfs (sqlite3: Sqlite3): void {
  if (installed.has(sqlite3)) return
  installed.add(sqlite3)
  const { capi, wasm } = sqlite3
  const open = new Map<number, OpenFile>()
  let lastError = ''
  // What a path is known to be while some file of this VFS is open: SQLite asks after a journal and a WAL before every read transaction.
  const accessed = new Map<string, boolean>()

  const isJournalOf = (path: string, database: string): boolean => path.endsWith('-journal') && orivonSqliteFiles().identity(path) === `${database}-journal`
  /** The open database whose journal or log is at `path`: only the holder of its lock may change them. */
  const ownerOf = (path: string): DatabaseFile | undefined => {
    const suffix = /-(?:journal|wal)$/.exec(path)?.[0]
    return suffix === undefined || databases.size === 0 ? undefined : databases.get(orivonSqliteFiles().identity(path.slice(0, -suffix.length)))
  }
  const underLockOf = (owner: DatabaseFile, file: SqliteFile): SqliteFile => ({
    ...file,
    // A log is read under the realm's shared lock, which may have been taken from it by the time the bytes are here.
    read: (position, length) => owner.asked(() => file.read(position, length)),
    size: () => owner.asked(() => file.size()),
    write: (position, data) => { owner.held(() => { file.write(position, data) }) },
    truncate: (length) => { owner.held(() => { file.truncate(length) }) },
    sync: () => { owner.held(() => { file.sync() }) },
    ...(file.commit === undefined ? {} : { commit: () => { owner.held(() => { file.commit?.() }) } })
  })
  /**
   * A journal is about to be rewritten or, when `ends`, to stop protecting its database: the database's bytes are written
   * out first, and only by the lock's holder; when it ends they are also waited for, and a failure stops the commit.
   */
  const commitPoint = (path: string, ends: boolean): void => {
    if (!path.endsWith('-journal') || databases.size === 0) return
    const database = databases.get(orivonSqliteFiles().identity(path.slice(0, -'-journal'.length)))
    database?.verify()
    database?.file.flush()
    if (ends) database?.file.commit()
    // The wait can be long, and what follows removes or empties the journal: by then another's.
    database?.verify()
  }
  const events = {
    changed: (database: string): void => {
      for (const known of accessed.keys()) if (isJournalOf(known, database) || known.endsWith('-wal')) accessed.delete(known)
    },
    beforeWrite: (database: string): void => {
      for (const entry of open.values()) if (entry.database === undefined && isJournalOf(entry.path, database)) entry.file.commit()
    },
    logMoved: (database: DatabaseFile, replaced: boolean): boolean => {
      const log = logOf(database)
      if (replaced) log?.reopen?.()
      log?.file.forget()
      database.file.forget()
      const region = indexes.get(database)?.regions[0]
      if (region === undefined) return false
      const heap = wasm.heap8u()
      if (log === undefined || log.file.size() > 0) voidIndex(heap, region)
      else emptyIndex(heap, region)
      return true
    }
  }
  /** An open file of `database`'s log, one that can be written where there is one. */
  const logOf = (database: DatabaseFile): OpenFile | undefined => {
    const logs = [...open.values()].filter((entry) => entry.log === database)
    return logs.find((entry) => entry.reopen !== undefined) ?? logs[0]
  }
  /** The shared file of the database at `path`, opened when it is not, or when it was removed while connections held it. */
  const databaseAt = (path: string, mode: SqliteOpenMode): DatabaseFile => {
    const files = orivonSqliteFiles()
    const id = files.identity(path)
    let database = databases.get(id)
    if (database !== undefined && !files.exists(id)) database = undefined
    if (database === undefined) {
      database = new DatabaseFile(id, files, mode, events)
      databases.set(id, database)
    }
    database.join(mode)
    return database
  }

  const fail = (error: unknown, code: number): number => {
    lastError = error instanceof Error ? error.message : String(error)
    if (error instanceof NameHeld) return SQLITE_BUSY
    failure = error
    if ((error as { name?: unknown } | null)?.name === 'OrivonShimError') refusal = error as Error
    return (error as { code?: unknown } | null)?.code === 'ENOSPC' ? SQLITE_FULL : code
  }
  /** What a lock that could not be asked for answers (unanswered.ts). */
  const unlocked = (error: unknown): number => isPassing(error) ? SQLITE_BUSY : fail(error, SQLITE_IOERR_LOCK)
  const cString = (pointer: number): string => wasm.cstrToJs(pointer)
  /** The end of a commit: the database's bytes are waited for, or published. */
  const committed = (pFile: number): number => {
    try {
      const entry = open.get(pFile)
      if (entry?.database !== undefined) entry.database.file.commit()
      else entry?.file.flush()
      return 0
    } catch (error) {
      return fail(error, capi.SQLITE_IOERR_WRITE)
    }
  }
  /** Writes out a file's pending bytes; a failed write is a write error whichever call asked. */
  const flushed = (pFile: number): number => {
    try {
      open.get(pFile)?.file.flush()
      return 0
    } catch (error) {
      return fail(error, capi.SQLITE_IOERR_WRITE)
    }
  }

  // The write-ahead log's index is memory this realm's connections to one database share, the engine's own. Another realm has
  // its own, and the lock folder says when one has written what the others' do not know (database-file.ts).
  const indexes = new Map<DatabaseFile, WalIndex>()
  const indexOf = (database: DatabaseFile): WalIndex => {
    let index = indexes.get(database)
    if (index === undefined) indexes.set(database, index = new WalIndex())
    return index
  }
  const freeIndex = (database: DatabaseFile): void => {
    for (const region of indexes.get(database)?.regions ?? []) if (region !== undefined) wasm.dealloc(region)
    indexes.delete(database)
  }
  const dropIndex = (database: DatabaseFile): void => {
    freeIndex(database)
    crowded.delete(database)
    database.closeLog()
  }

  const making: Making = { now: 0, count: 0 }
  const madeAgain = (offset: number, count: number, exclusive: boolean): boolean => exclusive && offset <= SLOT_RECOVER && offset + count > SLOT_RECOVER
  /** The log files whose latest frame header marked a commit: the next write to each is that frame's page. */
  const commitFramePending = new Set<number>()
  /** Writes out every open file, the database's first: a commit or a checkpoint is done when what it wrote is in the files, however the connection locks. */
  const everyFileFlushed = (): number => {
    for (const pFile of open.keys()) {
      const pending = flushed(pFile)
      if (pending !== 0) return pending
    }
    return 0
  }
  /** Waits for what was written to the log and the database, where a write is not waited for: another realm reads them next. */
  const everyWriteIn = (database: DatabaseFile): void => {
    for (const entry of open.values()) if (entry.log === database) entry.file.commit()
    database.file.commit()
  }

  /** SQLite's lock on slots of the index, granted here among this realm's connections, and what it stands for towards the others. */
  const askRealms = (database: DatabaseFile, index: WalIndex, pFile: number, offset: number, count: number, exclusive: boolean): number => {
    if (!exclusive && offset >= SLOT_READ) {
      if (database.readLog(pFile)) return 0
      // SQLite tries a read mark again for ten seconds, whatever `timeout` says. With no index it asks to make one, and there a refusal is what `timeout` counts.
      if (index.regions[0] !== undefined) voidIndex(wasm.heap8u(), index.regions[0])
      return SQLITE_BUSY
    }
    if (!exclusive) return database.recoverLog() ? 0 : SQLITE_BUSY
    if (offset === SLOT_WRITE) {
      // With no transaction and no checkpoint it is taken to make the index again, and that is this realm's own.
      const own = !index.reads(pFile) && !index.owns(pFile, SLOT_CHECKPOINT)
      return (own ? database.recoverLog() : database.ownLog('write')) ? 0 : SQLITE_BUSY
    }
    if (offset === SLOT_CHECKPOINT && count === 1) return database.ownLog('checkpoint') ? 0 : SQLITE_BUSY
    // The first read mark, to copy the log into the database that its readers use; all the others, to write the log from its start.
    if (offset === SLOT_READ) return database.excludeFromLog() ? 0 : SQLITE_BUSY
    if (offset === SLOT_READ + 1 && count > 1) return restartLog(database, index, pFile) ? 0 : SQLITE_BUSY
    return 0
  }
  /**
   * Empties the file of a log that is all in the database. The index has to say so before anybody writes by it again, or the
   * next commit goes behind frames that are gone, where no other realm finds it: the caller writes it next, or SQLite does.
   * A call that failed may have been carried out, so the index is then made again from what there is.
   */
  const emptyFile = (index: WalIndex, log: OpenFile): void => {
    try {
      log.file.truncate(0)
      log.file.commit()
    } catch (error) {
      if (index.regions[0] !== undefined) voidIndex(wasm.heap8u(), index.regions[0])
      // Not a lock that is busy, whatever refused it: SQLite would go on by the index it has.
      throw new Error(`the log could not be emptied: ${String((error as Error | undefined)?.message ?? error)}`, { cause: error })
    }
  }
  /** Empties a log whose every frame its checkpointer copied into the database, where other realms would read all of it again. */
  const emptyLog = (database: DatabaseFile, index: WalIndex): void => {
    const region = index.regions[0]
    if (region === undefined || !database.logIsIdle || index.inUse) return
    const { frames, copied } = logCounts(wasm.heap8u(), region)
    const log = logOf(database)
    if (frames === 0 || copied !== frames || log?.reopen === undefined) return
    everyWriteIn(database)
    emptyFile(index, log)
    emptyIndex(wasm.heap8u(), region)
  }
  /**
   * Before the log is written from its start again, all of it being in the database: it is emptied while nobody reads it, and
   * readers are let in at once. Left for the writer to go over, it would keep them out for as long as its transaction takes.
   * A checkpoint asks the same only to wait for the readers, and none is let in before it ends: `truncate` empties the file
   * itself, and after `restart` SQLite's index still counts every frame.
   */
  const restartLog = (database: DatabaseFile, index: WalIndex, pFile: number): boolean => {
    if (!database.excludeFromLog()) return false
    if (index.owns(pFile, SLOT_CHECKPOINT)) return true
    try {
      const log = logOf(database)
      if (log?.reopen === undefined) return false
      everyWriteIn(database)
      emptyFile(index, log)
      return true
    } finally {
      database.admitToLog()
    }
  }
  /** After a commit: whether the log is long for one that other realms read. */
  const noteLength = (database: DatabaseFile, index: WalIndex): void => {
    const region = index.regions[0]
    if (region === undefined) return
    const { frames, copied } = logCounts(wasm.heap8u(), region)
    if (frames < SHARED_LOG_FRAMES || copied === frames) { triedAt.delete(database); return }
    if (frames < 2 * (triedAt.get(database) ?? 0)) return
    triedAt.set(database, frames)
    if (database.hasCompany()) crowded.add(database)
  }

  const ioMethods = new capi.sqlite3_io_methods()
  ioMethods.$iVersion = 2
  const methods = {
    xClose (pFile: number) {
      commitFramePending.delete(pFile)
      const entry = open.get(pFile)
      if (entry === undefined) return 0
      open.delete(pFile)
      try {
        const { database } = entry
        if (database === undefined) entry.file.close()
        else {
          try {
            entry.file.flush()
          } finally {
            indexes.get(database)?.release(pFile)
            database.unlock(entry.connection, 0)
            if (--database.connections === 0) {
              dropIndex(database)
              if (databases.get(database.path) === database) databases.delete(database.path)
              database.close()
            }
          }
        }
        if (entry.deleteOnClose) {
          orivonSqliteFiles().remove(entry.path)
          accessed.set(entry.path, false)
        }
        return 0
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_CLOSE)
      }
    },
    xRead (pFile: number, pDest: number, amount: number, offset: number | bigint) {
      const pending = flushed(pFile)
      if (pending !== 0) return pending
      try {
        const bytes = open.get(pFile)!.file.read(Number(offset), amount)
        const heap = wasm.heap8u()
        heap.set(bytes.subarray(0, amount), Number(pDest))
        if (bytes.length >= amount) return 0
        heap.fill(0, Number(pDest) + bytes.length, Number(pDest) + amount)
        return capi.SQLITE_IOERR_SHORT_READ
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_READ)
      }
    },
    xWrite (pFile: number, pSrc: number, amount: number, offset: number | bigint) {
      try {
        const entry = open.get(pFile)!
        const header = Number(offset) === 0 && amount <= JOURNAL_HEADER_FIELDS && entry.path.endsWith('-journal')
        const heap = wasm.heap8u()
        const bytes = heap.slice(Number(pSrc), Number(pSrc) + amount)
        // A header of zeros marks the journal finished: the commit of a connection that keeps the file.
        if (header) commitPoint(entry.path, bytes.every((byte) => byte === 0))
        entry.file.write(Number(offset), bytes)
        // A connection that keeps its lock ends a transaction by zeroing the journal header, after every signal a commit gives.
        if (header) entry.file.flush()
        if (entry.path.endsWith('-wal')) {
          // A frame is its header and then its page; a commit frame says the database's size in pages after it, and its page is the end of the commit.
          if (commitFramePending.delete(pFile)) {
            const pending = everyFileFlushed()
            if (pending === 0) entry.file.commit()
            return pending
          }
          if (amount === WAL_FRAME_HEADER_BYTES && Number(offset) >= WAL_HEADER_BYTES && new DataView(bytes.buffer, 4).getUint32(0) !== 0) commitFramePending.add(pFile)
        }
        return 0
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_WRITE)
      }
    },
    xTruncate (pFile: number, size: number | bigint) {
      const pending = flushed(pFile)
      if (pending !== 0) return pending
      try {
        commitPoint(open.get(pFile)!.path, true)
        open.get(pFile)!.file.truncate(Number(size))
        return 0
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_TRUNCATE)
      }
    },
    xSync (pFile: number) {
      const pending = flushed(pFile)
      if (pending !== 0) return pending
      try {
        open.get(pFile)!.file.sync()
        return 0
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_FSYNC)
      }
    },
    xFileSize (pFile: number, pSize: number) {
      const pending = flushed(pFile)
      if (pending !== 0) return pending
      try {
        const entry = open.get(pFile)!
        // Another connection appends to the log, so its size is asked each time.
        if (entry.path.endsWith('-wal')) entry.file.forget()
        wasm.poke64(pSize, BigInt(entry.file.size()))
        return 0
      } catch (error) {
        return fail(error, capi.SQLITE_IOERR_FSTAT)
      }
    },
    xLock (pFile: number, level: number) {
      const entry = open.get(pFile)
      if (entry?.database === undefined) return 0
      try {
        return entry.database.lock(entry.connection, level) ? 0 : SQLITE_BUSY
      } catch (error) {
        return unlocked(error)
      }
    },
    // SQLite unlocks when a transaction ends: the moment what it wrote must be in the file.
    xUnlock (pFile: number, level: number) {
      const entry = open.get(pFile)
      // Waited for, where a write is not: another realm reads the file from the moment the lock is let go.
      const written = level > LOCK_SHARED ? 0 : (entry?.connection.level ?? 0) > LOCK_SHARED ? committed(pFile) : flushed(pFile)
      try {
        entry?.database?.unlock(entry.connection, level)
      } catch (error) {
        return fail(error, SQLITE_IOERR_UNLOCK)
      }
      return written
    },
    xCheckReservedLock (pFile: number, pOut: number) {
      try {
        wasm.poke32(pOut, open.get(pFile)?.database?.reserved === true ? 1 : 0)
        return 0
      } catch (error) {
        return unlocked(error)
      }
    },
    // The end of a commit is also announced here, which is the only signal when the connection keeps its lock (exclusive mode).
    xFileControl: (pFile: number, op: number) => op === FCNTL_COMMIT_PHASETWO ? committed(pFile) : capi.SQLITE_NOTFOUND,
    xSectorSize: () => SECTOR_SIZE,
    xDeviceCharacteristics: () => 0
  }
  const sharedMemory = {
    xShmMap (pFile: number, region: number, bytes: number, extend: number, pOut: number) {
      const database = open.get(pFile)?.database
      if (database === undefined) return capi.SQLITE_IOERR
      database.openLog()
      const { regions, mapped } = indexOf(database)
      mapped.add(pFile)
      if (regions[region] === undefined) {
        if (extend === 0) {
          wasm.poke32(pOut, 0)
          return 0
        }
        const memory = wasm.alloc(bytes)
        wasm.heap8u().fill(0, memory, memory + bytes)
        regions[region] = memory
      }
      wasm.poke32(pOut, regions[region])
      return 0
    },
    // A write-ahead log's transaction ends when the writer lets go of its lock, which is also when a checkpoint ends: the moment
    // what was written, to the log and to the database, must be in the files.
    xShmLock (pFile: number, offset: number, count: number, flags: number) {
      const database = open.get(pFile)?.database
      if (database === undefined) return capi.SQLITE_IOERR
      const index = indexOf(database)
      const exclusive = (flags & SHM_EXCLUSIVE) !== 0
      if ((flags & SHM_UNLOCK) === 0) {
        if (!index.lock(pFile, offset, count, exclusive)) return SQLITE_BUSY
        try {
          const refused = askRealms(database, index, pFile, offset, count, exclusive)
          if (refused !== 0) index.release(pFile, offset, count)
          else if (madeAgain(offset, count, exclusive)) making.now = ++making.count
          return refused
        } catch (error) {
          index.release(pFile, offset, count)
          return unlocked(error)
        }
      }
      let written = everyFileFlushed()
      const part = offset === SLOT_WRITE ? 'write' : offset === SLOT_CHECKPOINT && count === 1 ? 'checkpoint' : undefined
      try {
        if (exclusive && part !== undefined && database.ownsLog(part)) {
          if (written === 0) everyWriteIn(database)
          if (part === 'write') noteLength(database, index)
          else if (written === 0) emptyLog(database, index)
        }
      } catch (error) {
        written = fail(error, capi.SQLITE_IOERR_WRITE)
      }
      index.release(pFile, offset, count)
      try {
        if (!exclusive) { if (offset >= SLOT_READ && !index.reads(pFile)) database.endReadLog(pFile) }
        else if (part !== undefined) database.leaveLog(part)
        if (madeAgain(offset, count, exclusive)) {
          making.now = 0
          const region = index.regions[0]
          // SQLite has just read the log, and found nothing in it.
          if (region !== undefined && saysEmpty(wasm.heap8u(), region)) {
            emptyIndex(wasm.heap8u(), region)
            database.indexStamped()
          }
        }
      } catch (error) {
        written = fail(error, SQLITE_IOERR_UNLOCK)
      }
      return written
    },
    xShmBarrier: () => 0,
    // The index is kept until the last connection that has it mapped lets it go. With the log goes the file a program had its index in.
    xShmUnmap (pFile: number, ends: number) {
      const database = open.get(pFile)?.database
      const index = database === undefined ? undefined : indexes.get(database)
      if (database === undefined || index === undefined) return 0
      index.release(pFile)
      index.mapped.delete(pFile)
      if (index.mapped.size === 0) dropIndex(database)
      if (ends !== 0) {
        try { orivonSqliteFiles().remove(`${database.path}-shm`) } catch { /* no program had it open */ }
      }
      return 0
    }
  }
  sqlite3.vfs.installVfs({ io: { struct: ioMethods, methods: { ...methods, ...sharedMemory } } })
  // A database a page holds whole has no write-ahead log: a commit reaches its file only as the whole database, so
  // `journal_mode=wal` answers the mode it was in, as on any VFS without shared memory.
  const rollbackOnly = new capi.sqlite3_io_methods()
  rollbackOnly.$iVersion = 1
  sqlite3.vfs.installVfs({ io: { struct: rollbackOnly, methods } })

  const vfs = new capi.sqlite3_vfs()
  const defaultVfsPointer = capi.sqlite3_vfs_find(null as never)
  const defaultVfs = defaultVfsPointer === 0 ? undefined : new capi.sqlite3_vfs(defaultVfsPointer)
  vfs.$iVersion = 2
  vfs.$szOsFile = capi.sqlite3_file.structInfo.sizeof
  vfs.$mxPathname = MAX_PATHNAME
  if (defaultVfs !== undefined) {
    vfs.$xRandomness = defaultVfs.$xRandomness as never
    defaultVfs.dispose()
  }
  sqlite3.vfs.installVfs({
    vfs: {
      struct: vfs,
      name: ORIVON_VFS_NAME,
      methods: {
        xOpen (_pVfs: number, zName: number, pFile: number, flags: number, pOutFlags: number) {
          try {
            const files = orivonSqliteFiles()
            const named = zName !== 0 && wasm.peek8(zName) !== 0
            const path = named ? cString(zName) : files.temporaryPath()
            let mode: SqliteOpenMode
            if (!(flags & capi.SQLITE_OPEN_READWRITE)) mode = 'read'
            else if (!(flags & capi.SQLITE_OPEN_CREATE)) mode = 'readwrite'
            else mode = (flags & capi.SQLITE_OPEN_EXCLUSIVE) || !named ? 'create-exclusive' : 'create'
            if (open.size === 0) accessed.clear()
            const deleteOnClose = !named || (flags & capi.SQLITE_OPEN_DELETEONCLOSE) !== 0
            const database = (flags & OPEN_MAIN_DB) !== 0 && !deleteOnClose ? databaseAt(path, mode) : undefined
            const owner = ownerOf(path)
            const log = path.endsWith('-wal') ? owner : undefined
            const raw = database === undefined ? againByPath(files.open(path, mode)) : undefined
            const file = database?.file ?? bufferedFile(owner === undefined ? raw!.file : underLockOf(owner, log === undefined ? raw!.file : readAhead(raw!.file, making)))
            accessed.set(path, true)
            const reopen = log === undefined || mode === 'read' ? undefined : (): void => { raw!.replace(files.open(path, 'create')) }
            open.set(pFile, { file, path, deleteOnClose, database, log, connection: { level: 0 }, reopen })
            const sqliteFile = new capi.sqlite3_file(pFile)
            // A database held whole (database-file.ts) reports its limit.
            sqliteFile.$pMethods = database !== undefined && database.file.most !== undefined ? rollbackOnly.pointer : ioMethods.pointer
            sqliteFile.dispose()
            wasm.poke32(pOutFlags, flags)
            return 0
          } catch (error) {
            return fail(error, capi.SQLITE_CANTOPEN)
          }
        },
        xDelete (_pVfs: number, zName: number) {
          try {
            const path = cString(zName)
            commitPoint(path, true)
            const owner = ownerOf(path)
            // One that is gone already is as SQLite wants it: it ends a commit so, which is then made, and would call it a failed one.
            const remove = (): void => {
              try { orivonSqliteFiles().remove(path) } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
            }
            if (owner === undefined) remove()
            else owner.held(remove)
            accessed.set(path, false)
            return 0
          } catch (error) {
            return fail(error, capi.SQLITE_IOERR_DELETE)
          }
        },
        xAccess (_pVfs: number, zName: number, _flags: number, pOut: number) {
          try {
            const path = cString(zName)
            let exists = accessed.get(path)
            if (exists === undefined) {
              exists = orivonSqliteFiles().exists(path)
              if (open.size > 0) accessed.set(path, exists)
            }
            wasm.poke32(pOut, exists ? 1 : 0)
            return 0
          } catch (error) {
            return fail(error, capi.SQLITE_IOERR_ACCESS)
          }
        },
        xFullPathname: (_pVfs: number, zName: number, nOut: number, zOut: number) =>
          wasm.cstrncpy(zOut, zName, nOut) < nOut ? 0 : capi.SQLITE_CANTOPEN,
        // What the busy handler waits with: `timeout` is honoured by it.
        xSleep (_pVfs: number, microseconds: number) {
          pauseForLock(microseconds / 1000)
          return microseconds
        },
        xGetLastError (_pVfs: number, nOut: number, pOut: number) {
          if (lastError === '' || nOut <= 0) return 0
          const scope = wasm.scopedAllocPush()
          try {
            const [message] = wasm.scopedAllocCString(lastError, true)
            wasm.cstrncpy(pOut, message, nOut)
          } finally {
            wasm.scopedAllocPop(scope)
          }
          lastError = ''
          return capi.SQLITE_IOERR
        },
        xCurrentTime (_pVfs: number, pOut: number) {
          wasm.poke(pOut, 2440587.5 + Date.now() / 86_400_000, 'double')
          return 0
        },
        xCurrentTimeInt64 (_pVfs: number, pOut: number) {
          wasm.poke(pOut, BigInt(0xbfc83e532200) + BigInt(Date.now()), 'i64')
          return 0
        }
      }
    }
  })
}
