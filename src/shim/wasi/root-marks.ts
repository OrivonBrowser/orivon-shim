// The site's top folder as a WASI or WASIX program sees it. `orivon.fs` will not list it, so its names are the ones the
// shim keeps marks of (../fs/root-index.ts), which every realm of the site adds to and reads. The shim's own folders are
// not a program's, whatever case it writes them in.

import { announce } from '../fs/notices.js'
import { markRoot, rootMarksWritten } from '../fs/root-index.js'
import { rootNames, rootNamesSync } from '../fs/root-list.js'
import { isShimFolder } from '../fs/shim-folders.js'
import { hasStore } from '../fs/link-store.js'
import { type Op, fsCall, shimCall } from './effects.js'
import { Errno, errnoFor } from './errno.js'

export { isShimFolder }

/** `key` when it names something directly in the root that a program may see. */
export function rootName (key: string): string | undefined {
  return key === '.' || key === '' || key.includes('/') || isShimFolder(key) ? undefined : key
}

/** `key` was seen to be there, whoever made it: a listing of the root has its first name. */
export function met (key: string): void {
  if (hasStore()) markRoot(key)
}

/**
 * What a program made at `key`, or with `gone` took away, is told to the site's watchers and marked. A mark is on the disk
 * before the program goes on: one that ends at once would take it along.
 */
export function * changed (key: string, gone = false): Op<void> {
  if (!hasStore()) return
  announce(key, 'rename', gone)
  if (rootName(key) !== undefined) yield * shimCall(rootMarksWritten, () => {})
}

/** The names in the root: the broker's own list where it gives one (`listed`), else the marked ones, some perhaps gone. */
export function * rootListing (listable: boolean): Op<{ readonly listed: boolean, readonly names: readonly string[] }> {
  if (listable) {
    try {
      const names = yield * fsCall<readonly string[]>('readdir', '.')
      return { listed: true, names: names.filter((name) => !isShimFolder(name)) }
    } catch (error) {
      if (errnoFor(error) !== Errno.ACCES) throw error
    }
  }
  if (!hasStore()) return { listed: false, names: [] }
  return { listed: false, names: yield * shimCall(async () => await rootNames('scandir'), () => rootNamesSync('scandir', 'wasi fd_readdir')) }
}
