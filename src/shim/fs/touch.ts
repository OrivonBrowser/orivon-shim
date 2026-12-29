// `utimes` of a folder to about now also moves the disk's own time, so that another program that reads it sees it move:
// `proper-lockfile` refreshes a lock folder so. A file is made in the folder and removed. It is best effort, and only for a
// folder: a file's time cannot be moved without writing its bytes, which another tab may be writing, so a file's time is
// kept beside it (times.ts) and the disk's stays.

import { guarded } from './paths.js'
import { guardedSync, type SyncOrivonFs } from './sync-orivon.js'
import { isUnnamed } from './shim-folders.js'
import { isRootPath } from './root.js'
import { appFs } from './disk-names.js'

/** Times set further than this from now are a copy of another time, and the disk's own time stays. */
const NOW_MS = 2000

export function touches (identity: string, mtimeSeconds: number): boolean {
  return !identity.startsWith('/') && !isRootPath(identity) && Math.abs(mtimeSeconds * 1000 - Date.now()) <= NOW_MS
}

const PROBE = '.orivon-shim-touch-'
const probeIn = (folder: string): string => `${folder}/${PROBE}${Math.random().toString(36).slice(2, 10)}`

/** Whether every entry of `names` is a refresh's file, one not yet removed or left by a page that closed in between, or a program's file with no name, which keeps no folder. */
const onlyProbes = (names: readonly string[]): boolean => names.every((name) => name.startsWith(PROBE) || isUnnamed(name))

/** Removes what refreshes left in `folder`: false where it holds anything else, or cannot be read. */
export async function clearProbes (folder: string): Promise<boolean> {
  try {
    const names = await guarded(async () => await appFs().readdir(folder))
    if (!onlyProbes(names)) return false
    for (const name of names) await guarded(async () => { await appFs().rm(`${folder}/${name}`) }).catch(() => {})
    return true
  } catch {
    return false
  }
}

/** `clearProbes`, blocking. */
export function clearProbesSync (twin: SyncOrivonFs, folder: string): boolean {
  try {
    const names = guardedSync(() => twin.readdir(folder))
    if (!onlyProbes(names)) return false
    for (const name of names) {
      try { guardedSync(() => { twin.rm(`${folder}/${name}`) }) } catch { /* its own refresh removed it */ }
    }
    return true
  } catch {
    return false
  }
}

/** Whether the folder's time was moved. */
export async function touch (folder: string): Promise<boolean> {
  const fs = appFs()
  const probe = probeIn(folder)
  try {
    await guarded(async () => { await (await fs.open(probe, 'wx')).close() })
    await guarded(async () => { await fs.rm(probe) })
    return true
  } catch {
    return false
  }
}

/** `touch`, blocking. */
export function touchSync (twin: SyncOrivonFs, folder: string): boolean {
  const probe = probeIn(folder)
  try {
    guardedSync(() => { twin.writeFile(probe, new Uint8Array(0)) })
    guardedSync(() => { twin.rm(probe) })
    return true
  } catch {
    return false
  }
}
