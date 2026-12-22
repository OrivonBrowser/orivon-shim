// chmod and lchmod. orivon.fs has no mode to set, so the shim keeps it (modes.ts): the path must exist and be inside the
// app's files, and `stat` answers the mode from then on. ownership.ts is chown's.

import { findStat } from './core.js'
import { findStatSync } from './core-sync.js'
import { changeMode } from './modes.js'
import { flushRecords, flushRecordsSync } from './records.js'
import { trySyncFs } from './sync-orivon.js'
import { systemAccess } from './system-bin.js'
import { assertMode, confineSync, fsError, pathText, type PathLike } from './paths.js'
import type { NodeCallback } from './handle.js'
import { fromEventLoop } from '../uncaught.js'

export async function doChmod (path: PathLike, mode: unknown): Promise<void> {
  assertMode(mode)
  // A program the shim installs is refused here (`EPERM`): its stat would answer, and the mode would be kept.
  systemAccess(path, 'chmod')
  const { stat, identity } = await findStat(path, 'chmod', true)
  changeMode(identity, stat, mode)
  await flushRecords()
}

export function chmod (path: PathLike, mode: unknown, callback: NodeCallback<void>): void {
  assertMode(mode)
  doChmod(path, mode).then(
    () => { fromEventLoop(() => { callback(null) }) },
    (error) => { fromEventLoop(() => { callback(error as Error) }) }
  )
}

/** As `chmod`; a function of its own, so it carries Node's name, `lchmod`, where Node has it (macOS). */
export function lchmod (path: PathLike, mode: unknown, callback: NodeCallback<void>): void {
  chmod(path, mode, callback)
}

/**
 * With a synchronous twin (the page's or a Worker's) the mode is kept. Without one, `exists` (fs.existsSync, which works
 * there too) is the only check there is: it answers false for a path outside the app's files, so the confinement check
 * comes first and reports the denial the asynchronous forms do, and nothing is kept.
 */
export function chmodSyncWith (exists: (path: PathLike) => boolean, path: PathLike, mode: unknown): void {
  assertMode(mode)
  systemAccess(path, 'chmod')
  if (trySyncFs() === undefined) {
    confineSync(path, 'chmod', 'fs.chmodSync')
    if (!exists(path)) throw fsError('ENOENT', 'no such file or directory', 'chmod', pathText(path))
    return
  }
  const { stat, identity } = findStatSync(path, 'chmod', 'fs.chmodSync', true)
  changeMode(identity, stat, mode)
  flushRecordsSync('fs.chmodSync')
}
