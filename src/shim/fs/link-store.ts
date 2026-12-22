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
import type { FileHandle } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { entryNameFor } from './link-entry-name.js'
import { LINK_DIR } from './store-keys.js'
import { toFsError } from './errors.js'
import { retriedSync, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'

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

/** The part of an entry that a hard link adds. */
export type LinkMarks = Pick<LinkEntry, 'hard' | 'soft'>

/** The `orivon.fs` the store asks. */
export const storeFs = (): Orivon['fs'] => getOrivon().fs

/** The names tried for one key before giving up: only a folder filled with entries of other keys gets near it. */
const MAX_SERIES = 1024

const ENTRY_NAME = /^[0-9a-f]{16}(-[1-9][0-9]*)?$/
const RECORD_NAME = /^m[0-9a-f]{16}$/

export function isRecordName (name: string): boolean {
  return RECORD_NAME.test(name)
}

/** The times `utimes` set, and what the host reported then: they hold only while it still does. */
export interface KeptTimes {
  readonly atimeMs: number
  readonly mtimeMs: number
  readonly size: number
  readonly hostMtimeMs: number
}

/** What the store keeps of one path: its mode, when it was born, when it last changed, and the times set on it. */
export interface FileRecord {
  readonly mode?: number
  readonly birthtimeMs?: number
  readonly ctimeMs?: number
  readonly times?: KeptTimes
}

export function encodeRecord (path: string, record: FileRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ version: 1, path, ...record }))
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The record a file holds, or `undefined` for one that is not (yet) whole. */
export function parseRecord (bytes: Uint8Array): { readonly path: string, readonly record: FileRecord } | undefined {
  try {
    const { version, path, mode, birthtimeMs, ctimeMs, times } = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, any>
    if (version !== 1 || typeof path !== 'string' || path === '') return undefined
    const set = typeof times === 'object' && times !== null && ['atimeMs', 'mtimeMs', 'size', 'hostMtimeMs'].every((field) => isNumber(times[field]))
    return {
      path,
      record: {
        ...(isNumber(mode) ? { mode } : {}),
        ...(isNumber(birthtimeMs) ? { birthtimeMs } : {}),
        ...(isNumber(ctimeMs) ? { ctimeMs } : {}),
        ...(set ? { times: times as KeptTimes } : {})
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

function nameAt (key: string, index: number): string {
  const base = entryNameFor(key)
  return index === 0 ? base : `${base}-${String(index)}`
}

const pathOf = (name: string): string => `${LINK_DIR}/${name}`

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
function isMissing (error: unknown): boolean {
  return codeIs(error, 'notFound', 'ENOENT')
}

function isExists (error: unknown): boolean {
  return codeIs(error, 'exists', 'EEXIST')
}

const asked = async <T>(run: () => Promise<T>): Promise<T> => await fsQueue(async () => await retryLimited(run))

// ---- Asynchronous ---------------------------------------------------------------------------------------------------

/** The files in the folder, entries and records: none when it is not there yet. */
export async function listStore (): Promise<readonly string[]> {
  try {
    return await asked(async () => await storeFs().readdir(LINK_DIR))
  } catch (error) {
    if (isMissing(error)) return []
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

async function writeAll (handle: FileHandle, data: Uint8Array): Promise<void> {
  let written = 0
  while (written < data.length) {
    const wrote = await asked(async () => await handle.write({ position: written, data: data.subarray(written) }))
    if (wrote <= 0) throw new Error('the shim could not write a link entry')
    written += wrote
  }
}

/** Makes the file with `wx`, so only one realm makes a given name; `false` when the name is taken. */
async function createFile (name: string, data: Uint8Array): Promise<boolean> {
  const fs = storeFs()
  let handle: FileHandle
  try {
    handle = await asked(async () => await fs.open(pathOf(name), 'wx'))
  } catch (error) {
    if (isExists(error)) return false
    throw error
  }
  try {
    await writeAll(handle, data)
  } catch (error) {
    await handle.close().catch(() => {})
    await asked(async () => { await fs.rm(pathOf(name)) }).catch(() => {})
    throw error
  }
  await handle.close()
  return true
}

/**
 * Makes the entry file of `key`: the first free name of its series. Another key's entry in the way is passed over. An
 * entry of the same key already there is `'taken'` when `exclusive` (another realm made this link), and is written over
 * otherwise (a rename gave the path to this link, so what was recorded for the path is replaced).
 */
export async function createEntry (key: string, target: string, exclusive: boolean, marks: LinkMarks = {}): Promise<{ readonly name: string } | 'taken'> {
  const data = encodeEntry({ path: key, target, ...marks })
  let folderMade = false
  try {
    for (let index = 0; index < MAX_SERIES; index += 1) {
      const name = nameAt(key, index)
      let created: boolean
      try {
        created = await createFile(name, data)
      } catch (error) {
        if (!isMissing(error) || folderMade) throw error
        await asked(async () => { await storeFs().mkdir(LINK_DIR, { recursive: true }) })
        folderMade = true
        index -= 1
        continue
      }
      if (created) return { name }
      if ((await readRaw(name))?.path !== key) continue
      if (exclusive) return 'taken'
      await asked(async () => { await storeFs().writeFile(pathOf(name), data) })
      return { name }
    }
    throw new Error('the folder of symbolic link entries holds too many entries for one path')
  } catch (error) {
    throw storeError(error)
  }
}

/** Removes the entry file `name` if it is still `key`'s: a name another key took after this realm read it is left alone. */
export async function removeEntry (name: string, key: string): Promise<void> {
  try {
    if ((await readRaw(name))?.path !== key) return
    await asked(async () => { await storeFs().rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
  }
}

// ---- Synchronous, over the synchronous twin -------------------------------------------------------------------------

export function listStoreSync (twin: SyncOrivonFs): readonly string[] {
  try {
    return retriedSync(() => twin.readdir(LINK_DIR))
  } catch (error) {
    if (isMissing(error)) return []
    throw storeError(error)
  }
}

function readRawSync (twin: SyncOrivonFs, name: string): LinkEntry | undefined {
  try {
    return parseEntry(retriedSync(() => twin.readFile(pathOf(name))))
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

function writeAllSync (handle: SyncFileHandleWire, data: Uint8Array): void {
  let written = 0
  while (written < data.length) {
    const wrote = retriedSync(() => handle.write({ position: written, data: data.subarray(written) }))
    if (wrote <= 0) throw new Error('the shim could not write a link entry')
    written += wrote
  }
}

/**
 * `createFile` over the twin. A Worker's twin opens with `wx`. The page's has no `open`, so it looks and then writes: two
 * realms making the same name at the same instant may both pass the look, as two processes on one disk would.
 */
function createFileSync (twin: SyncOrivonFs, name: string, data: Uint8Array): boolean {
  const path = pathOf(name)
  if (twin.open === undefined) {
    try {
      retriedSync(() => twin.stat(path))
      return false
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    retriedSync(() => { twin.writeFile(path, data) })
    return true
  }
  const open = twin.open.bind(twin)
  let handle: SyncFileHandleWire
  try {
    handle = retriedSync(() => open(path, 'wx'))
  } catch (error) {
    if (isExists(error)) return false
    throw error
  }
  try {
    writeAllSync(handle, data)
  } catch (error) {
    try { handle.close() } catch { /* the write's own failure is the one to report */ }
    try { retriedSync(() => { twin.rm(path) }) } catch { /* as above */ }
    throw error
  }
  handle.close()
  return true
}

/** `createEntry`, blocking. */
export function createEntrySync (twin: SyncOrivonFs, key: string, target: string, exclusive: boolean, marks: LinkMarks = {}): { readonly name: string } | 'taken' {
  const data = encodeEntry({ path: key, target, ...marks })
  let folderMade = false
  try {
    for (let index = 0; index < MAX_SERIES; index += 1) {
      const name = nameAt(key, index)
      let created: boolean
      try {
        created = createFileSync(twin, name, data)
      } catch (error) {
        if (!isMissing(error) || folderMade) throw error
        retriedSync(() => { twin.mkdir(LINK_DIR, { recursive: true }) })
        folderMade = true
        index -= 1
        continue
      }
      if (created) return { name }
      if (readRawSync(twin, name)?.path !== key) continue
      if (exclusive) return 'taken'
      retriedSync(() => { twin.writeFile(pathOf(name), data) })
      return { name }
    }
    throw new Error('the folder of symbolic link entries holds too many entries for one path')
  } catch (error) {
    throw storeError(error)
  }
}

/** `removeEntry`, blocking. */
export function removeEntrySync (twin: SyncOrivonFs, name: string, key: string): void {
  try {
    if (readRawSync(twin, name)?.path !== key) return
    retriedSync(() => { twin.rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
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

export function readRecordFileSync (twin: SyncOrivonFs, name: string): { readonly path: string, readonly record: FileRecord } | undefined {
  try {
    return parseRecord(retriedSync(() => twin.readFile(pathOf(name))))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw storeError(error)
  }
}

export async function writeRecordFile (name: string, data: Uint8Array): Promise<void> {
  const write = async (): Promise<void> => { await asked(async () => { await storeFs().writeFile(pathOf(name), data) }) }
  try {
    await write().catch(async (error: unknown) => {
      if (!isMissing(error)) throw error
      await asked(async () => { await storeFs().mkdir(LINK_DIR, { recursive: true }) })
      await write()
    })
  } catch (error) {
    throw storeError(error)
  }
}

export function writeRecordFileSync (twin: SyncOrivonFs, name: string, data: Uint8Array): void {
  const write = (): void => { retriedSync(() => { twin.writeFile(pathOf(name), data) }) }
  try {
    try {
      write()
    } catch (error) {
      if (!isMissing(error)) throw error
      retriedSync(() => { twin.mkdir(LINK_DIR, { recursive: true }) })
      write()
    }
  } catch (error) {
    throw storeError(error)
  }
}

export async function removeRecordFile (name: string): Promise<void> {
  try {
    await asked(async () => { await storeFs().rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
  }
}

export function removeRecordFileSync (twin: SyncOrivonFs, name: string): void {
  try {
    retriedSync(() => { twin.rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
  }
}

/** The entry that holds `key`, looked for through the names of its series. */
export async function entryOf (key: string): Promise<LinkEntry | undefined> {
  for (let index = 0; index < MAX_SERIES; index += 1) {
    const found = await readEntry(nameAt(key, index))
    if (found === undefined) return undefined
    if (found.path === key) return found
  }
  return undefined
}

export function entryOfSync (twin: SyncOrivonFs, key: string): LinkEntry | undefined {
  for (let index = 0; index < MAX_SERIES; index += 1) {
    const found = readEntrySync(twin, nameAt(key, index))
    if (found === undefined) return undefined
    if (found.path === key) return found
  }
  return undefined
}
