// truncate, truncateSync and ftruncateSync, and fs.promises.truncate. Node's `truncate` is an open for reading and
// writing, a truncate of the descriptor and a close, and so is this one over the handle fs.open gives: the open's own
// errors (`ENOENT`, `EISDIR`), and a descriptor given as the path is refused as Node 24 refuses it, as a path that
// is not a string, a Buffer or a URL. The synchronous form does the same over the synchronous handle in a Worker. The
// page's synchronous twin has no handle, so there a length of 0 writes an empty file and any other length reads the
// file, cuts or pads it with zeros and writes it back; over the browser's cap on one synchronous call, the page's helper
// carries the bytes (sync-agent.ts).

import { callbackArgument, validatedInteger, validatedPath } from './argument-checks.js'
import { assertFd, openHandle, openHandleSync, syncHandleOf, type NodeCallback } from './handle.js'
import { announce } from './notices.js'
import { writeByPathSync } from './names.js'
import { assertRootOpenAllowed, isRootPath } from './root.js'
import { confineSync, fsError, pathText, nameUsed, type PathLike } from './paths.js'
import { guardedSync, syncFs, trySyncFs } from './sync-orivon.js'
import { toFsError } from './errors.js'
import { isPicked } from './sync-target.js'
import { fromEventLoop } from '../uncaught.js'

/** Node's length: an integer, and never below zero (a negative length truncates to nothing). */
function lengthOf (length: unknown): number {
  return Math.max(0, validatedInteger(length, 'len'))
}

/**
 * The open, the truncate and the close of `fs.promises.truncate` and the callback form. The length is checked after
 * the open, as Node checks it in `ftruncate`, so a missing file is `ENOENT` whatever the length.
 */
export async function doTruncate (path: PathLike, length: unknown = 0): Promise<void> {
  validatedPath(path)
  const handle = await openHandle(path, 'r+')
  try {
    await handle.truncate(lengthOf(length))
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  await handle.close()
}

/** `fs.truncate(path[, len], callback)`: the length, then the callback, then the path, as Node checks them. */
export function truncate (path: PathLike, callback: NodeCallback<void>): void
export function truncate (path: PathLike, length: number | undefined, callback: NodeCallback<void>): void
export function truncate (path: PathLike, ...args: readonly unknown[]): void {
  const [length, callback] = typeof args[0] === 'function' ? [0, args[0]] : [args[0] === undefined ? 0 : args[0], args[1]]
  const size = lengthOf(length)
  const done = callbackArgument<NodeCallback<void>>(callback)
  validatedPath(path)
  doTruncate(path, size).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/** The page's rewrite: what the synchronous twin without a handle can do for a truncate. */
function rewriteOnPage (path: PathLike, length: unknown): void {
  const confined = confineSync(path, 'open', 'fs.truncateSync')
  if (isRootPath(confined)) assertRootOpenAllowed('r+')
  const fs = syncFs('fs.truncateSync')
  const stat = guardedSync(() => fs.stat(confined), { syscall: 'open', path })
  if (stat.isDirectory) throw fsError('EISDIR', 'illegal operation on a directory', 'open', pathText(path))
  const size = lengthOf(length)
  if (size === stat.size) return
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(size)
  } catch {
    // A length no buffer holds is one no quota holds either.
    throw toFsError(Object.assign(new Error('the length exceeds the storage quota'), { name: 'OrivonError', code: 'internal', platformCode: 'ENOSPC' }), { syscall: 'ftruncate' })
  }
  if (size > 0) bytes.set(guardedSync(() => fs.readFile(confined), { syscall: 'read' }).subarray(0, size))
  const call = { syscall: 'ftruncate' }
  writeByPathSync('fs.truncateSync', path, confined, bytes, call, (at) => { guardedSync(() => { fs.writeFile(at, bytes) }, call) })
  announce(confined, 'change', false, nameUsed(path, confined))
}

/** `fs.truncateSync(path[, len])`. A descriptor is not a path: Node 24 refuses one as a path that is not a string, a Buffer or a URL. */
export function truncateSync (path: PathLike, length?: number | null): void {
  const wanted: unknown = length === undefined ? 0 : length
  validatedPath(path)
  if (!isPicked(path) && trySyncFs()?.open === undefined) { rewriteOnPage(path, wanted); return }
  const handle = openHandleSync(path, 'r+')
  try {
    handle.truncate(lengthOf(wanted))
  } finally {
    handle.close()
  }
}

/** `fs.ftruncateSync(fd[, len])` on a descriptor from `openSync`: the length is checked first, then the descriptor. */
export function ftruncateSync (fd: number, length: number | null = 0): void {
  const size = lengthOf(length)
  assertFd(fd)
  syncHandleOf(fd, 'ftruncate').truncate(size)
}

