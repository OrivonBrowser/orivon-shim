// chown, lchown and fchown. orivon.fs has no owner to set (README.md's Design notes), so each checks its arguments as
// Node does, then that the path or descriptor exists, and sets nothing: the same answer as permissions.ts gives for
// a mode. The app's files belong to the one user the app runs as, so a call that asks for any owner succeeds where
// Node would fail EPERM for a user it could not become. lchown follows a link the shim keeps, as chmod does, since
// the entry that stands for it is an empty file of its own.

import { doAccess } from './core.js'
import { callbackArgument, validatedOwner, validatedPath } from './argument-checks.js'
import { assertFd, asyncHandleOf, syncHandleOf, type NodeCallback } from './handle.js'
import { confineSync, fsError, pathText, type PathLike } from './paths.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'

type OwnerCall = 'chown' | 'lchown'

/** Node's checks of a path call's arguments, in its order: the path first, then the two ids. */
function checkedOwnerArguments (path: unknown, uid: unknown, gid: unknown): void {
  validatedPath(path)
  validatedOwner(uid, 'uid')
  validatedOwner(gid, 'gid')
}

/** `fs.promises.chown` and `lchown`: arguments are checked, the path must exist, nothing is set. */
export async function doChown (path: PathLike, uid: number, gid: number, syscall: OwnerCall = 'chown'): Promise<void> {
  checkedOwnerArguments(path, uid, gid)
  await doAccess(path, syscall)
}

function ownerCall (syscall: OwnerCall): (path: PathLike, uid: number, gid: number, callback: NodeCallback<void>) => void {
  return (path, uid, gid, callback) => {
    const done = callbackArgument<NodeCallback<void>>(callback)
    checkedOwnerArguments(path, uid, gid)
    doAccess(path, syscall).then(
      () => { fromEventLoop(() => { done(null) }) },
      (error) => { fromEventLoop(() => { done(error as Error) }) }
    )
  }
}

export const chown = ownerCall('chown')
export const lchown = ownerCall('lchown')

/**
 * `exists` is the caller's existence check (fs.existsSync, which works on a page too, and which a module cannot import
 * from here). A path outside the app's files fails with the denial every call gives, before the check.
 */
export function chownSyncWith (exists: (path: PathLike) => boolean, syscall: OwnerCall, path: PathLike, uid: number, gid: number): void {
  checkedOwnerArguments(path, uid, gid)
  confineSync(path, syscall, `fs.${syscall}Sync`)
  if (!exists(path)) throw fsError('ENOENT', 'no such file or directory', syscall, pathText(path))
}

/** Node's `fchown` checks the ids, then the callback, then the descriptor; an unknown descriptor reaches the callback, never the caller. */
export function fchown (fd: number, uid: number, gid: number, callback: NodeCallback<void>): void {
  validatedOwner(uid, 'uid')
  validatedOwner(gid, 'gid')
  const done = callbackArgument<NodeCallback<void>>(callback)
  assertFd(fd)
  const handle = asyncHandleOf(fd, 'fchown')
  queueFromEventLoop(() => { done(handle instanceof Error ? handle : null) })
}

/** The descriptor must come from `openSync`, so this works in a Worker only, as every call on a descriptor of that family does. */
export function fchownSync (fd: number, uid: number, gid: number): void {
  validatedOwner(uid, 'uid')
  validatedOwner(gid, 'gid')
  assertFd(fd)
  syncHandleOf(fd, 'fchown')
}
