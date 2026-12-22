// `utimes` to about now also moves the disk's own time, so that another tab, thread or program that reads the file's time
// sees it move: `proper-lockfile` refreshes a lock so. The first byte is written again (an empty file is truncated to its
// length), and in a folder a file is made and removed. It is best effort: a time that cannot be moved is still kept.

import { getOrivon } from '../orivon-global.js'
import { guarded } from './paths.js'
import { guardedSync, type SyncOrivonFs } from './sync-orivon.js'
import { isRootPath } from './root.js'
import type { FileStat } from '../../contracts/handles.js'

/** Times set further than this from now are a copy of another time, and the disk's own time stays. */
const NOW_MS = 2000

export function touches (identity: string, mtimeSeconds: number): boolean {
  return !identity.startsWith('/') && !isRootPath(identity) && Math.abs(mtimeSeconds * 1000 - Date.now()) <= NOW_MS
}

const probeIn = (folder: string): string => `${folder}/.orivon-shim-touch-${Math.random().toString(36).slice(2, 10)}`

export async function touch (path: string, stat: FileStat): Promise<boolean> {
  const fs = getOrivon().fs
  try {
    if (stat.isDirectory) {
      const probe = probeIn(path)
      await guarded(async () => { await (await fs.open(probe, 'wx')).close() })
      await guarded(async () => { await fs.rm(probe) })
    } else {
      await guarded(async () => {
        const handle = await fs.open(path, 'r+')
        try {
          if (stat.size === 0) await handle.truncate(0)
          else await handle.write({ position: 0, data: await handle.read({ position: 0, length: 1 }) })
        } finally {
          await handle.close()
        }
      })
    }
    return true
  } catch {
    return false
  }
}

/** `touch`, blocking. A page's twin has no handles: there a folder and an empty file are touched, and another file's time stays. */
export function touchSync (twin: SyncOrivonFs, path: string, stat: FileStat): boolean {
  try {
    if (stat.isDirectory) {
      const probe = probeIn(path)
      guardedSync(() => { twin.writeFile(probe, new Uint8Array(0)) })
      guardedSync(() => { twin.rm(probe) })
    } else if (stat.size === 0) {
      guardedSync(() => { twin.writeFile(path, new Uint8Array(0)) })
    } else if (twin.open !== undefined) {
      const handle = twin.open(path, 'r+')
      try {
        handle.write({ position: 0, data: handle.read({ position: 0, length: 1 }) })
      } finally {
        handle.close()
      }
    } else {
      return false
    }
    return true
  } catch {
    return false
  }
}
