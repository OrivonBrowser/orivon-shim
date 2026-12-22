// A SQLite VFS over the app's files (files.ts), registered through the
// package's JavaScript VFS interface. No locking, like SQLite's own
// `unix-none`: one connection uses a database file at a time, and the VFS
// holds to that: a second open of a database file this engine has open is
// refused as `SQLITE_BUSY`, which is also what `ATTACH` and `VACUUM INTO` of
// such a file get. A connection in another Worker is not seen from here. The
// rollback journal, or the write-ahead log, is a real file beside the
// database, so a commit is durable and only the pages a transaction changed
// are written. The write-ahead log's index is shared memory in the engine's
// heap, not a file.

import { bufferedFile, type BufferedFile } from './buffered-file.js'
import { orivonSqliteFiles, type SqliteFile, type SqliteOpenMode } from './files.js'
import type { Sqlite3 } from './engine.js'

export const ORIVON_VFS_NAME = 'orivon-fs'

const SECTOR_SIZE = 4096
const MAX_PATHNAME = 1024
const LOCK_SHARED = 1
const FCNTL_COMMIT_PHASETWO = 22
const SHM_UNLOCK = 1
const WAL_HEADER_BYTES = 32
const WAL_FRAME_HEADER_BYTES = 24
/** The journal header's fields: the bytes SQLite rewrites at offset 0 to mark records valid or, in exclusive mode, the journal finished. */
const JOURNAL_HEADER_FIELDS = 28

interface OpenFile {
  readonly file: BufferedFile
  readonly path: string
  readonly deleteOnClose: boolean
  /** Whether SQLite opened the file as a named main database (not a journal, a log, or a temporary file). */
  readonly database: boolean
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

  const fail = (error: unknown, code: number): number => {
    lastError = error instanceof Error ? error.message : String(error)
    return code
  }
  const cString = (pointer: number): string => wasm.cstrToJs(pointer)
  /** Writes out a file's pending bytes; a failed write is a write error whichever call asked. */
  const flushed = (pFile: number): number => {
    try {
      open.get(pFile)?.file.flush()
      return 0
    } catch (error) {
      return fail(error, capi.SQLITE_IOERR_WRITE)
    }
  }

  // The write-ahead log's index lives in memory shared between the connections of one file. One connection uses a file at a
  // time, so the regions are the engine's own memory, one set for each open file, and every lock is granted.
  const regionsOf = new Map<number, number[]>()
  const releaseRegions = (pFile: number): void => {
    for (const region of regionsOf.get(pFile) ?? []) wasm.dealloc(region)
    regionsOf.delete(pFile)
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
  sqlite3.vfs.installVfs({
    io: {
      struct: ioMethods,
      methods: {
        xClose (pFile: number) {
          releaseRegions(pFile)
          commitFramePending.delete(pFile)
          const entry = open.get(pFile)
          if (entry === undefined) return 0
          open.delete(pFile)
          try {
            entry.file.close()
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
            const heap = wasm.heap8u()
            entry.file.write(Number(offset), heap.slice(Number(pSrc), Number(pSrc) + amount))
            // A connection that keeps its lock ends a transaction by zeroing the journal header, after every signal a commit gives.
            if (Number(offset) === 0 && amount <= JOURNAL_HEADER_FIELDS && entry.path.endsWith('-journal')) entry.file.flush()
            if (entry.path.endsWith('-wal')) {
              // A frame is its header and then its page; a commit frame says the database's size in pages after it, and its page is the end of the commit.
              if (commitFramePending.delete(pFile)) return everyFileFlushed()
              if (amount === WAL_FRAME_HEADER_BYTES && Number(offset) >= WAL_HEADER_BYTES && new DataView(heap.buffer, heap.byteOffset + Number(pSrc) + 4, 4).getUint32(0) !== 0) commitFramePending.add(pFile)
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
            wasm.poke64(pSize, BigInt(open.get(pFile)!.file.size()))
            return 0
          } catch (error) {
            return fail(error, capi.SQLITE_IOERR_FSTAT)
          }
        },
        xLock: () => 0,
        // SQLite unlocks when a transaction ends, even where nothing is locked: the moment what it wrote must be in the file.
        xUnlock: (pFile: number, level: number) => level <= LOCK_SHARED ? flushed(pFile) : 0,
        xCheckReservedLock (_pFile: number, pOut: number) {
          wasm.poke32(pOut, 0)
          return 0
        },
        // The end of a commit is also announced here, which is the only signal when the connection keeps its lock (exclusive mode).
        xFileControl: (pFile: number, op: number) => op === FCNTL_COMMIT_PHASETWO ? flushed(pFile) : capi.SQLITE_NOTFOUND,
        xSectorSize: () => SECTOR_SIZE,
        xDeviceCharacteristics: () => 0,
        xShmMap (pFile: number, region: number, bytes: number, extend: number, pOut: number) {
          const regions = regionsOf.get(pFile) ?? []
          regionsOf.set(pFile, regions)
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
        xShmLock: (_pFile: number, _offset: number, _count: number, flags: number) => (flags & SHM_UNLOCK) === 0 ? 0 : everyFileFlushed(),
        xShmBarrier: () => 0,
        xShmUnmap (pFile: number) {
          releaseRegions(pFile)
          return 0
        }
      }
    }
  })

  const vfs = new capi.sqlite3_vfs()
  const defaultVfsPointer = capi.sqlite3_vfs_find(null as never)
  const defaultVfs = defaultVfsPointer === 0 ? undefined : new capi.sqlite3_vfs(defaultVfsPointer)
  vfs.$iVersion = 2
  vfs.$szOsFile = capi.sqlite3_file.structInfo.sizeof
  vfs.$mxPathname = MAX_PATHNAME
  if (defaultVfs !== undefined) {
    vfs.$xRandomness = defaultVfs.$xRandomness as never
    vfs.$xSleep = defaultVfs.$xSleep as never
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
            const database = named && (flags & capi.SQLITE_OPEN_MAIN_DB) !== 0
            // Two connections on one file would each keep their own cache and write-ahead log index, and lose each other's commits.
            if (database) {
              for (const held of open.values()) {
                if (held.database && files.isSameFile(held.path, path)) return fail(new Error(`database file ${path} is already open on this engine`), capi.SQLITE_BUSY)
              }
            }
            const file = bufferedFile(files.open(path, mode))
            accessed.set(path, true)
            open.set(pFile, { file, path, deleteOnClose: !named || (flags & capi.SQLITE_OPEN_DELETEONCLOSE) !== 0, database })
            const sqliteFile = new capi.sqlite3_file(pFile)
            sqliteFile.$pMethods = ioMethods.pointer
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
            orivonSqliteFiles().remove(path)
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
