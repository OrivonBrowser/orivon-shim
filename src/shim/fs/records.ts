// The times and modes the shim keeps (link-store.ts's record files), as this realm (the page, a Worker) holds them. The
// folder's listing (links.ts makes it, at a realm's first path call) names the records there are, so a path with none costs
// no call, and one that has one is read at the first stat of it. A change is kept in memory at once, written to the file
// after it, and told to the other realms of the app (notices.ts), which take it as it is. A picked path, and a folder above
// the app's files, has a record in this realm only.

import { announceStore, onStore } from './notices.js'
import { kept } from './outside.js'
import {
  encodeRecord, isRecordName, readRecordFile, readRecordFileSync, removeRecordFile, removeRecordFileSync, writeRecordFile,
  writeRecordFileSync, type FileRecord
} from './link-store.js'
import { recordNameFor, under } from './store-keys.js'
import { syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import { noWaits, type SharedWaits } from './while-held.js'

export type { FileRecord }

export const isHeld = (key: string): boolean => heldBack.has(key)

/** The record files in the folder, as the listing and the notices say. */
const listed = new Set<string>()
/** What this realm has read or set: `null` for a path whose record is gone. */
const cache = new Map<string, FileRecord | null>()
/** How many of `cache` have a record inside each folder: most names that go or move are of a file, and none is looked for under those. */
const inside = new Map<string, number>()

function hold (key: string, record: FileRecord | null): void {
  const by = (record === null ? 0 : 1) - ((cache.get(key) ?? null) === null ? 0 : 1)
  cache.set(key, record)
  if (by === 0) return
  for (let end = key.lastIndexOf('/'); end >= 0; end = end === 0 ? -1 : key.lastIndexOf('/', end - 1)) {
    const folder = key.slice(0, end)
    const count = (inside.get(folder) ?? 0) + by
    if (count === 0) inside.delete(folder)
    else inside.set(folder, count)
  }
}
/** Changes made in memory that the files do not hold yet. */
const pending = new Map<string, FileRecord | null>()
let writing: Promise<unknown> = Promise.resolve()

const persisted = (key: string): boolean => key !== '' && !key.startsWith('/')

/** Record names whose file has not been written yet: one that goes again before it is costs no call. */
const unwritten = new Set<string>()
/** How many record files are written at a time. */
const WRITTEN_AT_ONCE = 4
/** How long a change held back waits for others of the same file before it is written. */
const HELD_MS = 100
let holding = false
/** The keys whose pending change is held back. */
const heldBack = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * Runs `set` with what it sets written a moment later instead of at the end of the turn, so that the several changes a
 * program makes to one file (its mode, its times) are one write. Whoever ends before that writes with flushRecords.
 */
export function holdingWrites<T> (set: () => T): T {
  holding = true
  try {
    return set()
  } finally {
    holding = false
  }
}

function writeLater (): void {
  if (holding) {
    timer ??= setTimeout(() => {
      timer = undefined
      flushRecords().catch((error: unknown) => { console.error('orivon shim: what was set of a file was not kept', error) })
    }, HELD_MS)
  } else if (pending.size === heldBack.size) queueMicrotask(() => { flushDueRecords().catch(() => {}) })
}

/** Every record file that is listed was read: nothing but another listing adds one that was not. */
let allRead = false

/** The names of a listing of the folder. */
export function noteListed (names: readonly string[]): void {
  for (const name of names) if (isRecordName(name)) listed.add(name)
  allRead = false
}

onStore((change) => {
  if (change.kind !== 'record' || pending.has(change.path)) return
  hold(change.path, change.record)
  if (change.record !== null) kept(change.path, change.record.mode)
  if (change.record === null) listed.delete(recordNameFor(change.path))
  else listed.add(recordNameFor(change.path))
})

function unread (key: string): string | undefined {
  if (listed.size === 0 || cache.has(key)) return undefined
  const name = recordNameFor(key)
  return listed.has(name) ? name : undefined
}

function take (found: { readonly path: string, readonly record: FileRecord } | undefined): void {
  if (found === undefined || cache.has(found.path)) return
  hold(found.path, found.record)
  kept(found.path, found.record.mode)
}

/** Reads `key`'s record if there is one this realm has not read. */
export async function loadRecord (key: string): Promise<void> {
  const name = unread(key)
  if (name !== undefined) take(await readRecordFile(name))
}

/** When a call that blocks last waited in vain for each record file. */
const refusedAt = new Map<string, number>()
/** How long none waits for such a file again: it is asked for once by each. */
const NO_WAIT_MS = 30_000

/** Reads the record file `name` in a call that blocks, which the files it reads may hold for the second of `waits` and no longer. */
function takeSync (twin: SyncOrivonFs, name: string, waits: SharedWaits): void {
  const now = performance.now()
  const wait = now - (refusedAt.get(name) ?? -Infinity) >= NO_WAIT_MS
  try {
    take(readRecordFileSync(twin, name, wait ? waits : noWaits()))
    refusedAt.delete(name)
  } catch {
    // Whoever asks goes on without it.
    if (wait) refusedAt.set(name, performance.now())
  }
}

/** `key`'s record; one not read yet is read now where the synchronous channel is there. */
export function recordOf (key: string): FileRecord | undefined {
  const name = unread(key)
  const twin = name === undefined ? undefined : trySyncFs()
  if (name !== undefined && twin !== undefined) takeSync(twin, name, { tried: 0 })
  return cache.get(key) ?? undefined
}

/** The record files this realm has not read: it takes them all before a removal or a rename, which must find what lies inside a folder. */
function unreadFiles (): string[] {
  if (allRead || listed.size === 0) return []
  const read = new Set<string>()
  for (const [key, record] of cache) if (record !== null) read.add(recordNameFor(key))
  const unread = [...listed].filter((name) => !read.has(name))
  allRead = unread.length === 0
  return unread
}

/** Reads every record not read yet and answers those refused, by record file name. */
async function readRest (): Promise<Map<string, unknown>> {
  const refused = new Map<string, unknown>()
  await Promise.all(unreadFiles().map(async (name) => {
    try {
      take(await readRecordFile(name))
    } catch (error) {
      refused.set(name, error)
    }
  }))
  return refused
}

/**
 * Every record not read yet, before or after a removal or a rename. It does not fail: after the change is made a refusal
 * here would have the change answered as failed, and asked again. A record that stays unread is read when next needed.
 */
export async function loadRecords (): Promise<void> {
  for (const error of (await readRest()).values()) console.error('orivon shim: what was set of a file could not be read', error)
}

/**
 * `loadRecords` before a rename of `from`, which moves what is kept of it: refused for that record, or for any where `from`
 * is a folder that may hold it, it fails while nothing is moved and the rename may be asked again.
 */
export async function loadRecordsToMove (from: string, isFolder: () => Promise<boolean>): Promise<void> {
  const refused = await readRest()
  if (refused.size === 0) return
  const own = recordNameFor(from)
  if (refused.has(own)) throw refused.get(own)
  if (await isFolder()) throw refused.values().next().value
}

export function loadRecordsSync (): void {
  const files = unreadFiles()
  const twin = files.length === 0 ? undefined : trySyncFs()
  if (twin === undefined) return
  const waits = { tried: 0 }
  for (const name of files) takeSync(twin, name, waits)
}

/** Sets or (with `null`) removes `key`'s record. The file is written by the next flush, or at the end of this turn. */
export function setRecord (key: string, record: FileRecord | null): void {
  const had = cache.get(key)
  const name = recordNameFor(key)
  const onDisk = listed.has(name)
  if (record === null && !onDisk && (had === undefined || had === null)) return
  hold(key, record)
  if (record !== null) kept(key, record.mode)
  if (!persisted(key)) return
  if (record === null) {
    listed.delete(name)
    if (unwritten.delete(name)) { pending.delete(key); return }
  } else {
    // A removal not written yet has left the file in the store.
    if (!onDisk && pending.get(key) !== null) unwritten.add(name)
    listed.add(name)
  }
  writeLater()
  if (holding) heldBack.add(key)
  else heldBack.delete(key)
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
  hold(key, rest)
}

/** The keys with a record at `folder` or inside it, as far as this realm has read. */
export function recordKeysUnder (folder: string): string[] {
  if (!inside.has(folder)) return (cache.get(folder) ?? null) === null ? [] : [folder]
  return [...cache].filter(([key, record]) => record !== null && under(key, folder)).map(([key]) => key)
}

/** Every path that something is kept of; undefined where a record could not be read, or there are more than `most`. */
export async function recordedPaths (most: number): Promise<ReadonlyArray<readonly [string, number | undefined]> | undefined> {
  if (listed.size > most) return undefined
  await loadRecords()
  return unreadFiles().length > 0 ? undefined : [...cache].flatMap(([key, record]) => record === null ? [] : [[key, record.mode] as const])
}

export const hasRecords = (): boolean => listed.size > 0 || cache.size > 0

/** Whether something may be kept for `key`, without reading it. */
export function mayHaveRecord (key: string): boolean {
  const held = cache.get(key)
  return held === undefined ? listed.size > 0 && listed.has(recordNameFor(key)) : held !== null
}

function restore (batch: ReadonlyArray<readonly [string, FileRecord | null]>, from: number): void {
  for (const [key, record] of batch.slice(from)) if (!pending.has(key)) pending.set(key, record)
}

/** Takes what is to be written now: everything, or (`due`) all but what is held back. */
function taken (due: boolean): Array<[string, FileRecord | null]> {
  const batch = [...pending].filter(([key]) => !due || !heldBack.has(key))
  for (const [key] of batch) {
    pending.delete(key)
    heldBack.delete(key)
    unwritten.delete(recordNameFor(key))
  }
  return batch
}

async function writePending (due: boolean): Promise<void> {
  // Each is a file of its own, and nothing is said of the order they come in.
  const rest = taken(due).values()
  const failures: unknown[] = []
  await Promise.all(Array.from({ length: WRITTEN_AT_ONCE }, async () => {
    for (const one of rest) {
      const [key, record] = one
      try {
        const name = recordNameFor(key)
        // What a call that blocks made of it meanwhile, that call has told.
        if (!await (record === null ? removeRecordFile(name) : writeRecordFile(name, encodeRecord(key, record)))) continue
      } catch (error) {
        restore([one], 0)
        failures.push(error)
        continue
      }
      announceStore({ kind: 'record', path: key, record })
    }
  }))
  if (failures.length > 0) throw failures[0]
}

async function queued (due: boolean): Promise<void> {
  const write = async (): Promise<void> => { await writePending(due) }
  const result = writing.then(write, write)
  writing = result.catch(() => {})
  await result
}

/** Writes this realm's pending records, after the writes queued before. */
export async function flushRecords (): Promise<void> {
  await queued(false)
}

/** flushRecords without what is held back, whose time has not come. */
export async function flushDueRecords (): Promise<void> {
  await queued(true)
}

/** flushRecords' synchronous twin. */
export function flushRecordsSync (api: string): void {
  if (pending.size === 0) return
  const twin: SyncOrivonFs = syncFs(api)
  const batch = taken(false)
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
