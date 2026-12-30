// The database's files on a page's main thread, over the page's open files (fs/page-files.ts). Once the synchronous
// helper is up (fs/sync-agent.ts) a database and its journal are open files: writes are posted to the helper in order
// and a sync waits for them. Without a helper a database of 2 MiB or less is held whole, its journal in memory, and
// each commit is written beside it and renamed over it. README.md, "On the page".

import { refuseShim } from '../errors.js'
import { readyAgent, startSyncAgent, PAGE_CAP } from '../fs/sync-agent.js'
import type { SyncOrivonFs } from '../fs/sync-orivon.js'
import type { SqliteFile, SqliteFiles, SqliteOpenMode } from './files.js'
import { triedSync } from './tried.js'
import { onWindows } from '../fs/host-system.js'
import { isHeld } from '../fs/while-held.js'
import { giveBackNamed } from '../worker/named-files.js'
import { NameHeld, mayWantNames, wantName } from './name-wanted.js'

const JOURNAL = '-journal'
/** The file a commit without a helper is written to before it takes the database's name. */
export const COMMIT_SUFFIX = '.orivon-shim-commit'
const HEADER_FIELDS = 28
/** SQLite's own temporary files (files.ts `temporaryPath`), which nothing else opens. */
const TEMPORARY = /(^|\/)etilqs_[0-9a-f]{32}$/

/** The bytes of a file held in the page's memory: a journal or a temporary file never written, a database published at a commit. */
interface Held { data: Uint8Array, length: number }

/** Journals held in memory, by identity: they stay until removed, as files do. */
const journals = new Map<string, Held & { onDisk: boolean }>()
/** The databases held whole: their journals are held in memory too. */
const whole = new Set<string>()

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })

function tooLarge (path: string): Error {
  return refuseShim('sqlite.DatabaseSync', 'not-built',
    `'${path}' is over 2 MiB and the page's synchronous helper is not running. It starts once the page returns to its event loop: ` +
    "import 'orivon-node-shim/sqlite-ready', or await syncAgentReady(), before opening it")
}

/** Why a page that holds a database whole cannot use one that another program keeps in write-ahead log mode. */
export function logOutOfReach (path: string): Error {
  return refuseShim('sqlite.DatabaseSync', 'not-built',
    `'${path}' is in write-ahead log mode and the page's synchronous helper is not running, without which its log cannot be ` +
    "read. The helper starts once the page returns to its event loop: import 'orivon-node-shim/sqlite-ready', or await " +
    'syncAgentReady(), before opening it')
}

function writeInto (held: Held, position: number, data: Uint8Array): void {
  const end = position + data.length
  if (end > held.data.length) {
    const grown = new Uint8Array(Math.max(end, held.data.length * 2, 4096))
    grown.set(held.data.subarray(0, held.length))
    held.data = grown
  }
  if (position > held.length) held.data.fill(0, held.length, position)
  held.data.set(data, position)
  held.length = Math.max(held.length, end)
}

function truncateHeld (held: Held, length: number): void {
  if (length < held.length) held.data.fill(0, length, held.length)
  else writeInto(held, length, new Uint8Array(0))
  held.length = length
}

const memoryFile = (held: Held, changes: { write?: (position: number, data: Uint8Array) => void, truncate?: (length: number) => void } = {}): SqliteFile => ({
  read: (position, length) => held.data.slice(Math.min(position, held.length), Math.min(position + length, held.length)),
  size: () => held.length,
  write: changes.write ?? ((position, data) => { writeInto(held, position, data) }),
  truncate: changes.truncate ?? ((length) => { truncateHeld(held, length) }),
  sync: () => {},
  close: () => {}
})

/** A database read whole, whose writes stay in memory until a commit: then the disk has the old file or the new one. */
function wholeDatabase (fs: SyncOrivonFs, path: string, mode: SqliteOpenMode, disk: SqliteFiles): SqliteFile {
  mayWantNames()
  const found = disk.modified(path) !== undefined
  if (!found && (mode === 'read' || mode === 'readwrite')) throw notFound(path)
  if (found && mode === 'create-exclusive') throw Object.assign(new Error(`EEXIST: file already exists, open '${path}'`), { code: 'EEXIST' })
  if (found && disk.size(path) > PAGE_CAP) throw tooLarge(path)
  // A journal in memory protects the bytes that were held before these ones: one on the disk is then the database's.
  journals.delete(`${path}${JOURNAL}`)
  const bytes = found ? triedSync(() => fs.readFile(path)).slice() : new Uint8Array(0)
  const held: Held = { data: bytes, length: bytes.length }
  let dirty = false
  /** A commit was refused, so SQLite may have put back what the file has. */
  let refused = false
  const asOnDisk = (): boolean => {
    try {
      const there = triedSync(() => fs.readFile(path))
      return there.length === held.length && there.every((byte, at) => byte === held.data[at])
    } catch { return false }
  }
  const publish = (): void => {
    if (!dirty) return
    const next = `${path}${COMMIT_SUFFIX}`
    if (refused && asOnDisk()) {
      dirty = refused = false
      try { disk.remove(next) } catch { /* the next commit writes over it */ }
      return
    }
    triedSync(() => { fs.writeFile(next, held.data.subarray(0, held.length)) })
    try {
      disk.rename(next, path, true)
    } catch {
      // Windows puts no file in the place of one that is open. Whoever has it open has no lock now: this page, for a thread, or
      // another realm, which gives it back at its next turn.
      try {
        triedSync(() => {
          giveBackNamed(path)
          wantName(path)
          disk.rename(next, path, true)
        })
      } catch (error) {
        refused = true
        if (onWindows() && isHeld(error)) throw new NameHeld(`'${path}' is open elsewhere, where Windows lets no file take its name`, { cause: error })
        throw error
      }
    }
    dirty = refused = false
  }
  const file = memoryFile(held, {
    write: (position, data) => {
      writeInto(held, position, data)
      dirty = true
    },
    truncate: (length) => {
      truncateHeld(held, length)
      dirty = true
    }
  })
  const make = (): void => { if (disk.modified(path) === undefined) triedSync(() => { fs.writeFile(path, new Uint8Array(0)) }) }
  return { ...file, most: PAGE_CAP, sync: publish, commit: publish, replacing: () => dirty, ...(found ? {} : { make }) }
}

/** A journal held in memory. One a helper's page or a thread left on disk is read in, and removed from disk once SQLite has finished with it. */
function memoryJournal (id: string, mode: SqliteOpenMode, disk: SqliteFiles, fs: SyncOrivonFs): SqliteFile {
  let held = journals.get(id)
  if (held === undefined) {
    const onDisk = disk.modified(id) !== undefined
    if (!onDisk && (mode === 'read' || mode === 'readwrite')) throw notFound(id)
    if (onDisk && disk.size(id) > PAGE_CAP) throw tooLarge(id)
    const bytes = onDisk ? triedSync(() => fs.readFile(id)).slice() : new Uint8Array(0)
    journals.set(id, held = { data: bytes, length: bytes.length, onDisk })
  }
  const journal = held
  const finished = (): void => {
    if (!journal.onDisk) return
    disk.remove(id)
    journal.onDisk = false
  }
  return memoryFile(journal, {
    write: (position, data) => {
      writeInto(journal, position, data)
      if (position === 0 && data.length <= HEADER_FIELDS && data.every((byte) => byte === 0)) finished()
    },
    truncate: (length) => {
      truncateHeld(journal, length)
      if (length === 0) finished()
    }
  })
}

/** An open file of the page. A write is posted and not waited for, so `commit` waits, and throws what failed. */
function openedFile (file: SqliteFile): SqliteFile {
  let dirty = false
  return {
    ...file,
    write: (position, data) => { dirty = true; file.write(position, data) },
    sync: () => { file.sync(); dirty = false },
    commit: () => {
      if (!dirty) return
      file.sync()
      dirty = false
    }
  }
}

/**
 * A file of the lock folder: every write is the whole of it, from its start. One opened to be created is not made here,
 * where a thread may be making it now: it reads as empty until the lock's holder writes it.
 */
function lockFile (fs: SyncOrivonFs, path: string, mode: SqliteOpenMode, disk: SqliteFiles): SqliteFile {
  if ((mode === 'read' || mode === 'readwrite') && disk.modified(path) === undefined) throw notFound(path)
  const read = (): Uint8Array => {
    try {
      return triedSync(() => fs.readFile(path))
    } catch (error) {
      if (mode === 'create' && (error as { code?: unknown }).code === 'ENOENT') return new Uint8Array(0)
      throw error
    }
  }
  return {
    read: (position, length) => read().slice(position, position + length),
    write: (_position, data) => { triedSync(() => { fs.writeFile(path, data) }) },
    size: () => read().length,
    truncate: () => {},
    sync: () => {},
    close: () => {}
  }
}

/** `disk`, the files over the page's open files, with what a page without a helper keeps in memory. */
export function pageSqliteFiles (disk: SqliteFiles, fs: SyncOrivonFs): SqliteFiles {
  const journalOf = (id: string): string | undefined => {
    if (id.endsWith(JOURNAL)) return id.slice(0, -JOURNAL.length)
    return /-mj[0-9A-F]+$/.exec(id) === null ? undefined : id.slice(0, id.lastIndexOf('-mj'))
  }
  return {
    ...disk,
    byPath: true,
    open (path, mode, ofLock) {
      const id = disk.identity(path)
      if (TEMPORARY.test(id)) return memoryFile({ data: new Uint8Array(0), length: 0 })
      // The lock folder's files (lock-folder.ts) are read and written by path: another thread's state must never be
      // answered from bytes this page remembers, or kept in its memory.
      if (ofLock === true) return lockFile(fs, id, mode, disk)
      const database = journalOf(id)
      if (database !== undefined) return whole.has(database) ? memoryJournal(id, mode, disk, fs) : openedFile(disk.open(path, mode))
      // A helper asked for now can answer after the page has returned to its event loop.
      startSyncAgent()
      if (readyAgent() === undefined) {
        const file = wholeDatabase(fs, id, mode, disk)
        whole.add(id)
        return file
      }
      const file = openedFile(disk.open(path, mode))
      if (whole.delete(id)) journals.delete(`${id}${JOURNAL}`)
      return file
    },
    exists: (path) => journals.has(disk.identity(path)) || disk.exists(path),
    remove (path) {
      const id = disk.identity(path)
      const journal = journals.get(id)
      if (journal === undefined) { disk.remove(path); return }
      if (journal.onDisk) disk.remove(path)
      journals.delete(id)
    }
  }
}
