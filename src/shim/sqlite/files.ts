// The database's file calls: the app's files over the Worker's synchronous
// twin (fs/sync-orivon.ts), the same channel `fs.openSync` uses. Only vfs.ts
// calls this (the lock folder included), through `SqliteFiles`: another route
// to the app's files implements that interface.

import { refuseShim } from '../errors.js'
import { fsError } from '../fs/errors.js'
import { ownBytes } from '../fs/own-bytes.js'
import { confineSync } from '../fs/paths.js'
import { guardedSync, syncFsForFiles, syncFsHasOpen, type SyncFileHandleWire } from '../fs/sync-orivon.js'
import { VIRTUAL_TMPDIR } from '../virtual-root.js'
import { openedByName } from '../worker/by-name.js'
import { pageSqliteFiles } from './page-database-files.js'

const API = 'sqlite.DatabaseSync'
/** How often a file that is there, and is gone when it is opened, is created again. */
const CREATE_ATTEMPTS = 10

export type SqliteOpenMode = 'read' | 'readwrite' | 'create' | 'create-exclusive'

/** Whether the host did not carry a call out: the site has no calls left, asked again for as long as a caller may wait, or it came too late. Nothing is known of the file then. */
export const isUnanswered = (error: unknown): boolean => ['limit', 'timeout'].includes(String((error as { orivonCode?: unknown } | null)?.orivonCode))

export interface SqliteFile {
  read (position: number, length: number): Uint8Array
  write (position: number, data: Uint8Array): void
  size (): number
  truncate (length: number): void
  sync (): void
  close (): void
  /** Waits for what was written and throws what failed, where a write is not waited for: before a journal stops protecting it. */
  commit? (): void
  /** The most bytes the file can hold, where it has a limit: a write past it fails when it is made, not when it reaches the file. */
  readonly most?: number | undefined
  /** Drops what is kept of the file's bytes: another thread may have written it. */
  forget? (): void
  /** Whether the next `sync` or `commit` puts another file in this one's place: the lock's holder says so first. */
  replacing? (): boolean
  /** Set where the file is not on the disk yet and this makes it: for the holder of the writers' mutex, since one made by a thread in the meantime must not be emptied. */
  make? (): void
}

export interface SqliteFiles {
  /** Set where a file held open is not one handle but calls by path (a page): what the lock folder's marks are made with. */
  readonly byPath?: true
  /** `ofLock` is set by lock-folder.ts alone: a name does not tell its files from an app's database. */
  open (path: string, mode: SqliteOpenMode, ofLock?: boolean): SqliteFile
  /** Throws where the call is not answered: that the file is missing is an answer. */
  exists (path: string): boolean
  /** Throws an error whose `code` is `ENOENT` when there is no such file. */
  remove (path: string): void
  /** The size of the file at `path`, in bytes. */
  size (path: string): number
  /** Moves `from` to `to`, replacing a file there: the whole of `to` is the old file or the new one. */
  rename (from: string, to: string): void
  /** Whether two paths name the same file of the app's files. */
  isSameFile (first: string, second: string): boolean
  /** One name for every spelling of a path: what the connections to one file are kept by. */
  identity (path: string): string
  /** Makes one folder, never its parents: false when something is already there. Only one caller can win it. */
  makeFolder (path: string): boolean
  /** Removes a folder and what is in it; throws when there is none. */
  removeFolder (path: string): void
  /** The names in a folder; throws when there is none. */
  list (path: string): readonly string[]
  /** When what is at `path` was last written, in milliseconds since the epoch, or `undefined` when nothing is there. */
  modified (path: string): number | undefined
  /** Writes a small file, so its modification time is now. */
  touch (path: string): void
  /** A path for a file SQLite wants only while it is open (`VACUUM`'s copy, a large sort). */
  temporaryPath (): string
}

function randomHex (bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** `path` with `.`, `..` and repeated slashes resolved, so two spellings of one file compare equal. */
function normalized (path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

function wrap (handle: SyncFileHandleWire): SqliteFile {
  return {
    read: (position, length) => guardedSync(() => handle.read({ position, length })),
    // A disk that is filling up takes part of a write and says so: SQLite must have every byte in, or hear that it is not.
    write: (position, data) => {
      for (let written = 0; written < data.length;) {
        const count = guardedSync(() => handle.write({ position: position + written, data: ownBytes(data.subarray(written)) }))
        if (count === 0) throw fsError('ENOSPC', 'no space left on device', 'write')
        written += count
      }
    },
    size: () => guardedSync(() => handle.stat().size),
    truncate: (length) => { guardedSync(() => { handle.truncate(length) }) },
    sync: () => { guardedSync(() => { handle.sync() }) },
    close: () => { guardedSync(() => { handle.close() }) },
    ...('invalidate' in handle ? { forget: () => { (handle as unknown as { invalidate (): void }).invalidate() } } : {})
  }
}

/** The synchronous file calls, or a refusal that names why a database file cannot be opened here. `:memory:` never asks. */
export function orivonSqliteFiles (): SqliteFiles {
  let fs: ReturnType<typeof syncFsForFiles>
  try {
    fs = syncFsForFiles(API)
  } catch {
    throw refuseShim(API, 'not-built',
      'a database file needs synchronous file calls, which work on the page and in a forked child or a worker_threads.Worker ' +
      "of a cross-origin isolated app. ':memory:' works everywhere")
  }
  const confined = (path: string): string => confineSync(path, 'open', API)
  const exists = (path: string): boolean => {
    let target: string
    try {
      target = confined(path)
    } catch (error) {
      if (isUnanswered(error)) throw error
      return false
    }
    try {
      guardedSync(() => fs.stat(target))
      return true
    } catch (error) {
      // A call that got no answer does not say the file is missing: SQLite would leave a killed program's journal, and read what it had half written.
      if (['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '')) return false
      throw error
    }
  }
  const files: SqliteFiles = {
    open (path, mode) {
      const target = confined(path)
      const opened = (flags: string): SqliteFile => wrap(guardedSync(() => openedByName(() => fs.open(target, flags))))
      if (mode === 'read') return opened('r')
      if (mode === 'readwrite') return opened('r+')
      // A file SQLite may create is opened for reading and writing without truncation: 'wx+' creates it, and 'r+' takes one that exists.
      for (let attempt = 0; ; attempt++) {
        try {
          return opened('wx+')
        } catch (error) {
          if (mode === 'create-exclusive' || (error as { code?: string }).code !== 'EEXIST') throw error
        }
        try {
          return opened('r+')
        } catch (error) {
          // Removed between the two: another realm closed the database last, and took its log away.
          if (attempt >= CREATE_ATTEMPTS || (error as { code?: string }).code !== 'ENOENT') throw error
        }
      }
    },
    exists,
    size: (path) => guardedSync(() => fs.stat(confined(path)).size),
    rename: (from, to) => { guardedSync(() => { fs.rename(confined(from), confined(to)) }) },
    isSameFile: (first, second) => normalized(confined(first)) === normalized(confined(second)),
    remove: (path) => { guardedSync(() => { fs.rm(confined(path)) }) },
    identity: (path) => normalized(confined(path)),
    makeFolder: (path) => {
      try {
        guardedSync(() => { fs.mkdir(confined(path)) })
        return true
      } catch (error) {
        if ((error as { code?: string }).code === 'EEXIST') return false
        throw error
      }
    },
    removeFolder: (path) => { guardedSync(() => { fs.rm(confined(path), { recursive: true }) }) },
    list: (path) => guardedSync(() => fs.readdir(confined(path))),
    modified: (path) => {
      try {
        return guardedSync(() => fs.stat(confined(path)).mtimeMs)
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined
        throw error
      }
    },
    touch: (path) => { guardedSync(() => { fs.writeFile(confined(path), new Uint8Array(1)) }) },
    temporaryPath: () => `${VIRTUAL_TMPDIR}/etilqs_${randomHex(16)}`
  }
  // A Worker's twin holds a file open itself and waits for each call; the page's does neither.
  return syncFsHasOpen() ? files : pageSqliteFiles(files, fs)
}
