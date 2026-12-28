// How the calls of `fs` go about a file that may have several names (links.ts, link-changes.ts). A site that never made a
// hard link pays nothing: its calls are the plain ones, and what they did is only remembered in memory. On one that has,
// a removal, a rename and a whole-file write run holding the store's token, and an open asks when the file it found holds
// nothing, before a byte is written to it.

import { confine, confineSync, type PathLike } from './paths.js'
import { fsError, toFsError, type FsCall, type NodeFsError } from './errors.js'
import { storeFs, discardTrash } from './link-store.js'
import { guardedSync, syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import { hasEntry, isHidden, isShared, keyOf, lastGroupOf, lastNameOf, namesOf, refresh, refreshSync, tableVersion, touchesLinks, wasNameSince } from './links.js'
import { change, changeSync, didPlainly, type Order, type Outcome } from './link-changes.js'
import { dataIdOf } from './store-keys.js'
import { pageHooks } from './page-hooks.js'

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

/**
 * Puts right what a call did before this realm knew of the links. The call is made: a refusal here, thrown, would answer it
 * as failed, and one asked again would say the file was never there.
 */
async function mend (call: FsCall, order: Order): Promise<void> {
  await changeFor(call, order).catch(unmended)
}

function mendSync (api: string, call: FsCall, order: Order): void {
  try { changeForSync(api, call, order) } catch (error) { unmended(error) }
}

function unmended (error: unknown): void {
  console.error('orivon shim: what was done before a hard link was known of could not be put right', error)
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
  if (didPlainly(key, 'removed') && !knew) await mend(call, ['mending', key, { did: 'removed' }, 0])
}

export function removeOneSync (api: string, confined: string, call: FsCall, plainly: () => void): void {
  const key = keyOf(confined)
  if (isShared() || hasEntry(key)) {
    changeForSync(api, call, ['unlinking', key])
    return
  }
  const knew = isShared()
  plainly()
  if (didPlainly(key, 'removed') && !knew) mendSync(api, call, ['mending', key, { did: 'removed' }, 0])
}

/**
 * Removes `confined` and everything in it: with a link in it, out of its place in one step and then for good. With
 * `onlyEmpty` (an `rmdir`) only the entries of links already gone are dropped first, and `plainly` removes the folder.
 */
export async function removeTree (confined: string, call: FsCall, plainly: () => Promise<void>, onlyEmpty = false): Promise<void> {
  const key = keyOf(confined)
  if (isShared() || touchesLinks(key)) {
    const { done, trash } = await changeFor(call, [onlyEmpty ? 'emptying' : 'clearing', key])
    if (trash !== undefined) await discardTrash(trash)
    if (done === true) return
  }
  const knew = isShared()
  await plainly()
  if (didPlainly(key, 'removed') && !knew) await mend(call, ['mending', key, { did: 'removed' }, 0])
}

export function removeTreeSync (api: string, confined: string, call: FsCall, plainly: () => void, onlyEmpty = false): void {
  const key = keyOf(confined)
  if (isShared() || touchesLinks(key)) {
    const { done, trash } = changeForSync(api, call, [onlyEmpty ? 'emptying' : 'clearing', key])
    if (trash !== undefined) {
      // Out of its place already. What a blocking call may not delete (a tree too large for one) is deleted behind it.
      try { guardedSync(() => { syncFs(api).rm(trash, { recursive: true }) }) } catch { void discardTrash(trash) }
    }
    if (done === true) return
  }
  const knew = isShared()
  plainly()
  if (didPlainly(key, 'removed') && !knew) mendSync(api, call, ['mending', key, { did: 'removed' }, 0])
}

/** Renames `from` to `to`; `false` when both are names of one file, which Node leaves as they are. */
export async function renameOne (from: string, to: string, call: FsCall, plainly: () => Promise<void>): Promise<boolean> {
  const [source, target] = [keyOf(from), keyOf(to)]
  if (isShared() || touchesLinks(source) || touchesLinks(target)) {
    return (await changeFor(call, ['renaming', source, target])).same !== true
  }
  const knew = isShared()
  await plainly()
  if (didPlainly(source, 'moved', target) && !knew) await mend(call, ['mending', source, { did: 'moved', to: target }, 0])
  return true
}

export function renameOneSync (api: string, from: string, to: string, call: FsCall, plainly: () => void): boolean {
  const [source, target] = [keyOf(from), keyOf(to)]
  if (isShared() || touchesLinks(source) || touchesLinks(target)) {
    return changeForSync(api, call, ['renaming', source, target]).same !== true
  }
  const knew = isShared()
  plainly()
  if (didPlainly(source, 'moved', target) && !knew) mendSync(api, call, ['mending', source, { did: 'moved', to: target }, 0])
  return true
}

// ---- Writing a whole file ----------------------------------------------------------------------------------------------

/** The hard link a write to the plain path `at` may have met one name of, when `at` is one now or was one since the table was `since`. */
const groupMet = (at: string, now: string, since: number): string | undefined =>
  isHidden(now) || wasNameSince(keyOf(at), since) ? lastGroupOf(keyOf(at)) : undefined

/** A whole write up to this size is made while its realm holds the token; a longer one could outlast it (link-lock.ts). */
const UNDER_TOKEN = 8 * 1024 * 1024

/**
 * Writes `bytes` to `path`, which `confined` is; answers where they went. Where names share bytes the write is a change like
 * the others, so no link of the file is made while it is under way. One too long for that, and one whose realm learns only
 * with it that names share bytes, is made with `write`, and the path looked at again after: a path that was a name when it
 * was written, or became one, has the bytes taken to the file it is a name of, and one whose bytes had gone back under the
 * name is written there.
 */
export async function writeByPath (path: PathLike, confined: string, bytes: Uint8Array, call: FsCall, write: (at: string) => Promise<void>): Promise<string> {
  for (let at = confined, round = 0; ; round += 1) {
    if (isShared() && bytes.length <= UNDER_TOKEN && round < ROUNDS) {
      if ((await changeFor(call, ['writing', keyOf(at), bytes])).done === true) return at
      at = await confine(path, call.syscall)
      continue
    }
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
      if (group === undefined && !wasNameSince(keyOf(at), since)) return now
      if (group !== undefined && (await changeFor(call, ['absorbing', group, bytes])).done === true) return now
      at = now
      continue
    }
    if (now === at) return at
    // The name went elsewhere. Bytes in a hidden file of no group went to one this write had just made.
    if (!isAbandoned(at) || !await storeFs().rm(at).then(() => true, () => false)) return at
    at = now
  }
}

export function writeByPathSync (api: string, path: PathLike, confined: string, bytes: Uint8Array, call: FsCall, write: (at: string) => void): string {
  for (let at = confined, round = 0; ; round += 1) {
    if (isShared() && bytes.length <= UNDER_TOKEN && round < ROUNDS) {
      if (changeForSync(api, call, ['writing', keyOf(at), bytes]).done === true) return at
      at = confineSync(path, call.syscall, api)
      continue
    }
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
      if (group === undefined && !wasNameSince(keyOf(at), since)) return now
      if (group !== undefined && changeForSync(api, call, ['absorbing', group, bytes]).done === true) return now
      at = now
      continue
    }
    if (now === at) return at
    if (!isAbandoned(at) || !removedSync(syncFs(api), at)) return at
    at = now
  }
}

pageHooks.write = (channel, path, bytes) => {
  const name = keyOf(path)
  if (!isShared() || bytes.length > UNDER_TOKEN) channel.writeFile(path, bytes)
  else if (changeSync('fs.writeSync', ['writing', name, bytes]).done !== true) {
    // The last name of the file has its bytes back.
    const id = dataIdOf(name)
    const last = id === undefined ? undefined : lastNameOf(id)
    if (last === undefined || changeSync('fs.writeSync', ['writing', last, bytes]).done !== true) channel.writeFile(path, bytes)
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
  if (opened && isAbandoned(at)) await storeFs().rm(at).catch(() => {})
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
export const againFlags = (flags: string): string => flags.includes('x') ? flags.replace('x', '').replace(/^w\+?/, 'r+') : flags
