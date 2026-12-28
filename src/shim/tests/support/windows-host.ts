// What Windows does otherwise than Linux to a rename, over an `orivon.fs` or a picked folder's handle of a test: neither a
// file held open nor a folder with one inside can be moved onto or away, though the open file itself may be renamed aside.

import type { FileHandle } from '../../../contracts/handles.js'
import type { SyncFileHandle } from '../../wasi/host.js'

interface Files {
  open: (path: string, flags: string) => Promise<FileHandle>
  rename: (from: string, to: string) => Promise<void>
}

const denied = (): Error => Object.assign(new Error('the filesystem operation failed'), { code: 'denied', platformCode: 'EPERM' })

interface SyncFiles {
  open?: (path: string, flags: string) => SyncFileHandle
  rename: (from: string, to: string) => void
}

/** `twin` is the same folder's synchronous side, whose open files and renames are judged with the others. */
export function windowsRules (files: Files, twin?: SyncFiles): { heldOpen: () => string[] } {
  const held = new Set<{ path: string }>()
  const open = files.open.bind(files)
  const rename = files.rename.bind(files)
  files.open = async (path, flags) => {
    const handle = await open(path, flags)
    const at = { path }
    held.add(at)
    return Object.assign(Object.create(handle) as FileHandle, {
      close: async () => { held.delete(at); await handle.close() }
    })
  }
  const allow = (from: string, to: string): void => {
    for (const { path } of held) if (path === to || path.startsWith(`${from}/`)) throw denied()
  }
  const follow = (from: string, to: string): void => { for (const at of held) if (at.path === from) at.path = to }
  files.rename = async (from, to) => {
    allow(from, to)
    await rename(from, to)
    follow(from, to)
  }
  if (twin !== undefined) {
    const openSync = twin.open?.bind(twin)
    const renameSync = twin.rename.bind(twin)
    twin.rename = (from, to) => {
      allow(from, to)
      renameSync(from, to)
      follow(from, to)
    }
    if (openSync !== undefined) {
      twin.open = (path, flags) => {
        const handle = openSync(path, flags)
        const at = { path }
        held.add(at)
        return { ...handle, close: () => { held.delete(at); handle.close() } }
      }
    }
  }
  return { heldOpen: () => [...held].map((at) => at.path).sort() }
}
