// link and linkSync, and fs.promises.link. A path that two names answer for cannot be made sound over orivon.fs: it
// has no hard link, and a removal through one name would take the bytes from the other. So the call fails as it does on
// a volume that has none (FAT, exFAT): after Node's argument checks, the source must exist and the destination must be
// free in a folder that exists, each failing as Node's own, and any other call is `EPERM`, naming both paths. A
// library that tries a hard link and falls back on a copy (a package store, a content-addressed cache) takes its
// fallback.

import { dirname } from 'path/posix'
import { doAccess } from './core.js'
import { callbackArgument, validatedPath } from './argument-checks.js'
import { fsError, pathText, confineSync, type NodeFsError, type PathLike } from './paths.js'
import type { NodeCallback } from './handle.js'
import { fromEventLoop } from '../uncaught.js'

function missing (from: string, to: string): NodeFsError {
  return fsError('ENOENT', 'no such file or directory', 'link', from, to)
}

/** The refusal of a volume with no hard links: `EPERM: operation not permitted, link 'a' -> 'b'`. */
function refusal (from: string, to: string): NodeFsError {
  return fsError('EPERM', 'operation not permitted', 'link', from, to)
}

/** Whether `path` exists; a failure that is not a missing path (a path outside the app's files) is thrown as it is. */
async function present (path: string): Promise<boolean> {
  try {
    await doAccess(path, 'link')
    return true
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return false
    throw error
  }
}

export async function doLink (existingPath: PathLike, newPath: PathLike): Promise<void> {
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  const [from, to] = [pathText(existingPath), pathText(newPath)]
  if (!await present(from)) throw missing(from, to)
  if (await present(to)) throw fsError('EEXIST', 'file already exists', 'link', from, to)
  if (!await present(dirname(to))) throw missing(from, to)
  throw refusal(from, to)
}

export function link (existingPath: PathLike, newPath: PathLike, callback: NodeCallback<void>): void {
  const done = callbackArgument<NodeCallback<void>>(callback)
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  doLink(existingPath, newPath).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/**
 * `exists` is the caller's existence check (fs.existsSync, which works on a page too, and which a module cannot import
 * from here). A path outside the app's files, or a picked one, fails before it, as it does for every synchronous call.
 */
export function linkSyncWith (exists: (path: PathLike) => boolean, existingPath: PathLike, newPath: PathLike): never {
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  const [from, to] = [pathText(existingPath), pathText(newPath)]
  confineSync(existingPath, 'link', 'fs.linkSync')
  confineSync(newPath, 'link', 'fs.linkSync')
  if (!exists(from)) throw missing(from, to)
  if (exists(to)) throw fsError('EEXIST', 'file already exists', 'link', from, to)
  if (!exists(dirname(to))) throw missing(from, to)
  throw refusal(from, to)
}
