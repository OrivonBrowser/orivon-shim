// A site with no files permission has a folder that reads as empty (../../../worker/ungranted-fs.ts). A call that looks a name up
// before it changes it finds none there: what it answers then is that nothing may be changed, not that the name is missing.

import { isPickedPath } from '../picked/place.js'
import { fail, isErrno } from './errno.js'
import type { Vfs } from './vfs.js'

/** Whether nothing may be made, renamed or removed among the site's files. The root says so, and is asked afresh. */
export async function barred (vfs: Vfs): Promise<boolean> {
  vfs.forget('.')
  return await vfs.fs.stat('.').then((root) => (root as { barred?: boolean }).barred === true, () => false)
}

/** `run`, whose `ENOENT` is `EACCES` where the site may change nothing. */
export async function unlessBarred<T> (vfs: Vfs, paths: readonly string[], run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (isErrno(error, 'ENOENT') && !paths.some(isPickedPath) && await barred(vfs)) fail('EACCES')
    throw error
  }
}
