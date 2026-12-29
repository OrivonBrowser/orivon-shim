// Symbolic links and the names of hard links, kept by the shim itself: orivon.fs has neither. A link is two things, a
// zero-length regular file at the link's path (so the parent's listing works through orivon.fs untouched) and an entry file
// of its own in a folder at the app's root (link-store.ts). A path is a link only while both exist. `followLinks` substitutes
// the links into a path component by component, in memory, before paths.ts confines the result, so a link whose target
// leaves the app's files fails as any such path fails. README.md's Design notes, "The link store", has the rest.
//
// Each realm (the page, a Worker) holds the links in memory, lists the folder at its first fs call and reads the entries it
// finds. This file is that table: how it is read, how it catches up with what other realms changed, and how a path goes
// through it. The changes are link-changes.ts's, made one at a time under the token of link-lock.ts, whose state is what
// a realm asks to learn whether its table is still true: always for a site that has made a hard link, and for any other
// only where an empty file could be a link nobody told this realm of.

import { normalize } from 'path/posix'
import { listenStore, onStore } from './notices.js'
import { arrived as arrivedFromOutside, kept, onTold } from './outside.js'
import { noteListed } from './records.js'
import { dataIdOf, dataKeyOf, hardNames, keyOf, under } from './store-keys.js'
import type { FileStat } from '../../contracts/handles.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { fsError } from './errors.js'
import { isEntryName, listStore, listStoreSync, readEntry, readEntrySync, servedAt, type LinkEntry } from './link-store.js'
import { linkOfChange, LOCK_NAME, lockIsThere, stateNow, stateNowSync, type Change, type State } from './link-lock.js'
import { renameOpenFiles } from './open-files.js'
import { trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import { orivonIfAny } from '../orivon-global.js'
import { STORE_SHARED, type SharesNames } from '../worker/sync-channel.js'

/** Node's own bound on the links one path may pass through (Linux's). */
const MAX_FOLLOWED = 40
/** The empty files this realm has looked at since its links last changed; past this many it forgets them. */
const SEEN_LIMIT = 4096

/** What a link leads to, with the marks of a hard link's name (link-store.ts's LinkEntry). */
export type Link = Omit<LinkEntry, 'path'>

/** A link with the name of its entry file. */
export type Entry = Link & { readonly file: string }

/** The links this realm holds: key (a path from the app's root) to what it leads to. */
const entries = new Map<string, Entry>()
/** Entries whose file is not a link's any more (it is gone, or holds bytes): they lead nowhere, and the next change removes them. */
const dead = new Map<string, Entry>()
let loaded = false
let loading: Promise<void> | undefined
/** The state of the store (link-lock.ts) these tables are true of; none while the store has never been changed. */
let known: Pick<State, 'gen' | 'seq'> | undefined
/** The site has made a hard link: names share bytes, so what this realm holds is checked where it is used. */
let shared = false
/** Another realm said it changed the store since: the next path call catches up first. */
let behind = false
/** Goes up with every change of the tables, for a caller that wants to know whether there was one. */
let version = 0
/** Paths whose empty file this realm has seen and found no link for since its links last changed. */
const seenPlain = new Set<string>()

export { keyOf }

export const linkOf = ({ target, hard, soft }: Link): Link =>
  hard === undefined ? { target } : { target, hard, ...(soft === true ? { soft: true } : {}) }

// ---- The tables, for link-changes.ts ----------------------------------------------------------------------------------

export const liveEntries = (): ReadonlyMap<string, Entry> => entries
export const deadEntries = (): ReadonlyMap<string, Entry> => dead
export const entryAt = (key: string): Entry | undefined => entries.get(key)
export const tableVersion = (): number => version
/** Whether what was asked for at `since` still speaks of the tables as they are: an answer older than a change to them buries nothing. */
const current = (since: number | undefined): boolean => since === undefined || since === version

/** The names of the group `id` that lead to its bytes. */
export function namesOf (id: string): string[] {
  return [...entries].filter(([, link]) => link.hard === id).map(([key]) => key)
}

/** Whether this realm must ask before it trusts what it holds: the site has made a hard link. `told` when a Worker it serves says so. */
export function isShared (told?: true): boolean {
  if (!shared && (told === true || (orivonIfAny() as { [STORE_SHARED]?: boolean } | undefined)?.[STORE_SHARED] === true)) {
    lockIsThere()
    shared = true
    behind = true
  }
  return shared
}

/** The store is in `state`, which this realm's own change is about to leave: it asks from now on where names share bytes. */
export function heardOf (state: State): void {
  lockIsThere()
  shared ||= state.hard
}

/**
 * The store is asked at the next path, though these tables are what was last heard of it: a program had its turn from another realm's, whose last links may
 * not have been told of yet, or this realm heard from a child, or made a link that is to be written out before its files are looked at (link-changes.ts, `completing`).
 */
export function askNext (): void { if (shared) behind = true }
onTold(askNext)

/** What this realm tells the Workers it serves, with each answer, and the realm that serves it, with each call. */
;(globalThis as SharesNames)[STORE_SHARED] = isShared

function touched (): void {
  version += 1
  seenPlain.clear()
}

/** The paths that began or ceased to be a name of a hard link: when, by `version`, and of which. Past a bound all are forgotten, and count as changed then. */
const renamed = new Map<string, { readonly at: number, readonly id: string }>()
let renamedFrom = 0

function noteName (path: string, id: string): void {
  if (renamed.size >= SEEN_LIMIT) {
    renamed.clear()
    renamedFrom = version
  }
  renamed.set(path, { at: version, id })
}

const followers = new Set<(from: string, to: string) => void>()

/** Tells `listener` whenever the bytes at one path are found at another because a hard link was made or was one name's again: to and from its hidden file. */
export function onBytesMoved (listener: (from: string, to: string) => void): void { followers.add(listener) }

/** What had the file at `from` open has it at `to`. */
function bytesMoved (from: string, to: string): void {
  renameOpenFiles(from, to)
  for (const follower of followers) follower(from, to)
}

const sharedId = (link: Link | undefined): string | undefined => link?.soft === true ? undefined : link?.hard

/** Whether `key` was made a name of a hard link, or ceased to be one, since `tableVersion()` was `since`, or may have been: what a call found there may have been the name's empty file. */
export const wasNameSince = (key: string, since: number): boolean => Math.max(renamed.get(key)?.at ?? 0, renamedFrom) > since

/** The hard link `key` is a name of, or was last. */
export const lastGroupOf = (key: string): string | undefined => sharedId(entries.get(key)) ?? renamed.get(key)?.id

/** The path that was the last name of the group `id`, which is no more: its bytes went back there. */
export function lastNameOf (id: string): string | undefined {
  const names = [...renamed].filter(([, was]) => was.id === id)
  return names.sort(([, a], [, b]) => b.at - a.at)[0]?.[0]
}

/** One change of the store, made in memory. */
export function take (change: Change): void {
  const { name, path } = change
  const before = entries.get(path) ?? dead.get(path)
  const link = linkOfChange(change)
  if (link !== undefined) {
    dead.delete(path)
    entries.set(path, { ...link, file: name })
    kept(path)
    if (link.hard !== undefined && link.soft !== true) bytesMoved(path, dataKeyOf(link.hard))
  } else if (before?.file === name) {
    entries.delete(path)
    dead.delete(path)
    // The last name of a group is dropped when the bytes went back under it.
    if (before.hard !== undefined && before.soft !== true && namesOf(before.hard).length === 0) bytesMoved(dataKeyOf(before.hard), path)
  }
  touched()
  const id = sharedId(entries.get(path)) ?? sharedId(before)
  if (id !== undefined) noteName(path, id)
}

/** The entry of `key` leads nowhere: its file is gone, or is not empty. */
export function bury (key: string): void {
  const entry = entries.get(key)
  if (entry === undefined) return
  entries.delete(key)
  dead.set(key, entry)
  touched()
}

/** Brings the tables to `state` with the changes it lists. `false` when it lists too few of them: the entries are read again. */
export function advance (state: State): boolean {
  if (known === undefined || state.gen !== known.gen) return false
  const { seq } = known
  if (state.seq > seq) {
    const missed = state.log.filter(([at]) => at > seq)
    if (missed.length !== state.seq - seq) return false
    for (const [, change] of missed) take(change)
    known = { gen: state.gen, seq: state.seq }
  }
  shared ||= state.hard
  behind = false
  return true
}

/** Whether these tables hold what a notice of another realm tells of. */
export const isKnown = ({ gen, seq }: Pick<State, 'gen' | 'seq'>): boolean => known !== undefined && known.gen === gen && known.seq >= seq

/** The paths whose names or bytes changed between what these tables hold and `state`; undefined where the store's list of changes does not say. */
export function changedBefore (state: State): string[] | undefined {
  if (known === undefined || state.gen !== known.gen || state.seq < known.seq) return undefined
  const { seq } = known
  const missed = state.log.filter(([at]) => at > seq)
  if (missed.length !== state.seq - seq) return undefined
  return missed.flatMap(([, { path, hard }]) => {
    const id = hard ?? sharedId(entries.get(path) ?? dead.get(path))
    return id === undefined ? [path] : [path, dataKeyOf(id)]
  })
}

/** Another realm made this one's change and left the store in `state`; `false` when the entries have to be read again. */
export function arrived (state: State): boolean {
  heardOf(state)
  const caughtUp = advance(state)
  behind = !caughtUp
  return caughtUp
}

/** The tables as the entry files `found` say, true of `state`. */
export function replaceAll (found: ReadonlyArray<readonly [string, LinkEntry]>, state: State | undefined): void {
  const before = new Map(entries)
  entries.clear()
  dead.clear()
  for (const [file, entry] of found) {
    entries.set(entry.path, { ...linkOf(entry), file })
    kept(entry.path)
    if (entry.hard !== undefined && entry.soft !== true && before.get(entry.path)?.hard !== entry.hard) bytesMoved(entry.path, dataKeyOf(entry.hard))
  }
  known = state === undefined ? undefined : { gen: state.gen, seq: state.seq }
  shared ||= state?.hard === true
  behind = false
  loaded = true
  touched()
  for (const path of new Set([...before.keys(), ...entries.keys()])) {
    const [was, is] = [sharedId(before.get(path)), sharedId(entries.get(path))]
    if (was !== is) noteName(path, is ?? was as string)
  }
  // A name made and removed since the tables were last true is in neither.
  renamedFrom = version
}

/** This realm's own change is on the disk: the tables follow it. */
export function follows (state: State, changes: readonly Change[]): void {
  for (const change of changes) take(change)
  known = { gen: state.gen, seq: state.seq }
  shared ||= state.hard
}

// ---- Reading the store ------------------------------------------------------------------------------------------------

/** Told by another realm that it changed the store. What this one had written or removed by path before it knew is link-changes.ts's to put right. */
onStore((change) => {
  if (change.kind !== 'links') return
  lockIsThere()
  shared ||= change.hard
  if (known === undefined || change.gen !== known.gen || change.seq > known.seq) behind = true
})

/** Reads the folder: the entries in it, and the state they are at least as new as. */
async function readStore (): Promise<void> {
  let names = await listStore()
  let state: State | undefined
  if (names.includes(LOCK_NAME)) {
    lockIsThere()
    state = await stateNow()
    names = await listStore()
  }
  noteListed(names)
  const read = await Promise.all(names.filter(isEntryName).map(async (name) => [name, await readEntry(name)] as const))
  settleRead(read, state)
  if (state === undefined && namesShared()) await adopt.ask()
}

/** Hard links with no state beside them: an older version of this package made them. */
const namesShared = (): boolean => [...entries.values()].some(({ hard, soft }) => hard !== undefined && soft !== true)

/** Gives a store of hard links that has no state one: link-changes.ts's. */
let adopt: { readonly ask: () => Promise<void>, readonly block: () => void } = { ask: async () => {}, block: () => {} }
export function adoptWith (given: typeof adopt): void { adopt = given }

function readStoreSync (twin: SyncOrivonFs): void {
  let names = listStoreSync(twin)
  let state: State | undefined
  if (names.includes(LOCK_NAME)) {
    lockIsThere()
    state = stateNowSync(twin)
    names = listStoreSync(twin)
  }
  noteListed(names)
  settleRead(names.filter(isEntryName).map((name) => [name, readEntrySync(twin, name)] as const), state)
  if (state === undefined && namesShared()) adopt.block()
}

function settleRead (read: ReadonlyArray<readonly [string, LinkEntry | undefined]>, state: State | undefined): void {
  replaceAll(read.flatMap(([name, entry]) => (entry === undefined ? [] : [[name, entry] as const])), state)
  // One that is gone, or not yet written whole, was changed after `state`: the next path call asks again.
  if (state !== undefined && read.some(([, entry]) => entry === undefined)) behind = true
}

async function load (): Promise<void> {
  loading ??= readStore().finally(() => { loading = undefined })
  await loading
}

/** Lists the folder once, at this realm's first path call, and reads what is in it; later, catches up when another realm said it changed something. */
export async function loadTable (): Promise<void> {
  if (loaded) {
    if (behind) await refresh()
    return
  }
  listenStore()
  await load()
}

/**
 * loadTable's synchronous twin, over the synchronous channel. Without one the folder cannot be listed: the realm goes on
 * with the links it already holds (an asynchronous call loads them), and `readFileSync` and `existsSync`, the two calls
 * that work without a channel, follow those.
 */
export function loadTableSync (): void {
  if (loaded && !behind) return
  const twin = trySyncFs()
  if (twin === undefined) return
  if (loaded) {
    refreshSync(twin)
    return
  }
  listenStore()
  readStoreSync(twin)
}

/** Whether the tables are read and hold every change this realm was told of, so that a path call need not wait for them. */
export const linksAreRead = (): boolean => loaded && !behind

/** Whether this realm knows of any link: with none, resolving a path costs nothing. */
export function hasLinks (): boolean {
  return entries.size > 0
}

let refreshing: Promise<void> | undefined
let refreshNext: Promise<void> | undefined

async function catchUp (): Promise<void> {
  if (known === undefined) {
    const names = await listStore()
    noteListed(names)
    if (names.includes(LOCK_NAME) || names.filter(isEntryName).length !== entries.size + dead.size) await load()
  } else {
    const state = await stateNow()
    // Somebody else changed the links: what they did before that is there to be seen too.
    if (!isKnown(state)) arrivedFromOutside()
    if (!advance(state)) await load()
  }
}

/**
 * Makes the tables what the store is now, or after now: one read of the store's state where it has one, one listing where it
 * never had. Calls made at once share one: each is answered by a read that began after it asked.
 */
export async function refresh (): Promise<void> {
  if (refreshing === undefined) {
    refreshing = catchUp().finally(() => { refreshing = undefined })
    await refreshing
    return
  }
  const before = refreshing
  refreshNext ??= before.catch(() => {}).then(async () => { refreshNext = undefined; await refresh() })
  await refreshNext
}

export function refreshSync (given?: SyncOrivonFs): void {
  const twin = given ?? trySyncFs()
  if (twin === undefined) return
  if (known === undefined) {
    const names = listStoreSync(twin)
    noteListed(names)
    if (names.includes(LOCK_NAME) || names.filter(isEntryName).length !== entries.size + dead.size) readStoreSync(twin)
  } else if (!advance(stateNowSync(twin))) {
    readStoreSync(twin)
  }
}

// ---- What the tables say ----------------------------------------------------------------------------------------------

/** The entry at `key`, but for one that a file the site serves stands over. */
const leading = (key: string): Entry | undefined => servedAt(key) ? undefined : entries.get(key)

/** The target of the symbolic link at `key`: a hard link's name is a file, not a link. */
export function linkAt (key: string): string | undefined {
  const link = leading(key)
  return link === undefined || (link.hard !== undefined && link.soft !== true) ? undefined : link.target
}

/** The path the bytes of the file at `key` are under, by which its times are kept and its names counted: the hidden file of a hard link's name, `key` itself for any other. */
export function fileAt (key: string): string {
  const link = leading(key)
  return link?.hard === undefined || link.soft === true ? key : dataKeyOf(link.hard)
}

/** Whether `one` and `other` are two names of one file, or of one symbolic link. */
export function sameFile (one: string, other: string): boolean {
  const id = leading(one)?.hard
  return id !== undefined && one !== other && id === leading(other)?.hard
}

hardNames.of = (identity) => {
  const id = dataIdOf(identity)
  return id === undefined ? [] : namesOf(id)
}

/** How many names the file at `identity` has, a hard link's data file among them. */
export function linkCount (identity: string): number {
  const id = dataIdOf(identity)
  return id === undefined ? 1 : Math.max(namesOf(id).length, 1)
}

/** What tells the symbolic link at `key` from others, and how many names it has: `link` of one gives it another. */
export function symbolicNames (key: string): { readonly identity: string, readonly names: number } {
  const link = leading(key)
  if (link?.soft !== true || link.hard === undefined) return { identity: key, names: 1 }
  return { identity: dataKeyOf(link.hard), names: Math.max(namesOf(link.hard).length, 1) }
}

/** Whether the store holds an entry for `key` itself, a symbolic link or a name of a hard link. */
export const hasEntry = (key: string): boolean => entries.has(key) || dead.has(key)

/** The folders that hold a name of an entry, as the tables were at `version`. */
let holders: { readonly version: number, readonly folders: ReadonlySet<string> } | undefined

/** Whether an entry of this realm has its name in the folder `key`, or is `key`, or a folder it is in. */
export function linksIn (key: string): boolean {
  if (entries.size + dead.size === 0) return false
  if (holders?.version !== version) holders = { version, folders: new Set([...entries.keys(), ...dead.keys()].map((name) => name.slice(0, Math.max(0, name.lastIndexOf('/'))))) }
  if (holders.folders.has(key)) return true
  for (let end = key.indexOf('/'); end !== -1; end = key.indexOf('/', end + 1)) if (hasEntry(key.slice(0, end))) return true
  return hasEntry(key)
}

/** Whether this realm holds an entry at `key` or anything inside it. */
export function touchesLinks (key: string): boolean {
  for (const links of [entries, dead]) for (const name of links.keys()) if (under(name, key)) return true
  return false
}

/** Whether `confined` is the hidden file of a hard link, so what led there is checked before it is used. */
export const isHidden = (confined: string): boolean => dataIdOf(confined) !== undefined

// ---- Telling a link from a file -----------------------------------------------------------------------------------

export function isEmptyFile (stat: FileStat): boolean {
  return stat.isFile && stat.size === 0
}

function remember (key: string): void {
  if (seenPlain.size >= SEEN_LIMIT) seenPlain.clear()
  seenPlain.add(key)
}

/** Whether an empty file at `key` needs no question: a site with no hard link is asked once for each path until its links change. */
const settled = (key: string): boolean => !isShared() && (entries.has(key) || seenPlain.has(key))

/**
 * The target of the link whose file at `key` has this `stat`, or `undefined` when it is not one. An entry for a path whose
 * file is not empty any more is dead. An empty file may be a link this realm was not told of, so the store is asked.
 * `listing` takes an entry this realm holds as it is: a folder's listing says a kind for each name, and asks nothing for those.
 */
export async function linkTargetOf (key: string, stat: FileStat, listing = false, since?: number): Promise<string | undefined> {
  if (servedAt(key)) return undefined
  if (!isEmptyFile(stat)) {
    if (current(since)) bury(key)
    return undefined
  }
  if (settled(key) || (listing && entries.has(key))) return linkAt(key)
  await learn(key)
  return linkAt(key)
}

export function linkTargetOfSync (key: string, stat: FileStat, listing = false): string | undefined {
  if (!isEmptyFile(stat)) {
    bury(key)
    return undefined
  }
  if (settled(key) || (listing && entries.has(key))) return linkAt(key)
  learnSync(key)
  return linkAt(key)
}

/** Asks the store for a path whose answer a link this realm does not know would explain. A store that cannot be read leaves what is known as it is, unless names share bytes: then the call fails. */
async function learn (key: string): Promise<void> {
  try {
    await refresh()
  } catch (error) {
    if (isShared()) throw error
  }
  remember(key)
}

function learnSync (key: string): void {
  try {
    refreshSync()
  } catch (error) {
    if (isShared()) throw error
  }
  remember(key)
}

/**
 * Asks the store for an outcome a link this realm does not know would explain (no bytes read, `ENOTDIR`, and `ENOENT` where
 * names share bytes): whether it now holds any link, so the path is worth resolving again. Once for each path until the
 * links change on a site with no hard link, every time on one that has.
 */
export async function learnLinks (key: string): Promise<boolean> {
  if (!isShared() && seenPlain.has(key)) return false
  await learn(key)
  return entries.size > 0 || isShared()
}

export function learnLinksSync (key: string): boolean {
  if (!isShared() && seenPlain.has(key)) return false
  learnSync(key)
  return entries.size > 0 || isShared()
}

/** A path's file is gone: its symbolic link's entry need not be kept. */
export function forgetMissing (key: string, since?: number): void {
  if (current(since) && linkAt(key) !== undefined) bury(key)
}

/** Has this realm ask the store again before it takes an empty file for one that is no link. */
export function forgetPlain (): void {
  seenPlain.clear()
}

/** Looks again at a path that may be a link, for a caller that cannot wait to be told of a change: `stat` is what is there now, `undefined` nothing. */
export async function relookLink (key: string, stat: FileStat | undefined): Promise<void> {
  const seen = version
  await refresh()
  const entry = entries.get(key)
  // Where the tables changed, what the store says is newer than `stat`.
  if (version !== seen || entry === undefined || linkAt(key) === undefined) return
  if (stat === undefined || !isEmptyFile(stat)) {
    bury(key)
  } else if (known === undefined) {
    // A store with no state cannot say that an older version of this package wrote the entry anew.
    const now = await readEntry(entry.file)
    if (now?.path === key && now.target !== entry.target && entries.get(key) === entry) {
      entries.set(key, { ...linkOf(now), file: entry.file })
      touched()
    }
  }
}

// ---- Following ----------------------------------------------------------------------------------------------------

/** A path with its links substituted: where it leads inside the app's files (relative to the root, `.` for the root), or that it leaves them. */
export type Followed = { readonly inside: string } | { readonly outside: string }

function partsOf (text: string): string[] {
  return text.split('/').filter((part) => part !== '' && part !== '.')
}

/** Whether `text` names anything below the app's root, so a link could be in it: the root alone has nothing to look up. */
export function namesAnything (text: string): boolean {
  // A `..` is judged by where the path has been led, so a path whose text folds back to the root still names something.
  return (text.startsWith('/') && !partsOf(text).includes('..') ? belowRoot(text) ?? [text] : partsOf(text)).length > 0
}

/** The components of an absolute path under the virtual root, or `undefined` for one outside it. */
function belowRoot (absolute: string): string[] | undefined {
  const path = normalize(absolute).replace(/(.)\/+$/, '$1')
  if (path === VIRTUAL_ROOT) return []
  return path.startsWith(`${VIRTUAL_ROOT}/`) ? partsOf(path.slice(VIRTUAL_ROOT.length)) : undefined
}

/** The longest path or link target Linux takes, in bytes before its ending null. */
const PATH_MAX = 4095

export const tooLong = (text: string): boolean => text.length > PATH_MAX

function checkLength (value: string, syscall: string, path: string): void {
  if (tooLong(value)) throw fsError('ENAMETOOLONG', 'name too long', syscall, path)
}

/**
 * `text` with each link in it replaced by its target, left to right, as Node's own resolution does: a `..` is the folder the
 * path has reached, which after a link is its target's parent. A relative target resolves against the link's folder, an
 * absolute one is a guest path, walked from `/` so a `..` in it is judged the same way. `followLast` false leaves the last component alone. `undefined` when no link was met, so the
 * caller keeps the path exactly as written. The result never holds a `..`, and one that leaves the app's files says so; it
 * is the caller's confinement that refuses it.
 */
export function followLinks (text: string, followLast: boolean | 'names', syscall: string): Followed | undefined {
  if (entries.size === 0) return undefined
  checkLength(text, syscall, text)
  const queue = partsOf(text)
  const root = partsOf(VIRTUAL_ROOT)
  /** The path reached while it is above or beside the app's root, from `/`; `undefined` once it is below the root. */
  let outer: string[] | undefined = text.startsWith('/') ? [] : undefined
  /** The path reached below the root, one entry per component: each holds the components up to it, so no look-up joins them again. */
  const done: string[] = []
  let followed = 0
  let met = false
  while (queue.length > 0) {
    const part = queue.shift() as string
    if (outer !== undefined) {
      if (part === '..') outer.pop()
      else outer.push(part)
      if (outer.length === root.length && outer.every((name, i) => name === root[i])) outer = undefined
      continue
    }
    if (part === '..') {
      if (done.length === 0) outer = root.slice(0, -1)
      else done.pop()
      continue
    }
    const parent = done.at(-1)
    const key = parent === undefined ? part : `${parent}/${part}`
    checkLength(key, syscall, text)
    done.push(key)
    if (queue.length === 0 && followLast === false) break
    const link = entries.get(key)
    // `names` leaves a hard link's name as it is, which `realpath` answers.
    if (link === undefined || (followLast === 'names' && queue.length === 0 && link.hard !== undefined && link.soft !== true)) continue
    const { target } = link
    met = true
    if ((followed += 1) > MAX_FOLLOWED) throw fsError('ELOOP', 'too many symbolic links encountered', syscall, text)
    done.pop()
    checkLength(target, syscall, text)
    queue.unshift(...partsOf(target))
    if (target.startsWith('/')) {
      outer = []
      done.length = 0
    }
  }
  if (!met) return undefined
  return outer === undefined ? { inside: done.at(-1) ?? '.' } : { outside: `/${outer.join('/')}` }
}
