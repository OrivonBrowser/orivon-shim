// orivon.fs as a program that does not go through `fs` reaches it (a WASI or WASIX program, an addon): the same calls, with
// a path that is a name of a hard link leading to the bytes it shares, and a removal and a rename that keep the link store,
// the modes and the times right. A symbolic link stays what orivon.fs sees, an empty file: the program's host follows it
// itself (`linkThrough`), as each has its own rules for where one may lead. A site that never made a hard link pays one
// listing of the store, at the program's first call, and a host whose realm has no store to ask makes the plain calls.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { fileAt, isEmptyFile, isHidden, isShared, keyOf, linkTargetOf, linkTargetOfSync, loadTable, loadTableSync, refresh, refreshSync, tableVersion, wasNameSince } from './links.js'
import { hasStore, type Serves } from './link-store.js'
import { isAbandoned, againFlags, removeOne, removeOneSync, removeTree, removeTreeSync, renameOne, renameOneSync, ROUNDS } from './names.js'
import { doubtState } from './notices.js'
import { isPickedPath } from '../worker/picked-client.js'
import { flushDueRecords, flushRecordsSync, loadRecords, loadRecordsToMove } from './records.js'
import { dropTimes, dropTimesUnder, moveTimes } from './times.js'
import { trySyncFs, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'

type NamedCalls = 'open' | 'stat' | 'readdir' | 'mkdir' | 'rm' | 'rename'
export type NamedFs = Pick<Orivon['fs'], NamedCalls> & Partial<Serves>
export type NamedSyncFs = Required<Pick<SyncOrivonFs, NamedCalls>>

const API = 'wasi.WASI'

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'notFound'

/** The file whose bytes `path` names, as this realm's table says. */
function bytesAt (path: string): string {
  const key = keyOf(path)
  const at = fileAt(key)
  return at === key ? path : at
}

/** The target of the symbolic link at `key`, whose `stat` came through these calls: a hard link's name shows its bytes' stat, not its own empty file's, and is no link. */
export async function linkThrough (key: string, stat: FileStat): Promise<string | undefined> {
  return fileAt(key) === key ? await linkTargetOf(key, stat) : undefined
}

export function linkThroughSync (key: string, stat: FileStat): string | undefined {
  return fileAt(key) === key ? linkTargetOfSync(key, stat) : undefined
}

async function leading (path: string): Promise<string> {
  if (!hasStore()) return path
  await loadTable()
  for (let at = bytesAt(path); ;) {
    if (!isHidden(at)) return at
    await refresh()
    const now = bytesAt(path)
    if (now === at) return at
    at = now
  }
}

function leadingSync (path: string): string {
  loadTableSync()
  for (let at = bytesAt(path); ;) {
    if (!isHidden(at)) return at
    refreshSync()
    const now = bytesAt(path)
    if (now === at) return at
    at = now
  }
}

/** `run` where `path` leads, again where it holds nothing or is missing and a change of the store since says it leads elsewhere. `drop` lets go of what the first run opened; `close` where the look fails; `made` says the run creates its file or fails. */
async function atName<T> (path: string, run: (at: string, again: boolean) => Promise<T>, isEmpty: (value: T) => Promise<boolean>, drop: (value: T, at: string) => Promise<void>,
  emptied = false, close: (value: T) => Promise<void> = async () => {}, made = false): Promise<T> {
  for (let at = await leading(path), round = 0; ; round += 1) {
    const since = tableVersion()
    let value: { readonly made: T } | undefined
    let failure: unknown
    try {
      value = { made: await run(at, round > 0) }
    } catch (error) {
      failure = error
    }
    try {
      const asks = isShared() && round < ROUNDS && (value === undefined ? isMissing(failure) : await isEmpty(value.made))
      if (asks) {
        // A name's own empty file, or a hidden file that is gone, is what a change under way leaves.
        // Not for a file this call has just made or emptied, which is empty for that.
        if ((value !== undefined && !emptied) || isHidden(at)) doubtState()
        await refresh()
        const now = await leading(path)
        if (now !== at || wasNameSince(keyOf(at), since)) {
          if (value !== undefined) await drop(value.made, at)
          at = now
          continue
        }
      }
    } catch (error) {
      if (value === undefined) throw error
      // What an exclusive create made is its answer: refused here and asked again, it would find the file it made.
      if (made === true && round === 0) return value.made
      await close(value.made)
      throw error
    }
    if (value === undefined) throw failure
    return value.made
  }
}

function atNameSync<T> (path: string, run: (at: string, again: boolean) => T, isEmpty: (value: T) => boolean, drop: (value: T, at: string) => void,
  close: (value: T) => void = () => {}, made = false): T {
  for (let at = leadingSync(path), round = 0; ; round += 1) {
    const since = tableVersion()
    let value: { readonly made: T } | undefined
    let failure: unknown
    try {
      value = { made: run(at, round > 0) }
    } catch (error) {
      failure = error
    }
    try {
      const asks = isShared() && round < ROUNDS && (value === undefined ? isMissing(failure) : isEmpty(value.made))
      if (asks) {
        refreshSync()
        const now = leadingSync(path)
        if (now !== at || wasNameSince(keyOf(at), since)) {
          if (value !== undefined) drop(value.made, at)
          at = now
          continue
        }
      }
    } catch (error) {
      if (value === undefined) throw error
      if (made === true && round === 0) return value.made
      close(value.made)
      throw error
    }
    if (value === undefined) throw failure
    return value.made
  }
}

/** What an open file is read ahead by before its first read: most small files whole. */
export const FIRST_READ = 1 << 14
/** How long an answer that was asked for ahead is as good as one asked for now. */
const PRIMED_MS = 20

/**
 * Whether the file just opened to be read holds nothing. Who opens a file to read it asks what it is and for its first bytes next: both are asked for here,
 * the bytes first, and the next such calls are answered with them.
 */
async function isEmptyPrimed (handle: FileHandle): Promise<boolean> {
  const [read, stat] = [handle.read.bind(handle), handle.stat.bind(handle)]
  const at = performance.now()
  const good = (): boolean => performance.now() - at < PRIMED_MS
  const data = read({ position: 0, length: FIRST_READ })
  data.catch(() => {})
  const about = stat()
  Object.assign(handle, {
    read: async (opts: Parameters<FileHandle['read']>[0]) => {
      Object.assign(handle, { read })
      return await (opts.position === 0 && opts.length === FIRST_READ && good() ? data : read(opts))
    },
    stat: async () => {
      Object.assign(handle, { stat })
      return await (good() ? about : stat())
    }
  })
  return (await about).size === 0
}

/** Whether the store has nothing to say of `path`: there is none, or the path is in what the person picked, which is not the site's. */
const plain = (path: string): boolean => !hasStore() || isPickedPath(keyOf(path))

/** `fs`, the app's own orivon.fs, with the names of hard links followed. `readsNext`: a file opened to be read is asked what it is and for its first `FIRST_READ` bytes next. */
export function namedFs (fs: NamedFs, readsNext = false): NamedFs {
  const served = (path: string): boolean => ['file', 'folder'].includes(fs.serves?.(path) as string)
  return {
    open: async (path, flags) => isPickedPath(keyOf(path)) ? await fs.open(path, flags) : await atName<FileHandle>(path, async (at, again) => await fs.open(at, again ? againFlags(flags) : flags),
      // One that this call made or emptied holds nothing.
      async (handle) => /^w/.test(flags) || await (flags === 'r' && readsNext ? isEmptyPrimed(handle) : handle.stat().then(({ size }) => size === 0)),
      async (handle, at) => {
        await handle.close().catch(() => {})
        if (isAbandoned(at)) await fs.rm(at).catch(() => {})
      }, /^w/.test(flags), async (handle) => { await handle.close().catch(() => {}) }, flags.includes('x')),
    stat: async (path) => isPickedPath(keyOf(path)) ? await fs.stat(path) : await atName<FileStat>(path, async (at) => await fs.stat(at), async (stat) => isEmptyFile(stat), async () => {}),
    readdir: (async (path: string) => await fs.readdir(path)) as NamedFs['readdir'],
    mkdir: async (path, options) => { await fs.mkdir(path, options) },
    rm: async (path, options) => {
      // What the person picked is not in the store, which is changed by a realm that sees the app's own files alone: what the site serves is refused before it is asked.
      if (plain(path) || served(path)) return await fs.rm(path, options)
      await loadTable()
      const call = { syscall: 'unlink', path }
      const plainly = async (): Promise<void> => { await fs.rm(path, options) }
      if (options?.recursive === true) await removeTree(path, call, plainly)
      else await removeOne(path, call, plainly)
      // Only a whole tree has records that need finding.
      if (options?.recursive === true) {
        await loadRecords()
        dropTimesUnder(path)
      } else dropTimes(path)
      await flushDueRecords().catch(() => {})
    },
    rename: async (from, to) => {
      if (plain(from) || served(from) || served(to)) return await fs.rename(from, to)
      await loadTable()
      await loadRecordsToMove(keyOf(from), async () => (await fs.stat(from)).isDirectory)
      if (!await renameOne(from, to, { syscall: 'rename', path: from, dest: to }, async () => { await fs.rename(from, to) })) return
      moveTimes(from, to)
      await flushDueRecords().catch(() => {})
    }
  }
}

/** `namedFs`, blocking: `fs` is the synchronous channel, or one that opens files over it. */
export function namedSyncFs (fs: NamedSyncFs): NamedSyncFs {
  const keep = (): void => { try { flushRecordsSync(API) } catch { /* kept for the next write */ } }
  if (trySyncFs() === undefined) return fs
  return {
    open: (path, flags) => atNameSync<SyncFileHandleWire>(path, (at, again) => fs.open(at, again ? againFlags(flags) : flags),
      (handle) => handle.stat().size === 0,
      (handle, at) => {
        try { handle.close() } catch { /* another file's */ }
        try { if (isAbandoned(at)) fs.rm(at) } catch { /* nothing leads to it */ }
      },
      (handle) => { try { handle.close() } catch { /* the failure is the answer */ } }, flags.includes('x')),
    stat: (path) => atNameSync(path, (at) => fs.stat(at), isEmptyFile, () => {}),
    readdir: (path) => fs.readdir(path),
    mkdir: (path, options) => { fs.mkdir(path, options) },
    rm: (path, options) => {
      loadTableSync()
      const call = { syscall: 'unlink', path }
      const plainly = (): void => { fs.rm(path, options) }
      if (options?.recursive === true) removeTreeSync(API, path, call, plainly)
      else removeOneSync(API, path, call, plainly)
      dropTimesUnder(path)
      keep()
    },
    rename: (from, to) => {
      loadTableSync()
      if (!renameOneSync(API, from, to, { syscall: 'rename', path: from, dest: to }, () => { fs.rename(from, to) })) return
      moveTimes(from, to)
      keep()
    }
  }
}
