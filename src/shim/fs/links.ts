// Symbolic links, kept by the shim itself: orivon.fs has none. A link is two things, a zero-length regular file at the
// link's path (so the parent's listing, a rename and a removal work through orivon.fs untouched) and an entry file of its
// own in a folder at the app's root (link-store.ts). A path is a link only while both exist. `followLinks` substitutes the
// links into a path component by component, in memory, before paths.ts confines the result, so a link whose target
// leaves the app's files fails as any such path fails. README.md's Design notes, "Symbolic links", has the rest.
//
// Each realm (the page, a Worker) holds the links in memory, lists the folder at its first fs call and reads the entries it
// finds, over the same orivon.fs calls the rest of `fs` uses. A change writes or removes only the entry files of its own
// links, so no realm ever rewrites another realm's: two realms making links at once keep them all. A realm learns of a link
// another realm made when a `stat` or `lstat` meets an empty file it has no entry for, and then reads only the entry files
// it has not read.

import { normalize } from 'path/posix'
import { announceStore, listenStore, onStore } from './notices.js'
import { noteListed } from './records.js'
import { keyOf, under } from './store-keys.js'
import type { FileStat } from '../../contracts/handles.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { fsError } from './errors.js'
import {
  createEntry, createEntrySync, isEntryName, listStore, listStoreSync, readEntry, readEntrySync, removeEntry, removeEntrySync,
  type LinkEntry
} from './link-store.js'
import { syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'

/** Node's own bound on the links one path may pass through (Linux's). */
const MAX_FOLLOWED = 40
/** The empty files this realm has looked at since its links last changed; past this many it forgets them. */
const SEEN_LIMIT = 4096

/** A change to the entry files that can be made twice with the same result, so one that failed halfway is made again from the start. */
type Change =
  | { readonly kind: 'set', readonly key: string, readonly target: string }
  | { readonly kind: 'drop', readonly key: string }
  | { readonly kind: 'dropUnder', readonly key: string }

/** The links this realm holds: key (a path from the app's root) to target as written. */
const entries = new Map<string, string>()
/** The entry files this realm has read or made, by name, to the key each holds: a listing's other names are the ones to read. */
const entryNames = new Map<string, string>()
let loaded = false
let loading: Promise<void> | undefined
/** Changes made in memory that the entry files do not hold yet. */
let pending: Change[] = []
/** Paths whose empty file this realm has seen and found no link for since its links last changed. */
const seenPlain = new Set<string>()
let writing: Promise<unknown> = Promise.resolve()
let rereading: Promise<void> | undefined

function applyChange (links: Map<string, string>, change: Change): void {
  if (change.kind === 'set') {
    links.set(change.key, change.target)
  } else if (change.kind === 'drop') {
    links.delete(change.key)
  } else {
    for (const key of [...links.keys()]) if (under(key, change.key)) links.delete(key)
  }
}

export { keyOf }

// A link another realm made or removed is taken as it is told; this realm's own unwritten changes stay on top.
onStore((change) => {
  if (change.kind !== 'link') return
  if (change.target !== null) {
    entryNames.set(change.name, change.path)
    entries.set(change.path, change.target)
  } else if (entryNames.get(change.name) === change.path) {
    entryNames.delete(change.name)
    entries.delete(change.path)
  } else {
    return
  }
  for (const own of pending) applyChange(entries, own)
  seenPlain.clear()
})

function commit (change: Change): void {
  applyChange(entries, change)
  pending.push(change)
  seenPlain.clear()
}

// ---- Reading the entry files --------------------------------------------------------------------------------------

interface Found {
  readonly name: string
  readonly entry: LinkEntry
}

/**
 * Adds what entry files say to the links this realm holds, then puts its own unwritten changes back on top. The files are
 * remembered either way; a key `leaving` picks is one a removal is about to take away, so it is not added.
 */
function learn (found: readonly Found[], leaving?: (key: string) => boolean): void {
  let added = false
  for (const { name, entry } of found) {
    entryNames.set(name, entry.path)
    if (leaving?.(entry.path) === true || entries.has(entry.path)) continue
    entries.set(entry.path, entry.target)
    added = true
  }
  if (!added) return
  for (const change of pending) applyChange(entries, change)
  seenPlain.clear()
}

/** The entry files in the folder this realm has not read, read. One that is gone, or not yet written whole, is not among them. */
async function readNew (): Promise<Found[]> {
  const names = await listStore()
  noteListed(names)
  const fresh = names.filter((name) => isEntryName(name) && !entryNames.has(name))
  const read = await Promise.all(fresh.map(async (name) => ({ name, entry: await readEntry(name) })))
  return read.flatMap(({ name, entry }) => (entry === undefined ? [] : [{ name, entry }]))
}

function readNewSync (twin: SyncOrivonFs): Found[] {
  const found: Found[] = []
  const names = listStoreSync(twin)
  noteListed(names)
  for (const name of names) {
    if (!isEntryName(name) || entryNames.has(name)) continue
    const entry = readEntrySync(twin, name)
    if (entry !== undefined) found.push({ name, entry })
  }
  return found
}

/** Lists the folder once, at this realm's first path call, and reads what is in it. */
export async function loadTable (): Promise<void> {
  if (loaded) return
  listenStore()
  loading ??= readNew().then(
    (found) => {
      learn(found)
      loaded = true
    },
    (error: unknown) => { loading = undefined; throw error }
  )
  await loading
}

/**
 * loadTable's synchronous twin, over the synchronous channel. Without one the folder cannot be listed: the realm goes on
 * with the links it already holds (an asynchronous call loads them), and `readFileSync` and `existsSync`, the two calls
 * that work without a channel, follow those.
 */
export function loadTableSync (): void {
  if (loaded) return
  const twin = trySyncFs()
  if (twin === undefined) return
  listenStore()
  learn(readNewSync(twin))
  loaded = true
}

/** Whether this realm knows of any link: with none, resolving a path costs nothing. */
export function hasLinks (): boolean {
  return entries.size > 0
}

/** Reads the folder again, for an empty file this realm has no entry for: another realm may have made the link since. A failure leaves what is known as it is. */
async function reread (): Promise<void> {
  rereading ??= (async () => {
    try {
      learn(await readNew())
    } catch {
      // The stat that asked still answers; the folder is asked again at the next empty file.
    } finally {
      rereading = undefined
    }
  })()
  await rereading
}

function rereadSync (): void {
  const twin = trySyncFs()
  if (twin === undefined) return
  try {
    learn(readNewSync(twin))
  } catch {
    // As reread: the folder is asked again at the next empty file.
  }
}

// ---- Writing the entry files --------------------------------------------------------------------------------------

/** The entry files this realm knows for the keys `matches` picks, as name and key. */
function filesOf (matches: (key: string) => boolean): Array<readonly [string, string]> {
  return [...entryNames].filter(([, key]) => matches(key))
}

const matchesChange = (change: Change & { readonly kind: 'drop' | 'dropUnder' }): ((key: string) => boolean) =>
  change.kind === 'drop' ? (key) => key === change.key : (key) => under(key, change.key)

function told (name: string, key: string, target: string): void {
  entryNames.set(name, key)
  announceStore({ kind: 'link', name, path: key, target })
}

/** Makes one change on the entry files. A `dropUnder` first learns of the entries other realms made under the folder since this one looked, so they go too. */
async function applyOp (op: Change): Promise<void> {
  if (op.kind === 'set') {
    const made = await createEntry(op.key, op.target, false)
    if (made !== 'taken') told(made.name, op.key, op.target)
    return
  }
  if (op.kind === 'dropUnder') learn(await readNew(), (key) => under(key, op.key))
  for (const [name, key] of filesOf(matchesChange(op))) {
    await removeEntry(name, key)
    entryNames.delete(name)
    announceStore({ kind: 'link', name, path: key, target: null })
  }
}

function applyOpSync (twin: SyncOrivonFs, op: Change): void {
  if (op.kind === 'set') {
    const made = createEntrySync(twin, op.key, op.target, false)
    if (made !== 'taken') told(made.name, op.key, op.target)
    return
  }
  if (op.kind === 'dropUnder') learn(readNewSync(twin), (key) => under(key, op.key))
  for (const [name, key] of filesOf(matchesChange(op))) {
    removeEntrySync(twin, name, key)
    entryNames.delete(name)
    announceStore({ kind: 'link', name, path: key, target: null })
  }
}

/** Makes the pending changes, in order. One that fails stops there, and it and those after it stay pending for the next write. */
async function applyPending (): Promise<void> {
  if (pending.length === 0) return
  const batch = pending
  pending = []
  let done = 0
  try {
    for (const op of batch) {
      await applyOp(op)
      done += 1
    }
  } catch (error) {
    pending = [...batch.slice(done), ...pending]
    throw error
  }
}

function applyPendingSync (twin: SyncOrivonFs): void {
  const batch = pending
  pending = []
  let done = 0
  try {
    for (const op of batch) {
      applyOpSync(twin, op)
      done += 1
    }
  } catch (error) {
    pending = [...batch.slice(done), ...pending]
    throw error
  }
}

/** Runs `task` after the writes this realm queued before it. */
async function afterWrites<T> (task: () => Promise<T>): Promise<T> {
  const result = writing.then(task, task)
  writing = result.catch(() => {})
  return await result
}

/** Writes this realm's pending changes to the entry files, after the writes queued before. */
export async function flushTable (): Promise<void> {
  await afterWrites(applyPending)
}

/** flushTable's synchronous twin: it runs at once, so a change made by an asynchronous call still waiting is written with it. */
export function flushTableSync (api: string): void {
  if (pending.length === 0) return
  applyPendingSync(syncFs(api))
}

/**
 * Makes the entry of a new link, after the changes pending: its own file, made exclusively where the call allows it, so a
 * link another realm made is never overwritten. `false` when another realm already holds an entry for `key`. An entry this
 * realm itself still holds for `key` belongs to a link whose file is gone (the caller found the path free), and is replaced.
 */
export async function makeLink (key: string, target: string): Promise<boolean> {
  return await afterWrites(async () => {
    await applyPending()
    if (entries.has(key)) {
      await applyOp({ kind: 'drop', key })
      entries.delete(key)
    }
    const made = await createEntry(key, target, true)
    if (made === 'taken') return false
    told(made.name, key, target)
    entries.set(key, target)
    seenPlain.clear()
    return true
  })
}

/** makeLink, blocking. */
export function makeLinkSync (api: string, key: string, target: string): boolean {
  const twin = syncFs(api)
  if (pending.length > 0) applyPendingSync(twin)
  if (entries.has(key)) {
    applyOpSync(twin, { kind: 'drop', key })
    entries.delete(key)
  }
  const made = createEntrySync(twin, key, target, true)
  if (made === 'taken') return false
  told(made.name, key, target)
  entries.set(key, target)
  seenPlain.clear()
  return true
}

// ---- Changes ------------------------------------------------------------------------------------------------------

export function linkAt (key: string): string | undefined {
  return entries.get(key)
}

/** Whether this realm holds a link at `key` or anything inside it. */
export function touchesLinks (key: string): boolean {
  for (const name of entries.keys()) if (under(name, key)) return true
  return false
}

export function dropLink (key: string): void {
  commit({ kind: 'drop', key })
}

/** `key` and everything inside it, for a removal. */
export function dropLinksUnder (key: string): void {
  commit({ kind: 'dropUnder', key })
}

/** A rename: the links at and inside `from` go to `to`, and any at or inside `to` are gone. The new entries are made before the old ones are removed. */
export function moveLinks (from: string, to: string): void {
  if (from === to) return
  const moved = [...entries].filter(([key]) => under(key, from))
  commit({ kind: 'dropUnder', key: to })
  for (const [key, target] of moved) commit({ kind: 'set', key: `${to}${key.slice(from.length)}`, target })
  commit({ kind: 'dropUnder', key: from })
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
 * The target of the link whose file at `key` has this `stat`, or `undefined` when it is not one. An entry for a path whose
 * file is not empty any more is stale, and is dropped (its file removed with the next change). An empty file this realm has
 * no entry for may be a link another realm made, so the folder is read again for entries it has not read, once for each such
 * path until the links change.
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

/** A path that was followed ended at an empty file: whether the entries, read again, now name it, so the path is resolved once more. */
export async function meetsNewLink (key: string, stat: FileStat): Promise<boolean> {
  if (!isEmptyFile(stat) || entries.has(key) || seenPlain.has(key)) return false
  return (await linkTargetOf(key, stat)) !== undefined
}

export function meetsNewLinkSync (key: string, stat: FileStat): boolean {
  if (!isEmptyFile(stat) || entries.has(key) || seenPlain.has(key)) return false
  return linkTargetOfSync(key, stat) !== undefined
}

/**
 * Reads the folder again, once for each path until the links change, for an outcome a link this realm does not know yet
 * would explain (no bytes read, `ENOTDIR`): whether it now holds any.
 */
export async function learnLinks (key: string): Promise<boolean> {
  if (seenPlain.has(key)) return false
  await reread()
  remember(key)
  return entries.size > 0
}

export function learnLinksSync (key: string): boolean {
  if (seenPlain.has(key)) return false
  rereadSync()
  remember(key)
  return entries.size > 0
}

/** A path's file is gone: its entry need not be kept. */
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
