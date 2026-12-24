// The times and modes the shim keeps (link-store.ts's record files), as this realm (the page, a Worker) holds them. The
// folder's listing (links.ts makes it, at a realm's first path call) names the records there are, so a path with none costs
// no call, and one that has one is read at the first stat of it. A change is kept in memory at once, written to the file
// after it, and told to the other realms of the app (notices.ts), which take it as it is. A picked path, and a folder above
// the app's files, has a record in this realm only.

import { announceStore, onStore } from './notices.js'
import {
  encodeRecord, isRecordName, readRecordFile, readRecordFileSync, removeRecordFile, removeRecordFileSync, writeRecordFile,
  writeRecordFileSync, type FileRecord
} from './link-store.js'
import { recordNameFor, under } from './store-keys.js'
import { syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'

export type { FileRecord }

/** The record files in the folder, as the listing and the notices say. */
const listed = new Set<string>()
/** What this realm has read or set: `null` for a path whose record is gone. */
const cache = new Map<string, FileRecord | null>()
/** Changes made in memory that the files do not hold yet. */
const pending = new Map<string, FileRecord | null>()
let writing: Promise<unknown> = Promise.resolve()

const persisted = (key: string): boolean => key !== '' && !key.startsWith('/')

/** The names of a listing of the folder. */
export function noteListed (names: readonly string[]): void {
  for (const name of names) if (isRecordName(name)) listed.add(name)
}

onStore((change) => {
  if (change.kind !== 'record' || pending.has(change.path)) return
  cache.set(change.path, change.record)
  if (change.record === null) listed.delete(recordNameFor(change.path))
  else listed.add(recordNameFor(change.path))
})

function unread (key: string): string | undefined {
  if (listed.size === 0 || cache.has(key)) return undefined
  const name = recordNameFor(key)
  return listed.has(name) ? name : undefined
}

function take (found: { readonly path: string, readonly record: FileRecord } | undefined): void {
  if (found !== undefined && !cache.has(found.path)) cache.set(found.path, found.record)
}

/** Reads `key`'s record if there is one this realm has not read. */
export async function loadRecord (key: string): Promise<void> {
  const name = unread(key)
  if (name !== undefined) take(await readRecordFile(name))
}

/** `key`'s record; one not read yet is read now where the synchronous channel is there. */
export function recordOf (key: string): FileRecord | undefined {
  const name = unread(key)
  const twin = name === undefined ? undefined : trySyncFs()
  if (name !== undefined && twin !== undefined) {
    try { take(readRecordFileSync(twin, name)) } catch { /* the stat answers without it */ }
  }
  return cache.get(key) ?? undefined
}

/** The record files this realm has not read: it takes them all before a removal or a rename, which must find what lies inside a folder. */
function unreadFiles (): string[] {
  if (listed.size === 0) return []
  const read = new Set<string>()
  for (const [key, record] of cache) if (record !== null) read.add(recordNameFor(key))
  return [...listed].filter((name) => !read.has(name))
}

export async function loadRecords (): Promise<void> {
  await Promise.all(unreadFiles().map(async (name) => { take(await readRecordFile(name)) }))
}

export function loadRecordsSync (): void {
  const files = unreadFiles()
  const twin = files.length === 0 ? undefined : trySyncFs()
  if (twin === undefined) return
  for (const name of files) {
    try { take(readRecordFileSync(twin, name)) } catch { /* the others are read */ }
  }
}

/** Sets or (with `null`) removes `key`'s record. The file is written by the next flush, or at the end of this turn. */
export function setRecord (key: string, record: FileRecord | null): void {
  const had = cache.get(key)
  const name = recordNameFor(key)
  const onDisk = listed.has(name)
  if (record === null && !onDisk && (had === undefined || had === null)) return
  cache.set(key, record)
  if (!persisted(key)) return
  if (record === null) listed.delete(name)
  else listed.add(name)
  if (pending.size === 0) queueMicrotask(() => { flushRecords().catch(() => {}) })
  pending.set(key, record)
}

/** Whether `record` says nothing the disk's `mtimeMs` does not: no mode, no times of its own, and no later change. */
export function onlyRepeats (record: FileRecord, mtimeMs: number): boolean {
  return record.mode === undefined && record.times === undefined && record.socket === undefined &&
    (record.birthtimeMs ?? mtimeMs) === mtimeMs && (record.ctimeMs ?? mtimeMs) <= mtimeMs
}

/** Keeps `record` in this realm alone: what was read is no longer true of the file, and the disk's copy says so to everyone. */
export function forgetTimes (key: string, record: FileRecord): void {
  const { times: _stale, ...rest } = record
  cache.set(key, rest)
}

/** The keys with a record at `folder` or inside it, as far as this realm has read. */
export function recordKeysUnder (folder: string): string[] {
  return [...cache].filter(([key, record]) => record !== null && under(key, folder)).map(([key]) => key)
}

export const hasRecords = (): boolean => listed.size > 0 || cache.size > 0

function restore (batch: ReadonlyArray<readonly [string, FileRecord | null]>, from: number): void {
  for (const [key, record] of batch.slice(from)) if (!pending.has(key)) pending.set(key, record)
}

async function writePending (): Promise<void> {
  const batch = [...pending]
  pending.clear()
  for (const [index, [key, record]] of batch.entries()) {
    try {
      if (record === null) await removeRecordFile(recordNameFor(key))
      else await writeRecordFile(recordNameFor(key), encodeRecord(key, record))
    } catch (error) {
      restore(batch, index)
      throw error
    }
    announceStore({ kind: 'record', path: key, record })
  }
}

/** Writes this realm's pending records, after the writes queued before. */
export async function flushRecords (): Promise<void> {
  const result = writing.then(writePending, writePending)
  writing = result.catch(() => {})
  await result
}

/** flushRecords' synchronous twin. */
export function flushRecordsSync (api: string): void {
  if (pending.size === 0) return
  const twin: SyncOrivonFs = syncFs(api)
  const batch = [...pending]
  pending.clear()
  for (const [index, [key, record]] of batch.entries()) {
    try {
      if (record === null) removeRecordFileSync(twin, recordNameFor(key))
      else writeRecordFileSync(twin, recordNameFor(key), encodeRecord(key, record))
    } catch (error) {
      restore(batch, index)
      throw error
    }
    announceStore({ kind: 'record', path: key, record })
  }
}
