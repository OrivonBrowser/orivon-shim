// The rename that replaces nothing, as `renameat2(RENAME_NOREPLACE)` and the naming of an unnamed file need it.

import type { Call } from '../types.js'
import { fail, isErrno } from './errno.js'
import { Filetypes } from './filestat.js'
import { ask, openHandleAt } from './host.js'
import { intoExpected, needOneDisk, renamePath } from './names.js'
import type { Vfs } from './vfs.js'

/**
 * A rename that replaces nothing: the new name of a file of the site is claimed by creating it exclusively, so that
 * what is made there meanwhile is EEXIST and is not written over. A folder, and a file held in memory, is only looked at.
 */
export async function renameUnlessThere (vfs: Vfs, call: Call, fromBase: string, source: string, toBase: string, target: string): Promise<void> {
  const there = async (base: string, path: string): Promise<boolean> => {
    try {
      await vfs.stat(base, path, false, call, true)
      return true
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return false
      throw error
    }
  }
  // Another disk is said before a name is claimed there.
  needOneDisk(await vfs.resolve(fromBase, source, false, call), await vfs.resolve(toBase, target, false, call))
  const moving = await vfs.stat(fromBase, source, false, call)
  if (await there(toBase, target)) fail('EEXIST')
  const claimed = moving.filetype === Filetypes.DIRECTORY || target.endsWith('/')
    ? undefined
    : await vfs.at(toBase, target, false, async (found) => {
      if (found.place.kind !== 'files' || found.place.key === '.') return undefined
      const { key } = found.place
      await intoExpected(vfs, found.path, async () => { await (await openHandleAt(vfs.fs, key, 'wx')).close() })
      return key
    }, call)
  try {
    await renamePath(vfs, call, fromBase, source, toBase, target)
  } catch (error) {
    // A step after the move may be what failed: what is at the new name is then the file, and no claim.
    if (claimed !== undefined && await there(fromBase, source).catch(() => false)) await ask(async () => { await vfs.fs.rm(claimed) }).catch(() => {})
    throw error
  }
}
