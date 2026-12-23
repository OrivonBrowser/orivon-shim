// orivon.fs as a program that does not go through `fs` reaches it (a WASI or WASIX program, an addon): the same calls, with
// a path that is a name of a hard link leading to the bytes it shares, and a removal and a rename that keep the link store,
// the modes and the times right. A symbolic link stays what orivon.fs sees, an empty file: the program's host follows it
// itself (`linkThrough`), as each has its own rules for where one may lead. A site that never made a hard link pays one
// listing of the store, at the program's first call, and a host whose realm has no store to ask makes the plain calls.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { fileAt, isEmptyFile, isHidden, isShared, keyOf, linkTargetOf, linkTargetOfSync, loadTable, loadTableSync, refresh, refreshSync, tableVersion, wasNameSince } from './links.js'
import { hasStore } from './link-store.js'
import { isAbandoned, againFlags, removeOne, removeOneSync, removeTree, removeTreeSync, renameOne, renameOneSync, ROUNDS } from './names.js'
import { flushRecords, flushRecordsSync, loadRecords } from './records.js'
import { dropTimesUnder, moveTimes } from './times.js'
import { trySyncFs, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'

type NamedCalls = 'open' | 'stat' | 'readdir' | 'mkdir' | 'rm' | 'rename'
export type NamedFs = Pick<Orivon['fs'], NamedCalls>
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

/** `run` where `path` leads, again where it holds nothing or is missing and a change of the store since says it leads elsewhere. `drop` lets go of what the first run opened. */
async function atName<T> (path: string, run: (at: string, again: boolean) => Promise<T>, isEmpty: (value: T) => Promise<boolean>, drop: (value: T, at: string) => Promise<void>): Promise<T> {
  for (let at = await leading(path), round = 0; ; round += 1) {
    const since = tableVersion()
    let value: { readonly made: T } | undefined
    let failure: unknown
    try {
      value = { made: await run(at, round > 0) }
    } catch (error) {
      failure = error
    }
    const asks = isShared() && round < ROUNDS && (value === undefined ? isMissing(failure) : await isEmpty(value.made))
    if (asks) {
      await refresh()
      const now = await leading(path)
      if (now !== at || wasNameSince(keyOf(at), since)) {
        if (value !== undefined) await drop(value.made, at)
        at = now
        continue
      }
    }
    if (value === undefined) throw failure
    return value.made
  }
}

function atNameSync<T> (path: string, run: (at: string, again: boolean) => T, isEmpty: (value: T) => boolean, drop: (value: T, at: string) => void): T {
  for (let at = leadingSync(path), round = 0; ; round += 1) {
    const since = tableVersion()
    let value: { readonly made: T } | undefined
    let failure: unknown
    try {
      value = { made: run(at, round > 0) }
    } catch (error) {
      failure = error
    }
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
    if (value === undefined) throw failure
    return value.made
  }
}

/** `fs`, the app's own orivon.fs, with the names of hard links followed. */
export function namedFs (fs: NamedFs): NamedFs {
  return {
    open: async (path, flags) => await atName<FileHandle>(path, async (at, again) => await fs.open(at, again ? againFlags(flags) : flags),
      async (handle) => (await handle.stat()).size === 0,
      async (handle, at) => {
        await handle.close().catch(() => {})
        if (isAbandoned(at)) await fs.rm(at).catch(() => {})
      }),
    stat: async (path) => await atName<FileStat>(path, async (at) => await fs.stat(at), async (stat) => isEmptyFile(stat), async () => {}),
    readdir: (async (path: string) => await fs.readdir(path)) as NamedFs['readdir'],
    mkdir: async (path, options) => { await fs.mkdir(path, options) },
    rm: async (path, options) => {
      if (!hasStore()) return await fs.rm(path, options)
      await loadTable()
      const call = { syscall: 'unlink', path }
      const plainly = async (): Promise<void> => { await fs.rm(path, options) }
      if (options?.recursive === true) await removeTree(path, call, plainly)
      else await removeOne(path, call, plainly)
      await loadRecords()
      dropTimesUnder(path)
      await flushRecords().catch(() => {})
    },
    rename: async (from, to) => {
      if (!hasStore()) return await fs.rename(from, to)
      await loadTable()
      if (!await renameOne(from, to, { syscall: 'rename', path: from, dest: to }, async () => { await fs.rename(from, to) })) return
      await loadRecords()
      moveTimes(from, to)
      await flushRecords().catch(() => {})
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
      }),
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
