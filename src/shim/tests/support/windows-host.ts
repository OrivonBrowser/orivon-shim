// What Windows does otherwise than Linux to a rename, over an `orivon.fs` or a picked folder's handle of a test: neither a
// file held open nor a folder with one inside can be moved onto or away, though the open file itself may be renamed aside.

import type { FileHandle } from '../../../contracts/handles.js'

interface Files {
  open: (path: string, flags: string) => Promise<FileHandle>
  rename: (from: string, to: string) => Promise<void>
}

const denied = (): Error => Object.assign(new Error('the filesystem operation failed'), { code: 'denied', platformCode: 'EPERM' })

export function windowsRules (files: Files): { heldOpen: () => string[] } {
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
  files.rename = async (from, to) => {
    for (const { path } of held) if (path === to || path.startsWith(`${from}/`)) throw denied()
    await rename(from, to)
    for (const at of held) if (at.path === from) at.path = to
  }
  return { heldOpen: () => [...held].map((at) => at.path).sort() }
}
