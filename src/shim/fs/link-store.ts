// The entry files of the symbolic links the shim keeps (links.ts): one small file per link, in a folder at the app's root,
// so a realm (the page, a Worker) that makes or removes a link touches only that link's file and never rewrites another
// realm's. An entry is `{"version":1,"path":"<the link's key>","target":"<target as written>"}`, named by link-entry-name.ts
// from its key. Where two keys share a name the next free `<name>-<n>` is used, and `path` says whose each file is.
//
// This file is the disk side only: every function asks `orivon.fs` (or its synchronous twin) and answers what it
// found, and links.ts decides what a realm makes of it. The asynchronous functions queue and retry as the rest of
// `fs` does; the `*Sync` ones take the twin the caller already holds. An error is thrown Node-shaped, saying where the
// shim keeps its links, since the app never named this folder.

import type { OrivonFs } from '../../contracts/capability-api.js'
import type { FileHandle } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { entryNameFor } from './link-entry-name.js'
import { toFsError } from './errors.js'
import { retriedSync, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'

/** The orivon.fs a host names for the entry files, where the realm has no `orivon` of its own (a WASIX program's Worker). */
let named: OrivonFs | undefined

export function useLinkFs (fs: OrivonFs): void {
  named = fs
}

/** Whether a host named the fs, for a realm that has no `orivon` of its own. */
export function hasNamedLinkFs (): boolean { return named !== undefined }

const linkFs = (): OrivonFs => named ?? getOrivon().fs

/** The folder of entry files, at the app's root. Nothing lists the root, so no listing shows it. */
export const LINK_DIR = '.orivon-shim-links'

/** What an entry file says: the key of the link (a path from the app's root) and its target as written. */
export interface LinkEntry {
  readonly path: string
  readonly target: string
}

/** The names tried for one key before giving up: only a folder filled with entries of other keys gets near it. */
const MAX_SERIES = 1024

const ENTRY_NAME = /^[0-9a-f]{16}(-[1-9][0-9]*)?$/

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
  return new TextEncoder().encode(JSON.stringify({ version: 1, path: entry.path, target: entry.target }))
}

/** The entry a file holds, or `undefined` for one that is not (yet) a whole entry: another realm may be between making the file and writing it. */
export function parseEntry (bytes: Uint8Array): LinkEntry | undefined {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { version?: unknown, path?: unknown, target?: unknown } | null
    if (parsed?.version !== 1 || typeof parsed.path !== 'string' || parsed.path === '' || typeof parsed.target !== 'string') return undefined
    return { path: parsed.path, target: parsed.target }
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

/** The entry files in the folder: none when it is not there yet. */
export async function listEntries (): Promise<string[]> {
  try {
    return (await asked(async () => await linkFs().readdir(LINK_DIR))).filter(isEntryName)
  } catch (error) {
    if (isMissing(error)) return []
    throw storeError(error)
  }
}

async function readRaw (name: string): Promise<LinkEntry | undefined> {
  try {
    return parseEntry(await asked(async () => await linkFs().readFile(pathOf(name))))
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
  const fs = linkFs()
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
export async function createEntry (key: string, target: string, exclusive: boolean): Promise<{ readonly name: string } | 'taken'> {
  const data = encodeEntry({ path: key, target })
  let folderMade = false
  try {
    for (let index = 0; index < MAX_SERIES; index += 1) {
      const name = nameAt(key, index)
      let created: boolean
      try {
        created = await createFile(name, data)
      } catch (error) {
        if (!isMissing(error) || folderMade) throw error
        await asked(async () => { await linkFs().mkdir(LINK_DIR, { recursive: true }) })
        folderMade = true
        index -= 1
        continue
      }
      if (created) return { name }
      if ((await readRaw(name))?.path !== key) continue
      if (exclusive) return 'taken'
      await asked(async () => { await linkFs().writeFile(pathOf(name), data) })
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
    await asked(async () => { await linkFs().rm(pathOf(name)) })
  } catch (error) {
    if (!isMissing(error)) throw storeError(error)
  }
}

// ---- Synchronous, over the synchronous twin -------------------------------------------------------------------------

export function listEntriesSync (twin: SyncOrivonFs): string[] {
  try {
    return retriedSync(() => twin.readdir(LINK_DIR)).filter(isEntryName)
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
export function createEntrySync (twin: SyncOrivonFs, key: string, target: string, exclusive: boolean): { readonly name: string } | 'taken' {
  const data = encodeEntry({ path: key, target })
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
