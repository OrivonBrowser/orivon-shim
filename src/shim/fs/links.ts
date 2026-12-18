// Symbolic links, kept by the shim itself: orivon.fs has none. A link is two things, a zero-length regular file at the
// link's path (so the parent's listing, a rename and a removal work through orivon.fs untouched) and an entry in a table
// kept in one JSON file at the app's root. A path is a link only while both exist. `followLinks` substitutes the table's
// links into a path component by component, in memory, before paths.ts confines the result, so a link whose target
// leaves the app's files fails as any such path fails. README.md's Design notes, "Symbolic links", has the rest.
//
// Each realm (the page, a Worker) holds the table in memory, reads it at its first fs call, and writes it back whole
// through a queue, over the same orivon.fs calls the rest of `fs` uses. A write reads the file again and applies this
// realm's own changes to what it finds, so a link another realm made in the meantime is kept.

import { normalize } from 'path/posix'
import type { FileStat } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { fsError, toFsError } from './errors.js'
import { retriedSync, syncFs, trySyncFs } from './sync-orivon.js'

/** The table, at the app's root. Nothing lists the root, so no listing shows it. */
export const LINK_TABLE = '.orivon-shim-links.json'

/** Node's own bound on the links one path may pass through (Linux's). */
const MAX_FOLLOWED = 40
/** The empty files this realm has looked at since the table last changed; past this many it forgets them. */
const SEEN_LIMIT = 4096

/** Every change can be made twice with the same result, so a write that lost a race can be made again over what the file holds. */
type Change =
  | { readonly kind: 'set', readonly key: string, readonly target: string }
  | { readonly kind: 'drop', readonly key: string }
  | { readonly kind: 'dropUnder', readonly key: string }

let entries = new Map<string, string>()
let loaded = false
let loading: Promise<void> | undefined
/** Changes made in memory that the file does not hold yet. */
let pending: Change[] = []
/** Paths whose empty file this realm has seen and found no link for since the table last changed. */
const seenPlain = new Set<string>()
let writing: Promise<unknown> = Promise.resolve()
let rereading: Promise<void> | undefined

/** `folder` itself, or a path inside it. */
function under (key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

function applyChange (links: Map<string, string>, change: Change): void {
  if (change.kind === 'set') {
    links.set(change.key, change.target)
  } else if (change.kind === 'drop') {
    links.delete(change.key)
  } else {
    for (const key of [...links.keys()]) if (under(key, change.key)) links.delete(key)
  }
}

function sameLinks (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false
  for (const [key, target] of a) if (b.get(key) !== target) return false
  return true
}

/** Makes `links` (the file's content with this realm's unwritten changes on it) what this realm holds. */
function adopt (links: Map<string, string>): void {
  if (sameLinks(entries, links)) return
  entries = links
  seenPlain.clear()
}

function commit (change: Change): void {
  applyChange(entries, change)
  pending.push(change)
  seenPlain.clear()
}

// ---- The file -----------------------------------------------------------------------------------------------------

function parseTable (bytes: Uint8Array): Map<string, string> {
  const links = new Map<string, string>()
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    const table = (parsed as { version?: unknown, links?: unknown } | null)
    if (table?.version !== 1 || typeof table.links !== 'object' || table.links === null) return links
    for (const [key, target] of Object.entries(table.links)) if (typeof target === 'string') links.set(key, target)
  } catch {
    // A file that is not the table reads as no links; the next write replaces it.
  }
  return links
}

function serializeTable (links: ReadonlyMap<string, string>): Uint8Array {
  const sorted = [...links].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return new TextEncoder().encode(`${JSON.stringify({ version: 1, links: Object.fromEntries(sorted) }, null, 2)}\n`)
}

/** The table's own failures, worded as Node's but saying where they come from, since the app never named this file. */
function tableError (error: unknown): unknown {
  const mapped = toFsError(error, { syscall: 'open', path: LINK_TABLE })
  mapped.message = `${mapped.message} (the file where the shim keeps this app's symbolic links)`
  return mapped
}

/** The table is not there: Node's ENOENT, or the broker's own word for it before it was mapped. */
function isMissing (error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'notFound'
}

async function asked<T> (run: () => Promise<T>): Promise<T> {
  return await fsQueue(async () => await retryLimited(run))
}

async function readTable (): Promise<Map<string, string>> {
  try {
    return parseTable(await asked(async () => await getOrivon().fs.readFile(LINK_TABLE)))
  } catch (error) {
    const mapped = tableError(error)
    if (isMissing(error) || isMissing(mapped)) return new Map()
    throw mapped
  }
}

async function writeTable (links: ReadonlyMap<string, string>): Promise<void> {
  try {
    await asked(async () => { await getOrivon().fs.writeFile(LINK_TABLE, serializeTable(links)) })
  } catch (error) {
    throw tableError(error)
  }
}

/** The page's `readFileSync`, the one synchronous read a realm without a twin has (ADR-0016), or `undefined` where the broker has none. */
function plainReadSync (): (() => Uint8Array) | undefined {
  const fs = getOrivon().fs as { readFileSync?: (path: string) => Uint8Array } | undefined
  const read = fs?.readFileSync
  return typeof read === 'function' ? () => read.call(fs, LINK_TABLE) : undefined
}

/**
 * The table through the synchronous twin's `readFile`, or through `readFileSync` where there is no twin. A broker with
 * neither holds no table to read: its synchronous calls refuse by name.
 */
function readTableSync (): Map<string, string> {
  const twin = trySyncFs()
  const read = twin === undefined ? plainReadSync() : () => twin.readFile(LINK_TABLE)
  if (read === undefined) return new Map()
  try {
    return parseTable(retriedSync(read))
  } catch (error) {
    const mapped = tableError(error)
    if (isMissing(error) || isMissing(mapped)) return new Map()
    throw mapped
  }
}

function writeTableSync (api: string, links: ReadonlyMap<string, string>): void {
  const twin = syncFs(api)
  try {
    retriedSync(() => { twin.writeFile(LINK_TABLE, serializeTable(links)) })
  } catch (error) {
    throw tableError(error)
  }
}

// ---- Loading and writing ------------------------------------------------------------------------------------------

/** Reads the table once, at this realm's first path call. */
export async function loadTable (): Promise<void> {
  if (loaded) return
  loading ??= readTable().then(
    (links) => {
      if (!loaded) { entries = links; loaded = true }
    },
    (error: unknown) => { loading = undefined; throw error }
  )
  await loading
}

/** loadTable's synchronous twin, over the synchronous channel or the page's `readFileSync`. */
export function loadTableSync (): void {
  if (loaded) return
  entries = readTableSync()
  loaded = true
}

/** Whether this realm knows of any link: with none, resolving a path costs nothing. */
export function hasLinks (): boolean {
  return entries.size > 0
}

/** How many times a write that another realm's overwrote is made again over what the file then holds. */
const WRITE_ROUNDS = 4

/**
 * Writes this realm's changes into the file, after the writes queued before: the file is read again and the changes go
 * onto what it holds. Another realm may write between the read and the write, so the file is read once more and the
 * changes are made again over what it holds when it is not what was written.
 */
export async function flushTable (): Promise<void> {
  const run = async (): Promise<void> => {
    if (pending.length === 0) return
    const batch = pending
    pending = []
    try {
      let links = new Map<string, string>()
      for (let round = 0; round < WRITE_ROUNDS; round += 1) {
        links = await readTable()
        for (const change of batch) applyChange(links, change)
        await writeTable(links)
        if (sameLinks(await readTable(), links)) break
      }
      for (const change of pending) applyChange(links, change)
      adopt(links)
    } catch (error) {
      pending = [...batch, ...pending]
      throw error
    }
  }
  const result = writing.then(run, run)
  writing = result.catch(() => {})
  await result
}

/** flushTable's synchronous twin: it runs at once, so a change made by an asynchronous call still waiting is written with it. */
export function flushTableSync (api: string): void {
  if (pending.length === 0) return
  const batch = pending
  pending = []
  try {
    let links = new Map<string, string>()
    for (let round = 0; round < WRITE_ROUNDS; round += 1) {
      links = readTableSync()
      for (const change of batch) applyChange(links, change)
      writeTableSync(api, links)
      if (sameLinks(readTableSync(), links)) break
    }
    adopt(links)
  } catch (error) {
    pending = [...batch, ...pending]
    throw error
  }
}

/** Reads the file again, for an empty file the table does not name: another realm may have made the link since. A failure leaves what is known as it is. */
async function reread (): Promise<void> {
  rereading ??= (async () => {
    try {
      const links = await readTable()
      for (const change of pending) applyChange(links, change)
      adopt(links)
    } catch {
      // The stat that asked still answers; the table is asked again at the next empty file.
    } finally {
      rereading = undefined
    }
  })()
  await rereading
}

function rereadSync (): void {
  try {
    const links = readTableSync()
    for (const change of pending) applyChange(links, change)
    adopt(links)
  } catch {
    // As reread: the table is asked again at the next empty file.
  }
}

// ---- Changes ------------------------------------------------------------------------------------------------------

/** `confined` as the table names it: no `./`, no trailing slash, and not the root. */
export function keyOf (confined: string): string {
  return normalize(confined).replace(/^\.\//, '').replace(/(.)\/+$/, '$1')
}

export function linkAt (key: string): string | undefined {
  return entries.get(key)
}

/** Whether the table names `key` or anything inside it. */
export function touchesLinks (key: string): boolean {
  for (const name of entries.keys()) if (under(name, key)) return true
  return false
}

export function addLink (key: string, target: string): void {
  commit({ kind: 'set', key, target })
}

export function dropLink (key: string): void {
  commit({ kind: 'drop', key })
}

/** `key` and everything inside it, for a removal. */
export function dropLinksUnder (key: string): void {
  commit({ kind: 'dropUnder', key })
}

/** A rename: the links at and inside `from` go to `to`, and any at or inside `to` are gone. */
export function moveLinks (from: string, to: string): void {
  const moved = [...entries].filter(([key]) => under(key, from))
  commit({ kind: 'dropUnder', key: to })
  commit({ kind: 'dropUnder', key: from })
  for (const [key, target] of moved) commit({ kind: 'set', key: `${to}${key.slice(from.length)}`, target })
}

// ---- Telling a link from a file -----------------------------------------------------------------------------------

function isEmptyFile (stat: FileStat): boolean {
  return stat.isFile && stat.size === 0
}

function remember (key: string): void {
  if (seenPlain.size >= SEEN_LIMIT) seenPlain.clear()
  seenPlain.add(key)
}

/**
 * The target of the link whose file at `key` has this `stat`, or `undefined` when it is not one. The table naming a
 * path whose file is not empty any more is stale, and is dropped (written with the next change). An empty file the table
 * does not name may be a link another realm made, so the table is read again, once for each such path until it changes.
 */
export async function linkTargetOf (key: string, stat: FileStat): Promise<string | undefined> {
  if (!isEmptyFile(stat)) {
    if (entries.has(key)) dropLink(key)
    return undefined
  }
  const known = entries.get(key)
  if (known !== undefined || seenPlain.has(key)) return known
  await reread()
  remember(key)
  return entries.get(key)
}

export function linkTargetOfSync (key: string, stat: FileStat): string | undefined {
  if (!isEmptyFile(stat)) {
    if (entries.has(key)) dropLink(key)
    return undefined
  }
  const known = entries.get(key)
  if (known !== undefined || seenPlain.has(key)) return known
  rereadSync()
  remember(key)
  return entries.get(key)
}

/** A path that was followed ended at an empty file: whether the table, read again, now names it, so the path is resolved once more. */
export async function meetsNewLink (key: string, stat: FileStat): Promise<boolean> {
  if (!isEmptyFile(stat) || entries.has(key) || seenPlain.has(key)) return false
  return (await linkTargetOf(key, stat)) !== undefined
}

export function meetsNewLinkSync (key: string, stat: FileStat): boolean {
  if (!isEmptyFile(stat) || entries.has(key) || seenPlain.has(key)) return false
  return linkTargetOfSync(key, stat) !== undefined
}

/** A path's file is gone: the table need not keep it. */
export function forgetMissing (key: string): void {
  if (entries.has(key)) dropLink(key)
}

// ---- Following ----------------------------------------------------------------------------------------------------

/** A path with its links substituted: where it leads inside the app's files (relative to the root, `.` for the root), or that it leaves them. */
export type Followed = { readonly inside: string } | { readonly outside: string }

function partsOf (text: string): string[] {
  return text.split('/').filter((part) => part !== '' && part !== '.')
}

/** Whether `text` names anything below the app's root, so a link could be in it: the root alone has nothing to look up. */
export function namesAnything (text: string): boolean {
  return (text.startsWith('/') ? belowRoot(text) ?? [text] : partsOf(text)).length > 0
}

/** The components of an absolute path under the virtual root, or `undefined` for one outside it. */
function belowRoot (absolute: string): string[] | undefined {
  const path = normalize(absolute).replace(/(.)\/+$/, '$1')
  if (path === VIRTUAL_ROOT) return []
  return path.startsWith(`${VIRTUAL_ROOT}/`) ? partsOf(path.slice(VIRTUAL_ROOT.length)) : undefined
}

/**
 * `text` with each link in it replaced by its target, left to right, as Node's own resolution does: a `..` is the folder the
 * path has reached, which after a link is its target's parent. A relative target resolves against the link's folder, an
 * absolute one is a guest path. `followLast` false leaves the last component alone. `undefined` when no link was met, so the
 * caller keeps the path exactly as written. The result never holds a `..`, and one that leaves the app's files says so; it
 * is the caller's confinement that refuses it.
 */
export function followLinks (text: string, followLast: boolean, syscall: string): Followed | undefined {
  if (entries.size === 0) return undefined
  const queue = text.startsWith('/') ? belowRoot(text) : partsOf(text)
  if (queue === undefined) return undefined
  const done: string[] = []
  let followed = 0
  let met = false
  while (queue.length > 0) {
    const part = queue.shift() as string
    if (part === '..') {
      if (done.length === 0) return { outside: '..' }
      done.pop()
      continue
    }
    done.push(part)
    if (queue.length === 0 && !followLast) break
    const target = entries.get(done.join('/'))
    if (target === undefined) continue
    met = true
    if ((followed += 1) > MAX_FOLLOWED) throw fsError('ELOOP', 'too many symbolic links encountered', syscall, text)
    done.pop()
    if (!target.startsWith('/')) {
      queue.unshift(...partsOf(target))
      continue
    }
    const inside = belowRoot(target)
    if (inside === undefined) return { outside: [normalize(target).replace(/(.)\/+$/, '$1'), ...queue].join('/') }
    done.length = 0
    queue.unshift(...inside)
  }
  return met ? { inside: done.length === 0 ? '.' : done.join('/') } : undefined
}
