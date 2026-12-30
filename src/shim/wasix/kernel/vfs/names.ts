// The calls that make, move and remove names: each refuses what Linux refuses, with its errno, and asks orivon.fs as few
// times as it can, looking closer only after a failure.

import { dirname } from 'path/posix'
import { IN } from '../events/masks.js'
import { needWrite } from '../meta/permission.js'
import { keepCreated, newAt, recordFor } from '../meta/record.js'
import { barred, unlessBarred } from './barred.js'
import { errnoOf, errnoIn, fail, isErrno } from './errno.js'
import { Filetypes } from './filestat.js'
import { hasFallback, madeStatOf } from './made/index.js'
import { ask, statIfPresent } from './host.js'
import type { Call } from '../types.js'
import type { MemoryFs } from './memory.js'
import { createHardLink, createLink, fileAt, linkAt, sameFile } from './links.js'
import { eventPath, expectedFolderAbove, type Place, placeOf } from './places.js'
import { renameOverOpen, turns } from '../../../fs/rename-over-open.js'
import { MAX_PATH, tooLong } from './walk.js'
import { HIDDEN_PREFIX, type Found, type Vfs } from './vfs.js'
import { isPickedPath, isPickRoot, pickOf } from '../picked/place.js'
import { servedAt } from '../../../fs/link-store.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

/** A new name, told to whoever watches its folder. */
function made (vfs: Vfs, place: Place, isDirectory: boolean): void {
  vfs.events.created(eventPath(place) as string, isDirectory)
}

/** A named pipe is a name the family keeps: its making, like its moving and removal, is told here or nowhere. */
export function makeFifo (vfs: Vfs, found: Found): void {
  vfs.fifos.make(found.place)
  made(vfs, found.place, false)
}

/** The folders the host shows that a program may write in; each becomes the site's when something is made in it. */
const MADE_WRITABLE = /^(?:var(?:\/(?:tmp|log|run|lib|cache))?|run)$/

/** A file made inside an expected folder the site does not have yet makes that folder first. */
export async function intoExpected<T> (vfs: Vfs, path: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const parent = path.slice(1, path.lastIndexOf('/'))
    const above = path.slice(0, path.lastIndexOf('/')) || '/'
    const place = placeOf(above)
    // So does one made in a folder that only what the site serves is in.
    const folder = MADE_WRITABLE.test(parent) ? parent : place.kind === 'files' && vfs.holdsServed(above, place.key) ? place.key : expectedFolderAbove(path)
    if (folder === undefined || !isErrno(error, 'ENOENT') || await statIfPresent(vfs.fs, folder) !== undefined) throw error
    await ask(async () => { await vfs.fs.mkdir(folder, { recursive: true }) })
    await vfs.rootNames.made(folder)
    return await run()
  }
}

/** `/sys` is mounted read-only (made/proc/mounts.ts); in `/proc` it is the folder's mode that forbids. */
const refusalIn = (path: string): 'EROFS' | 'EACCES' => path.startsWith('/sys/') ? 'EROFS' : 'EACCES'

/** Nothing is made in `/proc` or `/sys`, and each says so as Linux has it: `/proc` that it knows no such name. */
async function refuseMade (call: Call | undefined, { place, path }: Found): Promise<void> {
  if (place.kind !== 'made') return
  if (await madeStatOf(call, path, false) !== undefined) fail('EEXIST')
  if (await madeStatOf(call, dirname(path), true) === undefined) fail('ENOENT')
  fail(refusalIn(path) === 'EROFS' ? 'EROFS' : 'ENOENT')
}

/**
 * A name the store has none of may still be one the host answers for (`/etc/passwd`, `/bin/sh`): it stays, and says it may not be taken
 * rather than that it is not there, which `rm -f` takes for done.
 */
async function refuseKept (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  const there = await vfs.stat(base, path, false, call).catch(() => undefined)
  if (there !== undefined) fail('EACCES')
}

/** The key of a path that may be made or removed: the devices, the root and the folders that exist only here may not. */
function changeable (found: Found, atRoot: 'EEXIST' | 'EBUSY'): string {
  if (found.place.kind === 'none') fail('ENOENT')
  if (found.place.kind !== 'files') fail(atRoot === 'EEXIST' ? 'EEXIST' : found.place.kind === 'made' ? refusalIn(found.path) : 'EACCES')
  // What the person picked stays where it is, as a mounted disk does.
  if (found.place.key === '.' || (atRoot === 'EBUSY' && isPickRoot(found.place.key))) fail(atRoot)
  return found.place.key
}

/** A rename between a pick and anywhere else is between two disks, which Linux says before it looks at the names. */
export function needOneDisk (source: Found, target: Found): void {
  const disk = (found: Found): string | undefined => found.place.kind === 'files' ? pickOf(found.place.key) : undefined
  if (disk(source) !== disk(target)) fail('EXDEV')
}

/** Both ends of a rename or a link are in one memory file system, or neither is in any: else EXDEV. */
function inMemory (vfs: Vfs, source: Found, target: Found): { memory: MemoryFs, from: string, to: string } | undefined {
  if (source.place.kind !== 'memory' && target.place.kind !== 'memory') return undefined
  if (source.place.kind !== 'memory' || target.place.kind !== 'memory' || source.place.mount !== target.place.mount) fail('EXDEV')
  return { memory: vfs.memory(source.place), from: source.place.key, to: target.place.key }
}

const dotted = (found: Found): boolean => found.lastPart === '.' || found.lastPart === '..'

/** Nothing is made at a `.` or `..`: there already, or nothing to be in. */
async function refuseDotted (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<never> {
  await vfs.stat(base, path, true, call)
  fail('EEXIST')
}

export async function makeDirectory (vfs: Vfs, call: Call | undefined, base: string, path: string, mode = 0o755): Promise<void> {
  await vfs.at(base, path.replace(/(.)\/+$/, '$1'), false, async (found) => {
    if (dotted(found)) return await refuseDotted(vfs, call, base, path)
    if (vfs.fifos.at(found.place) !== undefined) fail('EEXIST')
    await needWrite((at) => vfs.memory(at), found.path)
    if (found.place.kind === 'memory') {
      const memory = vfs.memory(found.place)
      memory.mkdir(found.place.key)
      if (mode !== 0o755) memory.need(found.place.key).mode = mode
      return made(vfs, found.place, true)
    }
    await refuseMade(call, found)
    const key = changeable(found, 'EEXIST')
    // `/tmp` is there whether or not the site has made it.
    if (found.place.kind === 'files' && found.place.expected === true) fail('EEXIST')
    if (await vfs.isBrought(found.path, key, call)) fail('EEXIST')
    await intoExpected(vfs, found.path, async () => { await ask(async () => { await vfs.fs.mkdir(key) }) })
    await vfs.rootNames.made(key)
    newAt(key)
    if (mode !== 0o755) await keepCreated(key, mode, async () => await vfs.fs.stat(key))
    made(vfs, found.place, true)
  }, call)
}

export async function removeDirectory (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  await unlessBarred(vfs, [base, path], async () => { await removedDirectory(vfs, call, base, path) })
}

async function removedDirectory (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  await refuseSlashedLink(vfs, call, base, path)
  await vfs.at(base, path, false, async (found) => {
    if (found.lastPart === '.') fail('EINVAL')
    if (found.lastPart === '..') fail('ENOTEMPTY')
    if (vfs.fifos.at(found.place) !== undefined) fail('ENOTDIR')
    if (vfs.fifos.namesIn(found.place).length > 0) fail('ENOTEMPTY')
    await needWrite((at) => vfs.memory(at), found.path)
    if (found.place.kind === 'memory') {
      vfs.memory(found.place).rmdir(found.place.key)
      vfs.events.removed(eventPath(found.place) as string, true)
      return vfs.removedDirectory(found.path)
    }
    const key = changeable(found, 'EBUSY')
    if (linkAt(key) !== undefined) fail('ENOTDIR')
    // What it holds goes with nobody's folder: another user's files are in it.
    if (vfs.holdsServed(found.path, key)) fail('ENOTEMPTY')
    if (await vfs.isBrought(found.path, key, call)) fail('ENOTDIR')
    // A folder the host answers for (`/etc`) stays, whatever the site has stored beside it.
    if (hasFallback(found.path) && (await madeStatOf(call, found.path, false))?.filetype === Filetypes.DIRECTORY) fail('EACCES')
    const stat = await statIfPresent(vfs.fs, key)
    if (stat === undefined) await refuseKept(vfs, call, base, path)
    if (stat === undefined) return fail('ENOENT')
    if (!stat.isDirectory) fail('ENOTDIR')
    await vfs.databases?.leaveIn(key)
    let names = await ask(async () => await vfs.fs.readdir(key))
    // What is remembered of a folder with names in it is not enough to remove any of them on.
    if (names.length > 0) {
      vfs.forget(key)
      names = await ask(async () => await vfs.fs.readdir(key))
    }
    for (const name of names) {
      if (!await removable(vfs, key, name)) fail('ENOTEMPTY')
    }
    await removeUnnamed(vfs, key, names)
    await removeEmpty(vfs, key)
    forget(vfs, key, found.path)
    await vfs.rootNames.gone(key)
    vfs.events.removed(eventPath(found.place) as string, true)
  }, call)
}

/** How long an unnamed file of the site's is left alone after its last write: a tab that still holds one may be open. */
export const ABANDONED_MS = 24 * 60 * 60 * 1000

/** A file with no name, which no listing shows: one this family holds open, or one long abandoned. */
async function removable (vfs: Vfs, folder: string, name: string): Promise<boolean> {
  if (!name.startsWith(HIDDEN_PREFIX)) return false
  const key = `${folder}/${name}`
  if (vfs.nodes.find(key)?.unnamed === true) return true
  const stat = await statIfPresent(vfs.fs, key)
  return stat === undefined || stat.mtimeMs < Date.now() - ABANDONED_MS
}

/** Such files do not keep their folder: an open one goes on until it is closed. */
async function removeUnnamed (vfs: Vfs, folder: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    const key = `${folder}/${name}`
    const gone = await vfs.handles.pin(key)
    try {
      await ask(async () => { await vfs.fs.rm(key) }).catch((error: unknown) => { if (!isErrno(error, 'ENOENT')) throw error })
      vfs.nodes.drop(key)
    } finally {
      gone()
    }
  }
}

/**
 * Where the browser has no `rmdir`: orivon.fs.rm is Node's `rm`, which removes a folder only with all that is in it. So the folder is moved aside, where no
 * one can add to it by its name, looked at again and put back if a file arrived in the meantime.
 */
async function removeEmpty (vfs: Vfs, key: string): Promise<void> {
  if (await ask(async () => await vfs.removeFolder(key))) return
  const aside = `${key}.rmdir-${crypto.randomUUID()}`
  try {
    await ask(async () => { await vfs.fs.rename(key, aside) })
  } catch (error) {
    // Where the system will not move it (a watched folder on Windows), it is removed where it stands.
    if (isErrno(error, 'ENOENT')) throw error
    await ask(async () => { await vfs.fs.rm(key, { recursive: true }) })
    return
  }
  const arrived = await ask(async () => await vfs.fs.readdir(aside))
  if (arrived.length === 0) {
    await ask(async () => { await vfs.fs.rm(aside, { recursive: true }) })
    return
  }
  await putBack(vfs, aside, key, arrived)
  fail('ENOTEMPTY')
}

async function putBack (vfs: Vfs, aside: string, key: string, names: readonly string[]): Promise<void> {
  try {
    await ask(async () => { await vfs.fs.rename(aside, key) })
  } catch {
    // A new folder of the name has files of its own by now: what was here goes in beside them.
    for (const name of names) await ask(async () => { await vfs.fs.rename(`${aside}/${name}`, `${key}/${name}`) }).catch(() => {})
    if ((await ask(async () => await vfs.fs.readdir(aside))).length === 0) await ask(async () => { await vfs.fs.rm(aside, { recursive: true }) })
  }
}

export async function unlinkFile (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  await unlessBarred(vfs, [base, path], async () => { await unlinkedFile(vfs, call, base, path) })
}

async function unlinkedFile (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  await refuseSlashedLink(vfs, call, base, path)
  await vfs.at(base, path, false, async (found) => {
    if (dotted(found)) fail('EISDIR')
    await needWrite((at) => vfs.memory(at), found.path)
    if (vfs.fifos.at(found.place) !== undefined) {
      if (found.trailingSlash) fail('ENOTDIR')
      vfs.fifos.remove(found.place)
      return vfs.events.removed(eventPath(found.place) as string, false)
    }
    if (found.place.kind === 'mqueue' && found.place.name !== '') {
      if (vfs.queues?.remove(found.place.name) !== true) fail('ENOENT')
      return
    }
    if (found.place.kind === 'memory') {
      const memory = vfs.memory(found.place)
      if (found.trailingSlash) fail(memory.need(found.place.key).kind === 'directory' ? 'EISDIR' : 'ENOTDIR')
      const node = memory.need(found.place.key)
      memory.unlink(found.place.key)
      return vfs.events.removed(eventPath(found.place) as string, false, node.nlink > 0)
    }
    const key = changeable(found, 'EBUSY')
    if (found.trailingSlash) {
      const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
      fail(stat.isDirectory ? 'EISDIR' : 'ENOTDIR')
    }
    const gone = await vfs.handles.pin(key)
    try {
      await keepOfOpen(vfs, key)
      await ask(async () => { await vfs.fs.rm(key) })
      vfs.nodes.drop(key)
    } catch (error) {
      if (isErrno(error, 'ENOENT') && await vfs.isBrought(found.path, key, call)) fail(vfs.holdsServed(found.path, key) ? 'EISDIR' : 'EACCES')
      if (isErrno(error, 'ENOENT')) await refuseKept(vfs, call, base, path)
      if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) throw error
      if ((await statIfPresent(vfs.fs, key))?.isDirectory === true) fail('EISDIR')
      throw error
    } finally {
      gone()
    }
    await vfs.rootNames.gone(key)
    vfs.events.removed(eventPath(found.place) as string, false)
  }, call)
}

/** The file at `key` is about to lose that name: where it is open it keeps what the store knew of it, its mode first. */
async function keepOfOpen (vfs: Vfs, key: string): Promise<void> {
  const open = vfs.nodes.find(key)
  const record = open === undefined ? undefined : await recordFor(key)
  if (open !== undefined && record !== undefined) open.kept = record
}

/** A file a FIFO is renamed over goes away: answers whether there was one. */
async function removeReplaced (vfs: Vfs, target: Found): Promise<boolean> {
  if (target.place.kind === 'memory') {
    if (vfs.memory(target.place).find(target.place.key) === undefined) return false
    vfs.memory(target.place).unlink(target.place.key)
    return true
  }
  const key = changeable(target, 'EBUSY')
  const stat = await statIfPresent(vfs.fs, key)
  if (stat === undefined) return false
  if (stat.isDirectory) fail('EISDIR')
  await keepOfOpen(vfs, key)
  await ask(async () => { await vfs.fs.rm(key) })
  vfs.nodes.drop(key)
  return true
}

/** A link written with a slash after it is followed by nothing that moves or removes a name: Linux says ENOTDIR. */
async function refuseSlashedLink (vfs: Vfs, call: Call | undefined, base: string, path: string): Promise<void> {
  const bare = path.replace(/\/+$/, '')
  if (bare === path || bare === '') return
  const stat = await vfs.stat(base, bare, false, call, true).catch((error: unknown) => {
    if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) return undefined
    throw error
  })
  if (stat?.filetype === Filetypes.SYMBOLIC_LINK) fail('ENOTDIR')
}

/** A folder that no longer is: what had it open has no folder to resolve a path in. */
function forget (vfs: Vfs, key: string, path: string): void {
  vfs.nodes.drop(key)
  vfs.removedDirectory(path)
}

export async function renamePath (vfs: Vfs, call: Call | undefined, fromBase: string, from: string, toBase: string, to: string): Promise<void> {
  await unlessBarred(vfs, [fromBase, from, toBase, to], async () => { await renamedPath(vfs, call, fromBase, from, toBase, to) })
}

async function renamedPath (vfs: Vfs, call: Call | undefined, fromBase: string, from: string, toBase: string, to: string): Promise<void> {
  await refuseSlashedLink(vfs, call, fromBase, from)
  await refuseSlashedLink(vfs, call, toBase, to)
  await vfs.at(fromBase, from, false, async (source) => {
    await vfs.at(toBase, to, false, async (target) => {
      if (dotted(source) || dotted(target)) {
        // What a name is looked for in comes before the name: `file/.` is ENOTDIR and `missing/.` ENOENT.
        for (const [base, path, found] of [[fromBase, from, source], [toBase, to, target]] as const) {
          const above = await (dotted(found) ? vfs.stat(base, path, true, call) : vfs.stat('/', dirname(found.path), true, call))
          if (above.filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
        }
        fail('EBUSY')
      }
      needOneDisk(source, target)
      // Neither moved nor replaced: what took its name in the site's folder would stand in its place from then on.
      for (const { place, path } of [source, target]) if (place.kind === 'files' && await vfs.isBrought(path, place.key, call)) fail('EACCES')
      await needWrite((at) => vfs.memory(at), source.path)
      await needWrite((at) => vfs.memory(at), target.path)
      if (vfs.fifos.at(source.place) !== undefined) {
        if (source.trailingSlash || target.trailingSlash) fail('ENOTDIR')
        // Two names that are one: rename(2) does nothing.
        if (vfs.fifos.at(target.place) === vfs.fifos.at(source.place)) return
        const onPipe = vfs.fifos.at(target.place) !== undefined
        const replaced = await removeReplaced(vfs, target) || onPipe
        vfs.fifos.move(source.place, target.place)
        return vfs.events.moved(eventPath(source.place) as string, eventPath(target.place) as string, false, replaced)
      }
      // A folder replaces no FIFO, and no folder that holds one, which the store cannot see.
      const onFifo = vfs.fifos.at(target.place) !== undefined
      if (onFifo || vfs.fifos.namesIn(target.place).length > 0) {
        if ((await vfs.stat('/', source.path, false, call)).filetype === Filetypes.DIRECTORY) fail(onFifo ? 'ENOTDIR' : 'ENOTEMPTY')
      }
      const held = inMemory(vfs, source, target)
      if (held !== undefined) {
        if ((source.trailingSlash || target.trailingSlash) && held.memory.need(held.from).kind !== 'directory') fail('ENOTDIR')
        const isDirectory = held.memory.need(held.from).kind === 'directory'
        const replaced = held.memory.find(held.to) !== undefined
        if (!held.memory.rename(held.from, held.to)) return
        // What replaced a FIFO has taken its name from it.
        vfs.fifos.remove(target.place)
        vfs.movedFolder(source.path, target.path)
        vfs.events.moved(eventPath(source.place) as string, eventPath(target.place) as string, isDirectory, replaced)
        return
      }
      const fromKey = changeable(source, 'EBUSY')
      const toKey = changeable(target, 'EBUSY')
      if (source.trailingSlash || target.trailingSlash) {
        const stat = await statIfPresent(vfs.fs, fromKey) ?? fail('ENOENT')
        if (!stat.isDirectory) fail('ENOTDIR')
      }
      if (fromKey === toKey) {
        if (await statIfPresent(vfs.fs, fromKey) === undefined) fail('ENOENT')
        return
      }
      // Onto a folder it lies under, Linux says the folder is not empty, whatever the source is.
      if (fromKey.startsWith(`${toKey}/`) && await statIfPresent(vfs.fs, fromKey) !== undefined) fail('ENOTEMPTY')
      if (toKey.startsWith(`${fromKey}/`)) {
        const moving = await statIfPresent(vfs.fs, fromKey) ?? fail('ENOENT')
        fail(moving.isDirectory ? 'EINVAL' : 'ENOTDIR')
      }
      const watched = vfs.events.watching
      const isDirectory = watched && (await statIfPresent(vfs.fs, fromKey))?.isDirectory === true
      const replaced = watched && await statIfPresent(vfs.fs, toKey) !== undefined
      const gone = await vfs.handles.pin(toKey)
      try {
        await keepOfOpen(vfs, toKey)
        try {
          await intoExpected(vfs, target.path, async () => { await move(vfs, fromKey, toKey) })
        } catch (error) {
          if (isErrno(error, 'ENOENT') && await statIfPresent(vfs.fs, fromKey) === undefined) await refuseKept(vfs, call, fromBase, from)
          throw await renameError(vfs, fromKey, toKey, error)
        }
        // Two names of one file: both stay, as rename(2) leaves them.
        if (sameFile(fromKey, toKey)) return
        vfs.fifos.remove(target.place)
        // The record of a file with several names is under none of them.
        if (fileAt(toKey) === toKey) vfs.nodes.move(fromKey, toKey)
        else vfs.nodes.drop(toKey)
      } finally {
        gone()
      }
      vfs.movedFolder(source.path, target.path)
      await vfs.rootNames.gone(fromKey)
      await vfs.rootNames.made(toKey)
      vfs.events.moved(eventPath(source.place) as string, eventPath(target.place) as string, isDirectory, replaced)
    }, call)
  }, call)
}

/** A program's rename in a picked folder is made by the page's `fs`, which has a queue of its own to wait in. */
const inTurn = turns()

/** A rename past the files this program holds open, where the system will not move them (../../../fs/rename-over-open.ts). */
async function move (vfs: Vfs, from: string, to: string): Promise<void> {
  // The page takes a pick's renames in turn, and its refusal is the answer.
  if (isPickedPath(from)) return await ask(async () => { await vfs.fs.rename(from, to) })
  // None of it takes a place in the line of file calls (host.ts): those that hold every one may wait for this (between-names.ts).
  await inTurn(async () => {
    await renameOverOpen({
      rename: async (source, target) => { await vfs.ownFs.rename(source, target) },
      rm: async (path) => { await vfs.ownFs.rm(path) },
      stat: async (path) => await vfs.ownFs.stat(path).catch((error: unknown) => {
        if (isErrno(error, 'ENOENT')) return undefined
        throw error
      }),
      without: vfs.betweenNames.without,
      holds: (key) => vfs.handles.holds(key),
      giveBackIn: async (folder) => await vfs.handles.giveBackIn(folder)
    }, from, to, (error) => isErrno(error, 'EPERM') || isErrno(error, 'EACCES') || isErrno(error, 'EBUSY'))
  })
}

/** Why a rename failed, as Linux says it: a host system may word the same refusal otherwise. */
async function renameError (vfs: Vfs, from: string, to: string, error: unknown): Promise<unknown> {
  const [source, target] = await Promise.all([statIfPresent(vfs.fs, from), statIfPresent(vfs.fs, to)])
  if (source === undefined || target === undefined) return error
  if (source.isDirectory && !target.isDirectory) fail('ENOTDIR')
  if (!source.isDirectory && target.isDirectory) fail('EISDIR')
  if (target.isDirectory && errnoIn(error) !== errnoOf('ENOTEMPTY') && (await ask(async () => await vfs.fs.readdir(to))).length > 0) fail('ENOTEMPTY')
  return error
}

export async function makeSymlink (vfs: Vfs, call: Call | undefined, target: string, base: string, path: string): Promise<void> {
  if (target === '') fail('ENOENT')
  if (bytesOfText(target).length >= MAX_PATH) fail('ENAMETOOLONG')
  // A link is not a folder, so a name that ends in a slash never gets one: what is there already is EEXIST, else ENOENT.
  // The C library writes `name/` as `name/.`.
  const name = path.replace(/([^/])\/+\.?$/, '$1')
  if (name !== path) await vfs.stat(base, name, false, call).then(() => fail('EEXIST'))
  await vfs.at(base, name, false, async (found) => {
    if (dotted(found)) return await refuseDotted(vfs, call, base, path)
    if (vfs.fifos.at(found.place) !== undefined) fail('EEXIST')
    await needWrite((at) => vfs.memory(at), found.path)
    if (found.place.kind === 'memory') {
      vfs.memory(found.place).symlink(target, found.place.key)
      return made(vfs, found.place, false)
    }
    await refuseMade(call, found)
    const key = changeable(found, 'EEXIST')
    if (await statIfPresent(vfs.fs, key) !== undefined || await vfs.isBrought(found.path, key, call)) fail('EEXIST')
    if (isPickedPath(key)) fail('EPERM')
    const folder = dirname(key)
    if (folder !== '.') {
      const parent = await statIfPresent(vfs.fs, folder)
      if (parent === undefined && expectedFolderAbove(found.path) === undefined && !vfs.holdsServed(dirname(found.path), folder)) fail('ENOENT')
      if (parent !== undefined && !parent.isDirectory) fail('ENOTDIR')
    }
    await intoExpected(vfs, found.path, async () => { await createLink(key, target) })
    await vfs.rootNames.made(key)
    made(vfs, found.place, false)
  }, call)
}

/** In memory the names are of one node; on the site's files they are the shim's (fs/link-changes.ts), as `fs.link` makes them. */
export async function makeHardLink (vfs: Vfs, call: Call | undefined, fromBase: string, from: string, follow: boolean, toBase: string, to: string): Promise<void> {
  return await vfs.at(fromBase, from, follow, async (source) => {
    // `file/` asks for a folder, and a folder has no hard link: either way there is none to make.
    if (source.trailingSlash && (await vfs.stat(fromBase, from, true, call)).filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
    if (vfs.fifos.at(source.place) !== undefined) {
      return await vfs.at(toBase, to, false, async (target) => {
        if (target.place.kind !== 'memory' && target.place.kind !== 'files') fail('EXDEV')
        await needWrite((at) => vfs.memory(at), target.path)
        const taken = target.place.kind === 'memory' ? vfs.memory(target.place).find(target.place.key) !== undefined : await statIfPresent(vfs.fs, changeable(target, 'EEXIST')) !== undefined
        if (taken || vfs.fifos.at(target.place) !== undefined) fail('EEXIST')
        if (target.place.kind === 'files') await vfs.lookAbove(target.path, target.place.key)
        vfs.fifos.link(source.place, target.place)
        vfs.events.linked(eventPath(source.place) as string)
        made(vfs, target.place, false)
      }, call)
    }
    if (source.place.kind === 'memory') {
      return await vfs.at(toBase, to, false, async (target) => {
        const held = inMemory(vfs, source, target)
        await needWrite((at) => vfs.memory(at), target.path)
        held?.memory.link(held.from, held.to)
        // Linux tells the file of its new link count, then the folder of the name.
        vfs.events.linked(eventPath(source.place) as string)
        made(vfs, target.place, false)
      }, call)
    }
    // What the kernel makes up, as /proc, is a file system of its own: no name of it can be in another.
    if (source.place.kind === 'made') {
      await vfs.stat(fromBase, from, follow, call)
      return fail('EXDEV')
    }
    const key = changeable(source, 'EBUSY')
    if (await vfs.isBrought(source.path, key, call)) fail('EXDEV')
    // The store looks at both names itself, holding its token: what is there, whether it is a folder, and the folder of the new one.
    const linksHere = isPickedPath(key)
    if (follow || linksHere) {
      const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
      if (follow && await vfs.links.targetOf(key, stat) !== undefined) return await makeHardLink(vfs, call, fromBase, from, follow, toBase, to)
      // A folder has no second name, and Linux says first that the new one is taken.
      if (stat.isDirectory) return await vfs.at(toBase, to, false, async (target) => fail(target.place.kind !== 'memory' && await statIfPresent(vfs.fs, changeable(target, 'EEXIST')) !== undefined ? 'EEXIST' : 'EPERM'), call)
    }
    // As between two disks: a name in the app's files would be of the app's own file there, which is another.
    if (servedAt(key)) fail('EXDEV')
    // Linux says first that there is nothing to link, which the store is not asked for a name elsewhere.
    const elsewhere = async (): Promise<never> => fail(await statIfPresent(vfs.fs, key) === undefined ? 'ENOENT' : 'EXDEV')
    return await vfs.at(toBase, to, false, async (target) => {
      if (target.place.kind === 'memory') await elsewhere()
      // Nothing can be made under /proc, which Linux says of the name; the devices' folder is another file system.
      if (target.path.startsWith('/proc/')) fail('ENOENT')
      if (target.path.startsWith('/dev/')) await elsewhere()
      const toKey = changeable(target, 'EEXIST')
      if (pickOf(key) !== pickOf(toKey)) await elsewhere()
      // The store sees what the site keeps, not what it serves.
      if (vfs.fifos.at(target.place) !== undefined || servedAt(toKey) || vfs.holdsServed(target.path, toKey) || await vfs.isBrought(target.path, toKey, call)) fail('EEXIST')
      const refused = await needWrite((at) => vfs.memory(at), target.path).then(() => undefined, (error: unknown) => ({ error }))
      if (linksHere || target.trailingSlash || refused !== undefined) {
        if (await statIfPresent(vfs.fs, key) === undefined) fail('ENOENT')
        if (await statIfPresent(vfs.fs, toKey) !== undefined) fail('EEXIST')
      }
      if (isPickedPath(toKey)) {
        const link = vfs.linkPicked ?? fail('EPERM')
        if (refused !== undefined) throw refused.error
        await ask(async () => { await link(key, toKey) })
        vfs.forget(toKey)
        return made(vfs, target.place, false)
      }
      const folder = dirname(toKey)
      if (refused !== undefined && folder !== '.' && !vfs.knownFolder(folder) && await statIfPresent(vfs.fs, folder) === undefined && expectedFolderAbove(target.path) === undefined && !vfs.holdsServed(dirname(target.path), folder)) fail('ENOENT')
      if (target.trailingSlash) fail('ENOENT')
      if (refused !== undefined) throw refused.error
      // An open file keeps its record, and its number, while its bytes go to where both names lead.
      vfs.nodes.of(key)
      await intoExpected(vfs, target.path, async () => { await createHardLink(key, toKey) })
      await vfs.rootNames.made(toKey)
      vfs.events.linked(eventPath(source.place) as string)
      made(vfs, target.place, false)
    }, call)
  }, call)
}
