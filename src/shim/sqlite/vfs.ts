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
import { pause } from './lock-timing.js'
import type { Sqlite3 } from './engine.js'
import { WalIndex } from './wal-index.js'

export const ORIVON_VFS_NAME = 'orivon-fs'

const SECTOR_SIZE = 4096
const MAX_PATHNAME = 1024
/** `sqlite3_open_v2`'s flag for the file that holds a database, the only kind SQLite locks. */
const OPEN_MAIN_DB = 0x100
const SQLITE_BUSY = 5
const SQLITE_FULL = 13
const SQLITE_IOERR_LOCK = 10 | (15 << 8)
const SQLITE_IOERR_UNLOCK = 10 | (8 << 8)
const FCNTL_COMMIT_PHASETWO = 22
const SHM_UNLOCK = 1
const SHM_EXCLUSIVE = 8
const WAL_HEADER_BYTES = 32
const WAL_FRAME_HEADER_BYTES = 24
/** The journal header's fields: the bytes SQLite rewrites at offset 0 to mark records valid or, in exclusive mode, the journal finished. */
const JOURNAL_HEADER_FIELDS = 28

interface OpenFile {
  readonly file: BufferedFile
  readonly path: string
  readonly deleteOnClose: boolean
  /** Set for a database: the file its connections share, and this one's lock on it. */
  readonly database: DatabaseFile | undefined
  readonly connection: Connection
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

/** For a caller that replaced the file at `path` while a connection of this realm holds EXCLUSIVE on it. */
export function announceReplacedFile (path: string): void {
  databases.get(orivonSqliteFiles().identity(path))?.replaced()
}

/** For a caller that replaces a database file behind the VFS: connections open now keep the old one, later ones open the new one. */
export function forgetDatabaseFile (path: string): void {
  databases.delete(orivonSqliteFiles().identity(path))
}

const installed = new WeakSet<object>()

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
    sharedAgain: (database: DatabaseFile): void => { freeIndex(database) }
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
    if ((error as { name?: unknown } | null)?.name === 'OrivonShimError') refusal = error as Error
    return (error as { code?: unknown } | null)?.code === 'ENOSPC' ? SQLITE_FULL : code
  }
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

  // The write-ahead log's index is memory every connection to one database shares: the engine's own, since only this
  // realm's connections can have the file open (the lock folder keeps another thread out for as long as one does).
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
    database.shareAgain()
  }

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
          if (commitFramePending.delete(pFile)) return everyFileFlushed()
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
        return fail(error, SQLITE_IOERR_LOCK)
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
        return fail(error, SQLITE_IOERR_LOCK)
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
      // The index is this realm's memory, so no other realm may have the log open beside it.
      try {
        if (!database.keepAlone()) return SQLITE_BUSY
      } catch (error) {
        return fail(error, SQLITE_IOERR_LOCK)
      }
      const { regions } = indexOf(database)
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
      if ((flags & SHM_UNLOCK) === 0) return index.lock(pFile, offset, count, (flags & SHM_EXCLUSIVE) !== 0) ? 0 : SQLITE_BUSY
      const written = everyFileFlushed()
      index.release(pFile, offset, count)
      return written
    },
    xShmBarrier: () => 0,
    // The index is kept until the file's last connection closes.
    xShmUnmap (pFile: number) {
      const database = open.get(pFile)?.database
      if (database !== undefined) indexes.get(database)?.release(pFile)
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
            const file = database?.file ?? bufferedFile(owner === undefined ? files.open(path, mode) : underLockOf(owner, files.open(path, mode)))
            accessed.set(path, true)
            open.set(pFile, { file, path, deleteOnClose, database, connection: { level: 0 } })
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
            const remove = (): void => { orivonSqliteFiles().remove(path) }
            if (owner === undefined) remove()
            else owner.held(remove)
            accessed.set(path, false)
            return 0
          } catch (error) {
            return fail(error, (error as { code?: string }).code === 'ENOENT' ? capi.SQLITE_IOERR_DELETE_NOENT : capi.SQLITE_IOERR_DELETE)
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
          pause(microseconds / 1000)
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
