// The files of the store the shim keeps for what orivon.fs does not: symbolic links (links.ts) and the times and modes of
// files (records.ts). A record file is `m<name>` and holds `{"version":1,"path":"<key>",...}`. Each link is one small file, in a folder at the app's root,
// so a realm (the page, a Worker) that makes or removes a link touches only that link's file and never rewrites another
// realm's. An entry is `{"version":1,"path":"<the link's key>","target":"<target as written>"}`, named by link-entry-name.ts
// from its key. Where two keys share a name the next free `<name>-<n>` is used, and `path` says whose each file is.
//
// This file is the disk side only: every function asks `orivon.fs` (or its synchronous twin) and answers what it
// found, and links.ts decides what a realm makes of it. The asynchronous functions queue and retry as the rest of
// `fs` does; the `*Sync` ones take the twin the caller already holds. An error is thrown Node-shaped, saying where the
// shim keeps its links, since the app never named this folder.

import type { Orivon } from '../../contracts/capability-api.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { hasOrivon } from '../orivon-global.js'
import type { ShippedNames } from '../wasix/shipped-names.js'
import type { SharedPart } from '../wasix/shared-reads.js'
import { retryLimited, storeQueue } from '../limit-retry.js'
import { entryNameFor } from './link-entry-name.js'
import { LINK_DIR, TRASH_NAME } from './store-keys.js'
import { toFsError } from './errors.js'
import { ownBytes } from './own-bytes.js'
import { pauseSync, retriedSync, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'
import { appFs } from './disk-names.js'
import { pastHeldRecord, pastHeldRecordSync, type SharedWaits } from './while-held.js'

/** The store's folder. Nothing lists the root, so no listing shows it. */
export { LINK_DIR }

/**
 * What an entry file says: the key of the link (a path from the app's root) and its target as written. `hard` marks one
 * name of a hard link, the id of its group: the target is then the hidden data file, or, with `soft`, the target of a
 * symbolic link that has two names.
 */
export interface LinkEntry {
  readonly path: string
  readonly target: string
  readonly hard?: string
  readonly soft?: boolean
}

/** What the store asks of orivon.fs, its lock and the root's index included. A host that names an fs of its own has all of it. */
export type StoreFs = Pick<Orivon['fs'], 'open' | 'stat' | 'readdir' | 'readFile' | 'writeFile' | 'mkdir' | 'rm' | 'rename'> & Partial<Serves> & Holds

/** What a host that remembers what it read has of a small file, and what it is told of one. */
export interface Holds {
  readonly held?: (path: string) => Uint8Array | undefined
  readonly hold?: (path: string, data: Uint8Array) => void
}

/** An fs that has files of the site's beside the app's own (worker/served-files-fs.ts): what it has at a path, which is never a link and never moved, whatever the store says of the app's file there. */
export interface Serves {
  readonly serves: (path: string) => 'file' | 'folder' | undefined
  /** Its files whose bytes lie in shared memory and may be read there (wasix/shared-reads.ts), and the place of each in the list by its path. */
  readonly shared?: () => SharedFiles | undefined
  /** What `stat` would answer, where that is known without a call: null for nothing there, undefined where the store has to say. */
  readonly glance?: (path: string) => (FileStat & { readonly mode?: number }) | null | undefined
  /** Every name in one of its folders, the app's own there too, where that is known without a call, and how many ms ago the store was asked. */
  readonly namesIn?: (path: string) => { readonly names: readonly string[], readonly age: number } | undefined
  /** Tells threads what is known by now of the folders `path` is in (wasix/shipped-names.ts). False where they are told of none. */
  readonly learn?: (path: string) => boolean
  /** The bytes of one of its files, where they are at hand. */
  readonly bytesOf?: (path: string) => Uint8Array | undefined
  /** The names it has in the root of the app's files, which not every browser lists. */
  readonly servedAtRoot: () => readonly string[] | Promise<readonly string[]>
}

export interface SharedFiles {
  readonly files: readonly Uint8Array[]
  readonly places: ReadonlyMap<string, SharedPart>
  /** Every name below the app's files, for threads that look for themselves (wasix/shipped-names.ts). */
  readonly names?: ShippedNames | undefined
}

/** The orivon.fs a host names for the shim's own files, where the realm has no `orivon` of its own (a program's Worker). */
let named: StoreFs | undefined

export function useLinkFs (fs: StoreFs): void {
  named = fs
}

/** Whether the host's fs serves a file at `path`, which no link of the app's own takes the place of. */
export const servedAt = (path: string): boolean => named?.serves?.(path) === 'file'

/** Whether there is a store to ask: none for a host given a fs and nothing else, whose files have no links and no records. */
export const hasStore = (): boolean => named !== undefined || hasOrivon()

/** The `orivon.fs` the store asks. */
export const storeFs = (): StoreFs => named ?? appFs()

const ENTRY_NAME = /^[0-9a-f]{16}(-[1-9][0-9]*)?$/
const RECORD_NAME = /^m[0-9a-f]{16}$/

export function isRecordName (name: string): boolean {
  return RECORD_NAME.test(name)
}

/** The times `utimes` set, and what the host reported then: they hold only while it still does. */
export interface KeptTimes {
  readonly atimeMs: number
  readonly mtimeMs: number
  /** The exact nanoseconds, in decimal, of a time a WASI program set: a number of milliseconds cannot hold one. */
  readonly atimeNs?: string | undefined
  readonly mtimeNs?: string | undefined
  readonly size: number
  readonly hostMtimeMs: number
}

/** What the store keeps of one path: its mode, when it was born, when it last changed, and the times set on it. */
export interface FileRecord {
  readonly mode?: number
  readonly birthtimeMs?: number
  readonly ctimeMs?: number
  readonly times?: KeptTimes
  /** Extended attributes by name, each value in base64. */
  readonly xattrs?: Readonly<Record<string, string>>
  /** A local server's socket entry was made here (socket-entries.ts). */
  readonly socket?: boolean
}

export function encodeRecord (path: string, record: FileRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ version: 1, path, ...record }))
}

const NANOSECONDS = /^\d{1,20}$/

/** `times` as the file has them, without a nanosecond field that is none. */
function timesIn (times: Record<string, any>): KeptTimes {
  const exact = (['atimeNs', 'mtimeNs'] as const).filter((field) => typeof times[field] === 'string' && NANOSECONDS.test(times[field]))
  const { atimeMs, mtimeMs, size, hostMtimeMs } = times as KeptTimes
  return { atimeMs, mtimeMs, size, hostMtimeMs, ...Object.fromEntries(exact.map((field) => [field, times[field] as string])) }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isStrings = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((one) => typeof one === 'string')

/** The record a file holds, or `undefined` for one that is not (yet) whole. */
export function parseRecord (bytes: Uint8Array): { readonly path: string, readonly record: FileRecord } | undefined {
  try {
    const { version, path, mode, birthtimeMs, ctimeMs, times, xattrs, socket } = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, any>
    if (version !== 1 || typeof path !== 'string' || path === '') return undefined
    const set = typeof times === 'object' && times !== null && ['atimeMs', 'mtimeMs', 'size', 'hostMtimeMs'].every((field) => isNumber(times[field]))
    return {
      path,
      record: {
        ...(isNumber(mode) ? { mode } : {}),
        ...(isNumber(birthtimeMs) ? { birthtimeMs } : {}),
        ...(isNumber(ctimeMs) ? { ctimeMs } : {}),
        ...(set ? { times: timesIn(times) } : {}),
        ...(isStrings(xattrs) ? { xattrs } : {}),
        ...(socket === true ? { socket } : {})
      }
    }
  } catch {
    return undefined
  }
}

/** A file of the folder that is one of ours: anything else in it is left alone. */
export function isEntryName (name: string): boolean {
  return ENTRY_NAME.test(name)
}

/** The name of `key`'s entry file: `index` is past 0 where another key's entry has the same hash. */
export function nameAt (key: string, index: number): string {
  const base = entryNameFor(key)
  return index === 0 ? base : `${base}-${String(index)}`
}

export const pathOf = (name: string): string => `${LINK_DIR}/${name}`

export function encodeEntry (entry: LinkEntry): Uint8Array {
  const { path, target, hard, soft } = entry
  return new TextEncoder().encode(JSON.stringify({ version: 1, path, target, hard, soft: soft === true ? true : undefined }))
}

/** The entry a file holds, or `undefined` for one that is not (yet) a whole entry: another realm may be between making the file and writing it. */
export function parseEntry (bytes: Uint8Array): LinkEntry | undefined {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { version?: unknown, path?: unknown, target?: unknown, hard?: unknown, soft?: unknown } | null
    if (parsed?.version !== 1 || typeof parsed.path !== 'string' || parsed.path === '' || typeof parsed.target !== 'string') return undefined
    const marks = typeof parsed.hard === 'string' && /^[0-9a-f]+$/.test(parsed.hard) ? { hard: parsed.hard, ...(parsed.soft === true ? { soft: true } : {}) } : {}
    return { path: parsed.path, target: parsed.target, ...marks }
  } catch {
    return undefined
  }
}

/** The store's own failures, worded as Node's but saying where they come from. */
function storeError (error: unknown): unknown {
  const mapped = toFsError(error, { syscall: 'open', path: LINK_DIR })
  mapped.message = `${mapped.message} (the folder where the shim keeps this app's symbolic links)`
  return mapped
}

function codeIs (error: unknown, orivonCode: string, errno: string): boolean {
  const { code, platformCode } = (error ?? {}) as { code?: unknown, platformCode?: unknown }
  return code === orivonCode || code === errno || platformCode === errno
}

/** Not there: Node's ENOENT, or the broker's own word for it before it was mapped. */
export function isMissing (error: unknown): boolean {
  return codeIs(error, 'notFound', 'ENOENT')
}

export function isExists (error: unknown): boolean {
  return codeIs(error, 'exists', 'EEXIST')
}

const admitted = async <T>(run: () => Promise<T>): Promise<T> => await storeQueue(async () => await retryLimited(run))
/** A call by a file's name. Another realm may have that file open, or be putting one in its place: the wait for it is made without a place in the queue. */
const asked = async <T>(run: () => Promise<T>): Promise<T> => await pastHeldRecord(async () => await admitted(run))
const askedSync = <T>(run: () => T, waits?: SharedWaits): T => pastHeldRecordSync(() => retriedSync(run), pauseSync, waits)

// ---- Asynchronous ---------------------------------------------------------------------------------------------------

/** No folder there: none yet, or a file has its name, which holds no links either. */
const isNoFolder = (error: unknown): boolean => isMissing(error) || codeIs(error, 'ENOTDIR', 'ENOTDIR')

const discarding = new Set<string>()

/** Deletes a folder a removal moved out of the way. A failure is left for a later listing to try again. */
export async function discardTrash (path: string): Promise<void> {
  if (discarding.has(path)) return
  discarding.add(path)
  await asked(async () => { await storeFs().rm(path, { recursive: true }) }).catch(() => {})
  discarding.delete(path)
}

/** `names`, after what an earlier removal left in the folder (a page closed during it) is set to be deleted. */
function swept (names: readonly string[]): readonly string[] {
  for (const name of names) if (name.startsWith(TRASH_NAME)) void discardTrash(pathOf(name))
  return names
}

/** The files in the folder, entries and records: none when it is not there yet. */
export async function listStore (): Promise<readonly string[]> {
  try {
    return swept(await asked(async () => await storeFs().readdir(LINK_DIR)))
  } catch (error) {
    if (isNoFolder(error)) return []
    throw storeError(error)
  }
}

async function readRaw (name: string): Promise<LinkEntry | undefined> {
  try {
    return parseEntry(await asked(async () => await storeFs().readFile(pathOf(name))))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** One entry file, or `undefined` when it is gone or not yet written whole. */
export async function readEntry (name: string): Promise<LinkEntry | undefined> {
  try {
    return await readRaw(name)
  } catch (error) {
    throw storeError(error)
  }
}

export async function writeAll (handle: FileHandle, data: Uint8Array): Promise<void> {
  let written = 0
  while (written < data.length) {
    const wrote = await admitted(async () => await handle.write({ position: written, data: ownBytes(data.subarray(written)) }))
    if (wrote <= 0) throw new Error('the shim could not write a link entry')
    written += wrote
  }
}

// ---- Synchronous, over the synchronous twin -------------------------------------------------------------------------

export function listStoreSync (twin: SyncOrivonFs): readonly string[] {
  try {
    return swept(askedSync(() => twin.readdir(LINK_DIR)))
  } catch (error) {
    if (isNoFolder(error)) return []
    throw storeError(error)
  }
}

function readRawSync (twin: SyncOrivonFs, name: string): LinkEntry | undefined {
  try {
    return parseEntry(askedSync(() => twin.readFile(pathOf(name))))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

export function readEntrySync (twin: SyncOrivonFs, name: string): LinkEntry | undefined {
  try {
    return readRawSync(twin, name)
  } catch (error) {
    throw storeError(error)
  }
}

export function writeAllSync (handle: SyncFileHandleWire, data: Uint8Array): void {
  let written = 0
  while (written < data.length) {
    const wrote = retriedSync(() => handle.write({ position: written, data: ownBytes(data.subarray(written)) }))
    if (wrote <= 0) throw new Error('the shim could not write a link entry')
    written += wrote
  }
}

// ---- Records ----------------------------------------------------------------------------------------------------------

export async function readRecordFile (name: string): Promise<{ readonly path: string, readonly record: FileRecord } | undefined> {
  try {
    return parseRecord(await asked(async () => await storeFs().readFile(pathOf(name))))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw storeError(error)
  }
}

/** Reads that are given the same `waits` wait for a second between them, and no longer, where the files are held. */
export function readRecordFileSync (twin: SyncOrivonFs, name: string, waits?: SharedWaits): { readonly path: string, readonly record: FileRecord } | undefined {
  try {
    return parseRecord(askedSync(() => twin.readFile(pathOf(name)), waits))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw storeError(error)
  }
}

/**
 * The last change of each record file this realm has begun and not ended. One that waits its turn, or for a file that is held, may be
 * overtaken by a call that blocks: it is not made then, since what the later one wrote is what holds.
 */
const begun = new Map<string, symbol>()

/** Runs `change`, whose calls go by `isLast`, and answers whether it was the last one of the file to begin. */
async function inOrder (name: string, change: (isLast: () => boolean) => Promise<void>): Promise<boolean> {
  const own = Symbol(name)
  begun.set(name, own)
  const isLast = (): boolean => begun.get(name) === own
  try {
    await change(isLast)
    return isLast()
  } catch (error) {
    if (isLast()) throw storeError(error)
    return false
  } finally {
    if (isLast()) begun.delete(name)
  }
}

/** False where a later change of the same record was made meanwhile, so that this one holds no more. */
export async function writeRecordFile (name: string, data: Uint8Array): Promise<boolean> {
  return await inOrder(name, async (isLast) => {
    const write = async (): Promise<void> => { await asked(async () => { if (isLast()) await storeFs().writeFile(pathOf(name), data) }) }
    await write().catch(async (error: unknown) => {
      if (!isMissing(error)) throw error
      await asked(async () => { await storeFs().mkdir(LINK_DIR, { recursive: true }) })
      await write()
    })
  })
}

export function writeRecordFileSync (twin: SyncOrivonFs, name: string, data: Uint8Array): void {
  const write = (): void => { askedSync(() => { twin.writeFile(pathOf(name), data) }) }
  try {
    try {
      write()
    } catch (error) {
      if (!isMissing(error)) throw error
      askedSync(() => { twin.mkdir(LINK_DIR, { recursive: true }) })
      write()
    }
  } catch (error) {
    throw storeError(error)
  }
  begun.delete(name)
}

/** `writeRecordFile` for a record that goes. */
export async function removeRecordFile (name: string): Promise<boolean> {
  return await inOrder(name, async (isLast) => {
    try {
      await asked(async () => { if (isLast()) await storeFs().rm(pathOf(name)) })
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  })
}

export function removeRecordFileSync (twin: SyncOrivonFs, name: string): void {
  try {
    askedSync(() => { twin.rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
  }
  begun.delete(name)
}
