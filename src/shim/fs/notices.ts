// What fs.watch hears. Every mutating call in this package announces the
// confined path it changed: to the watchers of this context directly, and to
// every other context of the same app, a forked child's too, on one channel
// (../origin-channel.ts; it is scoped to its origin, so an app's notices never
// reach another app). Only a write made through the shim is announced;
// README.md's Design notes say why.
//
// Contexts also tell each other how many watchers they hold, and repeat it while
// they hold any. That lets a creating write pay for one existence check, to tell
// 'rename' (created) from 'change' (rewritten), only when someone is watching, and
// lets a context that has had time to hear from every watcher stop posting when
// none is left. A count that is not repeated lapses, so a context that died
// without saying so is forgotten.

import { CREATE_IN_PLACE } from './flags.js'
import { PICKED_ROOT } from '../../shim-electron/picked-paths.js'
import { queueFromEventLoop } from '../uncaught.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'
import { NOTICES } from '../worker/sync-channel.js'
import { forgetKinds, rememberKind } from './kind-cache.js'
import { forgetRoot, markRoot } from './root-index.js'
import { isShimFolder, isUnnamed } from './shim-folders.js'
import { hardNames } from './store-keys.js'
import type { FileRecord } from './link-store.js'

export type WatchKind = 'rename' | 'change'
/** `others` are the file's other names (link()): a watcher of one of them hears the change too, a folder's watcher only of `path`. */
export type NoticeListener = (path: string, kind: WatchKind, others?: readonly string[], family?: boolean, quiet?: boolean) => void

/**
 * A change to the store (link-store.ts) as another realm hears of it: that links changed, with the state they are now in
 * (link-lock.ts), when the change began and the paths of the hard links' names it made, or one record.
 */
export type StoreChange =
  | { readonly kind: 'links', readonly gen: string, readonly seq: number, readonly hard: boolean, readonly at: number, readonly names: readonly string[] }
  | { readonly kind: 'record', readonly path: string, readonly record: FileRecord | null }
  /** A realm waits for the store's token: who holds it between two changes gives it back. */
  | { readonly kind: 'wanted' }

type Message =
  /** `quiet`: what is remembered of `path` is old. A watcher hears nothing of it: a notice of the name itself follows. */
  | { readonly t: 'fs', readonly path: string, readonly kind: WatchKind, readonly others?: readonly string[], readonly quiet?: true }
  | { readonly t: 'hello' }
  | { readonly t: 'watching', readonly from: string, readonly count: number }
  | { readonly t: 'store', readonly change: StoreChange, readonly from: string }

export const contextId = Math.random().toString(36).slice(2)
/** How often a context holding watchers repeats its count. */
const HEARTBEAT_MS = 10_000
/** A count older than this, unrepeated, no longer counts: two beats may be lost before it lapses. */
const LAPSE_MS = 3 * HEARTBEAT_MS
/** How long the counts of a page take to reach the child it just forked, or a child's the page. */
const ANSWER_MS = 200
/** After opening its channel a context posts every notice: a watcher it has not heard of repeats itself within one beat. */
const SETTLE_MS = HEARTBEAT_MS + 1_000

interface Hears {
  /** What this context itself changed. */
  readonly own: boolean
  /** The quiet notices too. */
  readonly quiet: boolean
}

const local = new Map<NoticeListener, Hears>()
const storeListeners = new Set<(change: StoreChange) => void>()
const remote = new Map<string, { readonly count: number, readonly at: number }>()
let channel: OriginChannel<Message> | undefined
let attempted = false
let openedAt = 0
/** When each other context last told of a change to the store, and under '' when any told of a change to a file. */
const heard = new Map<string, number>()
/** Milliseconds that no setting of the computer's clock moves, the same in every realm of the app. */
export const steadyNow = (): number => performance.timeOrigin + performance.now()
/** When another context last told of a change, or that it watches (`steadyNow`). */
let lastOther = -1
/** The context that changes the store for this one, a Worker. */
let server: string | undefined
let beat: unknown

/** A path in the form every announcement and watcher shares: no leading `./` or `/`, no trailing `/`, `''` for the app's root. */
export function normalizeNoticePath (path: string): string {
  return path.split('/').filter((part) => part !== '' && part !== '.').join('/')
}

let announcingFamily = false

/** Runs `run`, whose announcements are of what a program's kernel changed itself (wasix/kernel/vfs/root-names.ts). */
export function byFamily<T> (run: () => T): T {
  announcingFamily = true
  try {
    return run()
  } finally {
    announcingFamily = false
  }
}

function dispatch (path: string, kind: WatchKind, others: readonly string[] | undefined, own: boolean, quiet = false): void {
  const family = own && announcingFamily
  for (const [listener, hears] of [...local]) if ((hears.own || !own) && (hears.quiet || !quiet)) queueFromEventLoop(() => { if (local.has(listener)) listener(path, kind, others, family, quiet) })
}

function tellCount (): void {
  channel?.postMessage({ t: 'watching', from: contextId, count: local.size } satisfies Message)
  if (local.size > 0 && beat === undefined) {
    beat = setInterval(tellCount, HEARTBEAT_MS)
    // Node's timer would keep a process alive for a context that only repeats a count.
    ;(beat as { unref?: () => void }).unref?.()
  } else if (local.size === 0 && beat !== undefined) {
    clearInterval(beat as Parameters<typeof clearInterval>[0])
    beat = undefined
  }
}

/** True when a count heard lately says another context is watching; counts that have lapsed are forgotten. */
function remoteWatching (): boolean {
  const now = Date.now()
  let watching = false
  for (const [from, { count, at }] of remote) {
    if (now - at > LAPSE_MS) remote.delete(from)
    else if (count > 0) watching = true
  }
  return watching
}

function hear (from: string): void {
  const now = Date.now()
  for (const [each, at] of heard) if (now - at > LAPSE_MS) heard.delete(each)
  heard.set(from, now)
  lastOther = steadyNow()
}

/** `context` makes this Worker's changes to the store. What it tells of them is this Worker's own; whoever else has it make one tells of the files it changed. */
export function servedBy (context: string): void { server = context }

function open (): OriginChannel<Message> | undefined {
  if (attempted) return channel
  attempted = true
  if (typeof BroadcastChannel === 'undefined') return undefined
  const opened = originChannel<Message>(NOTICES)
  opened.onmessage = ({ data: message }) => {
    if (message.t === 'fs' || message.t === 'store') hear(message.t === 'store' ? message.from : '')
    if (message.t === 'fs') dispatch(message.path, message.kind, message.others, false, message.quiet === true)
    else if (message.t === 'store') { for (const listener of storeListeners) listener(message.change) }
    else if (message.t === 'hello') { if (local.size > 0) tellCount() }
    else if (message.count === 0) remote.delete(message.from)
    else {
      remote.set(message.from, { count: message.count, at: Date.now() })
      lastOther = steadyNow()
    }
  }
  channel = opened
  openedAt = Date.now()
  opened.postMessage({ t: 'hello' } satisfies Message)
  return opened
}

function listen (listener: NoticeListener, hears: Hears): () => void {
  open()
  local.set(listener, hears)
  tellCount()
  return () => {
    local.delete(listener)
    tellCount()
  }
}

/** Registers `listener` for every announcement, this context's and others'. Returns the function that removes it. */
export function subscribe (listener: NoticeListener): () => void {
  return listen(listener, { own: true, quiet: false })
}

/** As `subscribe`, for who remembers what files there are: the quiet notices too. */
export function subscribeToRemember (listener: NoticeListener): () => void {
  return listen(listener, { own: true, quiet: true })
}

/** As `subscribeToRemember`, without what this context changed, and with a file's other names: for what is kept of a file's bytes (wasix/kernel/vfs/thread-copies.ts). */
export function subscribeToOthersBytes (listener: NoticeListener): () => void {
  return listen(listener, { own: false, quiet: true })
}

/**
 * As `subscribe`, without what this context changed: for a program's kernel, which tells its own changes to its watchers. `attrib` is a mode, a date or
 * an attribute that is kept beside the file.
 */
export function subscribeToOthers (listener: (path: string, kind: WatchKind | 'attrib') => void): () => void {
  const stop = listen((path, kind) => { listener(path, kind) }, { own: false, quiet: false })
  const kept = (change: StoreChange): void => { if (change.kind === 'record' && change.record !== null) queueFromEventLoop(() => { if (storeListeners.has(kept)) listener(normalizeNoticePath(change.path), 'attrib') }) }
  storeListeners.add(kept)
  return () => {
    storeListeners.delete(kept)
    stop()
  }
}

/** Opens the channel, so that what another realm changes in the store from now on is heard. */
export function listenStore (): void {
  open()
}

export function onStore (listener: (change: StoreChange) => void): void {
  storeListeners.add(listener)
}

const madeAround = new Set<(paths?: readonly string[]) => void>()

/** A change that did not go through this realm's own orivon.fs: another realm made it, or the blocking twin did. `paths` are what it touched, where that is known. */
export function onMadeElsewhere (listener: (paths?: readonly string[]) => void): void {
  madeAround.add(listener)
}

export function madeElsewhere (paths?: readonly string[]): void {
  for (const listener of madeAround) listener(paths)
}

const doubters = new Set<() => void>()

/** What was read of the store's state is asked again: the notice of a change may still be on its way. */
export function onStateDoubted (listener: () => void): void {
  doubters.add(listener)
}

export function doubtState (): void {
  for (const listener of doubters) listener()
}

/** Tells every other realm of a change to the store, whether or not one watches. */
export function announceStore (change: StoreChange): void {
  open()?.postMessage({ t: 'store', change, from: contextId } satisfies Message)
}

/** True when some context is known to be watching, or may still say so, so a creating write is worth an existence check. */
export function watchersExist (): boolean {
  if (!attempted) open()
  return local.size > 0 || remoteWatching() || (channel?.across === true && Date.now() - openedAt < ANSWER_MS)
}

/** Whether another context of the app may be changing files: one that watches them, as every program's kernel does, or that spoke of a change lately, or at `since` (`steadyNow`) or later. */
export function othersExist (since?: number): boolean {
  if (channel === undefined) return false
  const now = Date.now()
  return lastOther >= (since as number) || remoteWatching() || [...heard].some(([from, at]) => from !== server && now - at < LAPSE_MS) || now - openedAt < ANSWER_MS
}

function tell (path: string, kind: WatchKind, others?: readonly string[]): void {
  dispatch(path, kind, others, true)
  const opened = open()
  // Another context needs the notice only if it watches, and a context hears of one by its count.
  if (opened !== undefined && (Date.now() - openedAt < SETTLE_MS || remoteWatching())) opened.postMessage({ t: 'fs', path, kind, ...(others === undefined ? {} : { others }) } satisfies Message)
}

/**
 * A change this context made that its own listeners know of already, as a program's kernel does (wasix/kernel/vfs/remember.ts). `quiet` where the name came
 * or went, which `announce` tells next: a watcher would take this for new content of a file it has not heard of.
 */
export function tellOthers (path: string, quiet = false): void {
  const opened = open()
  if (opened !== undefined && (Date.now() - openedAt < SETTLE_MS || remoteWatching())) opened.postMessage({ t: 'fs', path: normalizeNoticePath(path), kind: 'change', ...(quiet ? { quiet } : {}) } satisfies Message)
}

/**
 * `gone` says the change took `path` away (a removal, the source of a rename); the root's index follows either way. A
 * `path` that is the hidden file of a hard link is told under its names: a folder's watchers hear `used`, the name the
 * call was given, or every name where that is not known (a descriptor whose name has moved).
 */
export function announce (path: string, kind: WatchKind, gone = false, used?: string): void {
  if (path.startsWith(`${PICKED_ROOT}/`)) return // a watcher of a picked path looks for itself (watch-picked.ts)
  const normalized = normalizeNoticePath(path)
  if (isShimFolder(normalized)) { // the shim's own files are nobody's to watch
    const names = (hardNames.of?.(normalized) ?? []).map(normalizeNoticePath)
    const name = used === undefined ? undefined : normalizeNoticePath(used)
    if (name !== undefined && names.includes(name)) tell(name, kind, names.filter((other) => other !== name))
    else for (const each of names) tell(each, kind)
    return
  }
  if (gone) {
    forgetRoot(normalized)
    forgetKinds(normalized)
  } else markRoot(normalized)
  if (isUnnamed(normalized)) return
  tell(normalized, kind)
}

/** A rename put another entry at `path`: what was there is gone, so its kind is asked again, in every realm. */
export function announceRenamedTo (path: string): void {
  if (!path.startsWith(`${PICKED_ROOT}/`)) forgetKinds(normalizeNoticePath(path))
  announce(path, 'rename')
}

/** A write that created its file reads 'rename' then 'change', as inotify's create and modify do; a rewrite is 'change' alone. `existed` is unknown-true when nobody watched at the time. */
export function announceWrite (path: string, existed: boolean, used?: string): void {
  if (!path.startsWith(`${PICKED_ROOT}/`)) rememberKind(path, 'file')
  if (!existed) announce(path, 'rename', false, used)
  announce(path, 'change', false, used)
}

/** Whether a write opened with `flags` can create its file. */
export function canCreate (flags: string): boolean {
  return /^[wa]/.test(flags) || flags === CREATE_IN_PLACE
}
