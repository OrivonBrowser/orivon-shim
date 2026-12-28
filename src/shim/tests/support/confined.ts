// Where a path of a program's folder leads on this computer, links followed, so that one already in the folder cannot
// lead out of it.

import { lstatSync, readlinkSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

/** Linux's own limit on the links one path may pass through. */
const MOST_LINKS = 40

/** `path` with every link in it followed, one whose target does not exist yet too; a part that is not there stays as written. */
function followed (path: string, hops = 0): string {
  const parent = dirname(path)
  if (parent === path) return path
  const at = join(followed(parent, hops), basename(path))
  let target: string
  try {
    if (!lstatSync(at).isSymbolicLink()) return at
    target = readlinkSync(at)
  } catch {
    return at // Not there, or not to be looked at: the call made on it says so.
  }
  if (hops >= MOST_LINKS) throw Object.assign(new Error(`ELOOP: too many symbolic links, '${path}'`), { code: 'ELOOP' })
  return followed(resolve(dirname(at), target), hops + 1)
}

/**
 * The path to hand to the system for `path`, refused (`EACCES`) where it leads outside `root`. With `followLast` false
 * the last name is taken as it is, as removing or renaming a link takes the link. A trailing slash is dropped, as the broker
 * drops it (`confinePath` answers a resolved path).
 */
export function confined (root: string, path: string, followLast = true): string {
  const top = followed(resolve(root))
  const full = resolve(path)
  const at = followLast || full === resolve(root) ? followed(full) : join(followed(dirname(full)), basename(full))
  if (at !== top && !at.startsWith(top.endsWith(sep) ? top : top + sep)) {
    throw Object.assign(new Error(`EACCES: '${path}' leads outside the folder`), { code: 'EACCES' })
  }
  return at
}
