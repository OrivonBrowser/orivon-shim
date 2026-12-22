// The site's top folder, which `orivon.fs` will not list: an empty file named after each first-level name the shim has
// made or met is kept in `.orivon-shim-root/`, one file a name, so two realms never lose each other's. Both WASI hosts
// mark and list with these. The shim's own folders are not a program's, whatever case it writes them in (a file system
// may not tell cases apart).

import { type Op, fsCall, handleCall } from './effects.js'
import { Errno, errnoFor } from './errno.js'

export const ROOT_MARKS = '.orivon-shim-root'

/** Whether a path from the site's root is one of the shim's own folders or inside one. */
export function isShimFolder (key: string): boolean {
  return /^\.orivon-shim-/i.test(key)
}

/** `key` when it names something directly in the root that a program may see. */
export function rootName (key: string): string | undefined {
  return key === '.' || key === '' || key.includes('/') || isShimFolder(key) ? undefined : key
}

function * writeMark (name: string): Op<void> {
  const handle = yield * fsCall<unknown>('open', `${ROOT_MARKS}/${name}`, 'w')
  yield * handleCall(handle, 'close')
}

/** A name that could not be marked is only missing from a listing, so no failure is the program's. */
export function * markRoot (name: string): Op<void> {
  try {
    yield * writeMark(name)
  } catch (error) {
    if (errnoFor(error) !== Errno.NOENT) return
    try {
      yield * fsCall('mkdir', ROOT_MARKS, { recursive: true })
      yield * writeMark(name)
    } catch {}
  }
}

export function * unmarkRoot (name: string): Op<void> {
  try {
    yield * fsCall('rm', `${ROOT_MARKS}/${name}`)
  } catch {
    // Never marked.
  }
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
  try {
    return { listed: false, names: yield * fsCall<readonly string[]>('readdir', ROOT_MARKS) }
  } catch (error) {
    if (errnoFor(error) !== Errno.NOENT) throw error
    return { listed: false, names: [] }
  }
}
