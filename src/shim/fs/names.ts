// How the calls of `fs` go about a file that may have several names (links.ts, link-changes.ts). A site that never made a
// hard link pays nothing: its calls are the plain ones, and what they did is only remembered in memory. On one that has,
// a removal and a rename run holding the store's token, a whole-file write asks afterwards whether the path it wrote was a
// name by then, and an open asks when the file it found holds nothing, before a byte is written to it.

import { confine, confineSync, guarded, type PathLike } from './paths.js'
import { fsError, toFsError, type FsCall, type NodeFsError } from './errors.js'
import { getOrivon } from '../orivon-global.js'
import { guardedSync, syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import { hasEntry, isHidden, isShared, keyOf, lastGroupOf, namesOf, refresh, refreshSync, tableVersion, touchesLinks, wasNameSince } from './links.js'
import { change, changeSync, didPlainly, type Order, type Outcome } from './link-changes.js'
import { dataIdOf } from './store-keys.js'

/** How often a call is made again because the names it went by had changed meanwhile, before its last answer stands. */
export const ROUNDS = 8

const WORDS = {
  ENOENT: 'no such file or directory',
  EEXIST: 'file already exists',
  ENOTDIR: 'not a directory',
  EPERM: 'operation not permitted'
} as const

const textOf = (value: unknown): string | undefined => value === undefined ? undefined : String(value)

/** Node's error for a change that was refused. */
export const refusal = (errno: keyof typeof WORDS, call: FsCall): NodeFsError =>
  fsError(errno, WORDS[errno], call.syscall, textOf(call.path), textOf(call.dest))

function allowed (outcome: Outcome, call: FsCall): Outcome {
  if (outcome.errno !== undefined) throw refusal(outcome.errno, call)
  return outcome
}

/** Makes a change of the store for the call `call`, whose errors it gives. */
export async function changeFor (call: FsCall, order: Order): Promise<Outcome> {
  let outcome: Outcome
  try {
    outcome = await change(order)
  } catch (error) {
    throw toFsError(error, call)
  }
  return allowed(outcome, call)
}

export function changeForSync (api: string, call: FsCall, order: Order): Outcome {
  let outcome: Outcome
  try {
    outcome = changeSync(api, order)
  } catch (error) {
    throw toFsError(error, call)
  }
  return allowed(outcome, call)
}

/** Whether the hidden file at `confined` is no group's any more: its bytes went back under the last name. */
export const isAbandoned = (confined: string): boolean => {
  const id = dataIdOf(confined)
  return id !== undefined && namesOf(id).length === 0
}

// ---- Removing and renaming ---------------------------------------------------------------------------------------------

/** Removes the one path `confined`; `plainly` is the call a site with no hard link makes. */
export async function removeOne (confined: string, call: FsCall, plainly: () => Promise<void>): Promise<void> {
  const key = keyOf(confined)
  if (isShared() || hasEntry(key)) {
    await changeFor(call, ['unlinking', key])
    return
  }
  const knew = isShared()
  await plainly()
  if (didPlainly(key, 'removed') && !knew) await changeFor(call, ['mending', key, { did: 'removed' }, 0])
}

export function removeOneSync (api: string, confined: string, call: FsCall, plainly: () => void): void {
  const key = keyOf(confined)
  if (isShared() || hasEntry(key)) {
    changeForSync(api, call, ['unlinking', key])
    return
  }
  const knew = isShared()
  plainly()
  if (didPlainly(key, 'removed') && !knew) changeForSync(api, call, ['mending', key, { did: 'removed' }, 0])
}

/** Removes `confined` and everything in it: with a link in it, out of its place in one step and then for good. */
export async function removeTree (confined: string, call: FsCall, plainly: () => Promise<void>): Promise<void> {
  const key = keyOf(confined)
  if (isShared() || touchesLinks(key)) {
    const { done, trash } = await changeFor(call, ['clearing', key])
    if (trash !== undefined) await guarded(async () => { await getOrivon().fs.rm(trash, { recursive: true }) }).catch(() => {})
    if (done === true) return
  }
  const knew = isShared()
  await plainly()
  if (didPlainly(key, 'removed') && !knew) await changeFor(call, ['mending', key, { did: 'removed' }, 0])
}

export function removeTreeSync (api: string, confined: string, call: FsCall, plainly: () => void): void {
  const key = keyOf(confined)
  if (isShared() || touchesLinks(key)) {
    const { done, trash } = changeForSync(api, call, ['clearing', key])
    if (trash !== undefined) {
      try { guardedSync(() => { syncFs(api).rm(trash, { recursive: true }) }) } catch { /* it is out of its place already */ }
    }
    if (done === true) return
  }
  const knew = isShared()
  plainly()
  if (didPlainly(key, 'removed') && !knew) changeForSync(api, call, ['mending', key, { did: 'removed' }, 0])
}

/** Renames `from` to `to`; `false` when both are names of one file, which Node leaves as they are. */
export async function renameOne (from: string, to: string, call: FsCall, plainly: () => Promise<void>): Promise<boolean> {
  const [source, target] = [keyOf(from), keyOf(to)]
  if (isShared() || touchesLinks(source) || touchesLinks(target)) {
    return (await changeFor(call, ['renaming', source, target])).same !== true
  }
  const knew = isShared()
  await plainly()
  if (didPlainly(source, 'moved', target) && !knew) await changeFor(call, ['mending', source, { did: 'moved', to: target }, 0])
  return true
}

export function renameOneSync (api: string, from: string, to: string, call: FsCall, plainly: () => void): boolean {
  const [source, target] = [keyOf(from), keyOf(to)]
  if (isShared() || touchesLinks(source) || touchesLinks(target)) {
    return changeForSync(api, call, ['renaming', source, target]).same !== true
  }
  const knew = isShared()
  plainly()
  if (didPlainly(source, 'moved', target) && !knew) changeForSync(api, call, ['mending', source, { did: 'moved', to: target }, 0])
  return true
}

// ---- Writing a whole file ----------------------------------------------------------------------------------------------

/** The hard link a write to the plain path `at` may have met one name of, when `at` is one now or was one since the table was `since`. */
const groupMet = (at: string, now: string, since: number): string | undefined =>
  isHidden(now) || wasNameSince(keyOf(at), since) ? lastGroupOf(keyOf(at)) : undefined

/**
 * Writes `bytes` to `path`, which `confined` is, with `write`; answers where they went. Where names share bytes the path is
 * looked at again after: a path that was a name when it was written, or became one, has the bytes taken to the file it is a
 * name of, and one whose bytes had gone back under the name is written there.
 */
export async function writeByPath (path: PathLike, confined: string, bytes: Uint8Array, call: FsCall, write: (at: string) => Promise<void>): Promise<string> {
  for (let at = confined, round = 0; ; round += 1) {
    const since = tableVersion()
    await write(at)
    if (!isShared()) {
      didPlainly(keyOf(at), 'wrote')
      return at
    }
    await refresh()
    const now = await confine(path, call.syscall)
    if (round === ROUNDS) return at
    if (!isHidden(at)) {
      const group = groupMet(at, now, since)
      if (group === undefined) return now
      if ((await changeFor(call, ['absorbing', group, bytes])).done === true) return now
      at = now
      continue
    }
    if (now === at) return at
    // The name went elsewhere. Bytes in a hidden file of no group went to one this write had just made.
    if (!isAbandoned(at) || !await getOrivon().fs.rm(at).then(() => true, () => false)) return at
    at = now
  }
}

export function writeByPathSync (api: string, path: PathLike, confined: string, bytes: Uint8Array, call: FsCall, write: (at: string) => void): string {
  for (let at = confined, round = 0; ; round += 1) {
    const since = tableVersion()
    write(at)
    if (!isShared()) {
      didPlainly(keyOf(at), 'wrote')
      return at
    }
    refreshSync()
    const now = confineSync(path, call.syscall, api)
    if (round === ROUNDS) return at
    if (!isHidden(at)) {
      const group = groupMet(at, now, since)
      if (group === undefined) return now
      if (changeForSync(api, call, ['absorbing', group, bytes]).done === true) return now
      at = now
      continue
    }
    if (now === at) return at
    if (!isAbandoned(at) || !removedSync(syncFs(api), at)) return at
    at = now
  }
}

function removedSync (fs: SyncOrivonFs, at: string): boolean {
  try {
    fs.rm(at)
    return true
  } catch {
    return false
  }
}

// ---- Opening -----------------------------------------------------------------------------------------------------------

/**
 * Where to open `path` instead of `at`, which was opened and holds nothing or could not be found; `undefined` when `at` is
 * right. It is `at` itself, again, when that was a name of a hard link since the table was `since`: the file opened may be
 * the name's empty one, which has gone elsewhere with it.
 */
export async function openedElsewhere (path: PathLike, at: string, opened: boolean, since: number): Promise<string | undefined> {
  if (!isShared()) return undefined
  await refresh()
  const now = await confine(path, 'open')
  if (now === at) return wasNameSince(keyOf(at), since) ? at : undefined
  if (opened && isAbandoned(at)) await getOrivon().fs.rm(at).catch(() => {})
  return now
}

export function openedElsewhereSync (api: string, path: PathLike, at: string, opened: boolean, since: number): string | undefined {
  if (!isShared()) return undefined
  refreshSync()
  const now = confineSync(path, 'open', api)
  if (now === at) return wasNameSince(keyOf(at), since) ? at : undefined
  const twin = trySyncFs()
  if (opened && isAbandoned(at) && twin !== undefined) removedSync(twin, at)
  return now
}

/** The flags to open the right file with after another was made or emptied: an exclusive create that made a file is not asked for again. */
export const againFlags = (flags: string): string => flags.replace('x', '').replace(/^w/, (first) => flags.includes('x') ? 'r' : first)
