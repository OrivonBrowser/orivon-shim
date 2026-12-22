// The calls that make, move and remove names: each refuses what Linux refuses, with its errno, and asks orivon.fs as few
// times as it can, looking closer only after a failure.

import { dirname } from 'path/posix'
import { errnoOf, errnoIn, fail, isErrno } from './errno.js'
import { ask, statIfPresent } from './host.js'
import type { MemoryFs } from './memory.js'
import { createHardLink, createLink, fileAt, linkAt, sameFile } from './links.js'
import { expectedFolderAbove } from './places.js'
import { MAX_PATH } from './walk.js'
import type { Found, Vfs } from './vfs.js'

/** A file made inside an expected folder the site does not have yet makes that folder first. */
export async function intoExpected<T> (vfs: Vfs, path: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const folder = expectedFolderAbove(path)
    if (folder === undefined || !isErrno(error, 'ENOENT') || await statIfPresent(vfs.fs, folder) !== undefined) throw error
    await ask(async () => { await vfs.fs.mkdir(folder, { recursive: true }) })
    await vfs.rootNames.made(folder)
    return await run()
  }
}

/** The key of a path that may be made or removed: the devices, the root and the folders that exist only here may not. */
function changeable (found: Found, atRoot: 'EEXIST' | 'EBUSY'): string {
  if (found.place.kind === 'none') fail('ENOENT')
  if (found.place.kind !== 'files') fail(atRoot === 'EEXIST' ? 'EEXIST' : 'EACCES')
  if (found.place.key === '.') fail(atRoot)
  return found.place.key
}

/** Both ends of a rename or a link are in one memory file system, or neither is in any: else EXDEV. */
function inMemory (vfs: Vfs, source: Found, target: Found): { memory: MemoryFs, from: string, to: string } | undefined {
  if (source.place.kind !== 'memory' && target.place.kind !== 'memory') return undefined
  if (source.place.kind !== 'memory' || target.place.kind !== 'memory' || source.place.mount !== target.place.mount) fail('EXDEV')
  return { memory: vfs.memory(source.place), from: source.place.key, to: target.place.key }
}

const dotted = (found: Found): boolean => found.lastPart === '.' || found.lastPart === '..'

/** Nothing is made at a `.` or `..`: there already, or nothing to be in. */
async function refuseDotted (vfs: Vfs, base: string, path: string): Promise<never> {
  await vfs.stat(base, path, true)
  fail('EEXIST')
}

export async function makeDirectory (vfs: Vfs, base: string, path: string): Promise<void> {
  await vfs.at(base, path.replace(/(.)\/+$/, '$1'), false, async (found) => {
    if (dotted(found)) return await refuseDotted(vfs, base, path)
    if (found.place.kind === 'memory') return vfs.memory(found.place).mkdir(found.place.key)
    const key = changeable(found, 'EEXIST')
    // `/tmp` is there whether or not the site has made it.
    if (found.place.kind === 'files' && found.place.expected === true) fail('EEXIST')
    await intoExpected(vfs, found.path, async () => { await ask(async () => { await vfs.fs.mkdir(key) }) })
    await vfs.rootNames.made(key)
  })
}

export async function removeDirectory (vfs: Vfs, base: string, path: string): Promise<void> {
  await vfs.at(base, path, false, async (found) => {
    if (found.lastPart === '.') fail('EINVAL')
    if (found.lastPart === '..') fail('ENOTEMPTY')
    if (found.place.kind === 'memory') {
      vfs.memory(found.place).rmdir(found.place.key)
      return vfs.removedDirectory(found.path)
    }
    const key = changeable(found, 'EBUSY')
    if (linkAt(key) !== undefined) fail('ENOTDIR')
    const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
    if (!stat.isDirectory) fail('ENOTDIR')
    if ((await ask(async () => await vfs.fs.readdir(key))).length > 0) fail('ENOTEMPTY')
    await removeEmpty(vfs, key)
    forget(vfs, key, found.path)
    await vfs.rootNames.gone(key)
  })
}

/**
 * orivon.fs.rm is Node's `rm`, which removes a folder only with all that is in it. So the folder is moved aside, where no
 * one can add to it by its name, looked at again and put back if a file arrived in the meantime.
 */
async function removeEmpty (vfs: Vfs, key: string): Promise<void> {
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

export async function unlinkFile (vfs: Vfs, base: string, path: string): Promise<void> {
  await vfs.at(base, path, false, async (found) => {
    if (found.place.kind === 'memory') {
      const memory = vfs.memory(found.place)
      if (found.trailingSlash) fail(memory.need(found.place.key).kind === 'directory' ? 'EISDIR' : 'ENOTDIR')
      return memory.unlink(found.place.key)
    }
    const key = changeable(found, 'EBUSY')
    if (found.trailingSlash) {
      const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
      fail(stat.isDirectory ? 'EISDIR' : 'ENOTDIR')
    }
    await vfs.handles.pin(key)
    try {
      await ask(async () => { await vfs.fs.rm(key) })
    } catch (error) {
      if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) throw error
      if ((await statIfPresent(vfs.fs, key))?.isDirectory === true) fail('EISDIR')
      throw error
    }
    vfs.nodes.drop(key)
    await vfs.rootNames.gone(key)
  })
}

/** A folder that no longer is: what had it open has no folder to resolve a path in. */
function forget (vfs: Vfs, key: string, path: string): void {
  vfs.nodes.drop(key)
  vfs.removedDirectory(path)
}

export async function renamePath (vfs: Vfs, fromBase: string, from: string, toBase: string, to: string): Promise<void> {
  await vfs.at(fromBase, from, false, async (source) => {
    await vfs.at(toBase, to, false, async (target) => {
      for (const found of [source, target]) if (found.lastPart === '.' || found.lastPart === '..') fail('EBUSY')
      const held = inMemory(vfs, source, target)
      if (held !== undefined) {
        if ((source.trailingSlash || target.trailingSlash) && held.memory.need(held.from).kind !== 'directory') fail('ENOTDIR')
        if (held.memory.rename(held.from, held.to)) vfs.movedFolder(source.path, target.path)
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
      if (toKey.startsWith(`${fromKey}/`)) fail('EINVAL')
      await vfs.handles.pin(toKey)
      try {
        await intoExpected(vfs, target.path, async () => { await move(vfs, fromKey, toKey) })
      } catch (error) {
        throw await renameError(vfs, fromKey, toKey, error)
      }
      // Two names of one file: both stay, as rename(2) leaves them.
      if (sameFile(fromKey, toKey)) return
      // The record of a file with several names is under none of them.
      if (fileAt(toKey) === toKey) vfs.nodes.move(fromKey, toKey)
      else vfs.nodes.drop(toKey)
      vfs.movedFolder(source.path, target.path)
      await vfs.rootNames.gone(fromKey)
      await vfs.rootNames.made(toKey)
    })
  })
}

/**
 * Linux moves a file onto one that is open, and a folder with open files in it. Windows refuses both, so there the open file
 * is moved out of the way and removed once its name is taken, and the folder's files are given back and opened again by
 * their new names when next used. Between the two moves of the first the name leads nowhere, which another program can see.
 */
async function move (vfs: Vfs, from: string, to: string): Promise<void> {
  const rename = async (source: string, target: string): Promise<void> => { await ask(async () => { await vfs.fs.rename(source, target) }) }
  try {
    await rename(from, to)
  } catch (error) {
    if (!isErrno(error, 'EPERM') && !isErrno(error, 'EACCES') && !isErrno(error, 'EBUSY')) throw error
    if (vfs.handles.holds(to)) {
      const aside = `${to}.replaced-${crypto.randomUUID()}`
      await rename(to, aside)
      try {
        await rename(from, to)
      } catch (again) {
        await rename(aside, to)
        throw again
      }
      await ask(async () => { await vfs.fs.rm(aside) })
    } else if (await vfs.handles.giveBackIn(from)) await rename(from, to)
    else throw error
  }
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

export async function makeSymlink (vfs: Vfs, target: string, base: string, path: string): Promise<void> {
  if (target === '') fail('ENOENT')
  if (new TextEncoder().encode(target).length > MAX_PATH) fail('ENAMETOOLONG')
  await vfs.at(base, path.replace(/(.)\/+$/, '$1'), false, async (found) => {
    if (dotted(found)) return await refuseDotted(vfs, base, path)
    if (found.place.kind === 'memory') return vfs.memory(found.place).symlink(target, found.place.key)
    const key = changeable(found, 'EEXIST')
    if (await statIfPresent(vfs.fs, key) !== undefined) fail('EEXIST')
    const folder = dirname(key)
    if (folder !== '.') {
      const parent = await statIfPresent(vfs.fs, folder)
      if (parent === undefined && expectedFolderAbove(found.path) === undefined) fail('ENOENT')
      if (parent !== undefined && !parent.isDirectory) fail('ENOTDIR')
    }
    await intoExpected(vfs, found.path, async () => { await createLink(key, target) })
    await vfs.rootNames.made(key)
  })
}

/** In memory the names are of one node; on the site's files they are the shim's (fs/link-changes.ts), as `fs.link` makes them. */
export async function makeHardLink (vfs: Vfs, fromBase: string, from: string, follow: boolean, toBase: string, to: string): Promise<void> {
  return await vfs.at(fromBase, from, follow, async (source) => {
    if (source.place.kind === 'memory') {
      return await vfs.at(toBase, to, false, async (target) => {
        const held = inMemory(vfs, source, target)
        held?.memory.link(held.from, held.to)
      })
    }
    const key = changeable(source, 'EBUSY')
    const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
    if (follow && await vfs.links.targetOf(key, stat) !== undefined) return await makeHardLink(vfs, fromBase, from, follow, toBase, to)
    if (stat.isDirectory) fail('EPERM')
    return await vfs.at(toBase, to, false, async (target) => {
      if (target.place.kind === 'memory') fail('EXDEV')
      const toKey = changeable(target, 'EEXIST')
      if (await statIfPresent(vfs.fs, toKey) !== undefined) fail('EEXIST')
      const folder = dirname(toKey)
      if (folder !== '.' && await statIfPresent(vfs.fs, folder) === undefined && expectedFolderAbove(target.path) === undefined) fail('ENOENT')
      if (target.trailingSlash) fail('ENOENT')
      // An open file keeps its record, and its number, while its bytes go to where both names lead.
      vfs.nodes.of(key)
      await intoExpected(vfs, target.path, async () => { await createHardLink(key, toKey) })
      await vfs.rootNames.made(toKey)
    })
  })
}
