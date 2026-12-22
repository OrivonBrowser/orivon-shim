// The calls that make, move and remove names: each refuses what Linux refuses, with its errno, and asks orivon.fs as few
// times as it can, looking closer only after a failure.

import { dirname } from 'path/posix'
import { errnoOf, errnoIn, fail, isErrno } from './errno.js'
import { ask, statIfPresent } from './host.js'
import { createLink, linkAt, removeLinks, renameLinks, targetOf } from './links.js'
import { expectedFolderAbove } from './places.js'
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

export async function makeDirectory (vfs: Vfs, base: string, path: string): Promise<void> {
  await vfs.at(base, path.replace(/(.)\/+$/, '$1'), false, async (found) => {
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
    const key = changeable(found, 'EBUSY')
    if (linkAt(key) !== undefined) fail('ENOTDIR')
    const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
    if (!stat.isDirectory) fail('ENOTDIR')
    if ((await ask(async () => await vfs.fs.readdir(key))).length > 0) fail('ENOTEMPTY')
    // orivon.fs.rm is Node's `rm`, which refuses a folder without `recursive`; it was found empty above.
    await ask(async () => { await vfs.fs.rm(key, { recursive: true }) })
    forget(vfs, key, found.path)
    await removeLinks(key)
    await vfs.rootNames.gone(key)
  })
}

export async function unlinkFile (vfs: Vfs, base: string, path: string): Promise<void> {
  await vfs.at(base, path, false, async (found) => {
    const key = changeable(found, 'EBUSY')
    if (found.trailingSlash) {
      const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
      fail(stat.isDirectory ? 'EISDIR' : 'ENOTDIR')
    }
    try {
      await ask(async () => { await vfs.fs.rm(key) })
    } catch (error) {
      if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) throw error
      if ((await statIfPresent(vfs.fs, key))?.isDirectory === true) fail('EISDIR')
      throw error
    }
    vfs.nodes.drop(key)
    await removeLinks(key)
    await vfs.rootNames.gone(key)
  })
}

/** A folder that no longer is: what had it open has no folder to resolve a path in. */
function forget (vfs: Vfs, key: string, path: string): void {
  vfs.nodes.drop(key)
  for (const directory of vfs.directories) if (directory.path === path) directory.path = undefined
}

export async function renamePath (vfs: Vfs, fromBase: string, from: string, toBase: string, to: string): Promise<void> {
  await vfs.at(fromBase, from, false, async (source) => {
    await vfs.at(toBase, to, false, async (target) => {
      for (const found of [source, target]) if (found.lastPart === '.' || found.lastPart === '..') fail('EBUSY')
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
      try {
        await intoExpected(vfs, target.path, async () => { await ask(async () => { await vfs.fs.rename(fromKey, toKey) }) })
      } catch (error) {
        throw await renameError(vfs, fromKey, toKey, error)
      }
      vfs.nodes.move(fromKey, toKey)
      for (const directory of vfs.directories) {
        if (directory.path === source.path || directory.path?.startsWith(`${source.path}/`) === true) {
          directory.path = `${target.path}${directory.path.slice(source.path.length)}`
        }
      }
      await renameLinks(fromKey, toKey)
      await vfs.rootNames.gone(fromKey)
      await vfs.rootNames.made(toKey)
    })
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

export async function makeSymlink (vfs: Vfs, target: string, base: string, path: string): Promise<void> {
  if (target === '') fail('ENOENT')
  await vfs.at(base, path.replace(/(.)\/+$/, '$1'), false, async (found) => {
    const key = changeable(found, 'EEXIST')
    if (await statIfPresent(vfs.fs, key) !== undefined) fail('EEXIST')
    const folder = dirname(key)
    if (folder !== '.') {
      const parent = await statIfPresent(vfs.fs, folder)
      if (parent === undefined && expectedFolderAbove(found.path) === undefined) fail('ENOENT')
      if (parent !== undefined && !parent.isDirectory) fail('ENOTDIR')
    }
    await intoExpected(vfs, found.path, async () => { await createLink(vfs.fs, key, target) })
    await vfs.rootNames.made(key)
  })
}

/** orivon.fs has no hard link: it fails as on a volume that has none, after what would be refused first anyway. */
export async function makeHardLink (vfs: Vfs, fromBase: string, from: string, follow: boolean, toBase: string, to: string): Promise<never> {
  return await vfs.at(fromBase, from, follow, async (source) => {
    const key = changeable(source, 'EBUSY')
    const stat = await statIfPresent(vfs.fs, key) ?? fail('ENOENT')
    if (follow && await targetOf(key, stat) !== undefined) return await makeHardLink(vfs, fromBase, from, follow, toBase, to)
    if (stat.isDirectory) fail('EPERM')
    return await vfs.at(toBase, to, false, async (target) => {
      const toKey = changeable(target, 'EEXIST')
      if (await statIfPresent(vfs.fs, toKey) !== undefined) fail('EEXIST')
      const folder = dirname(toKey)
      if (folder !== '.' && await statIfPresent(vfs.fs, folder) === undefined) fail('ENOENT')
      return fail('EPERM')
    })
  })
}
