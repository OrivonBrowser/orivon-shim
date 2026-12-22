// What a local endpoint's path names: a file of the app's (a Unix socket has an entry at its path), a path outside
// the app's files, a Windows pipe name or a Linux abstract name. The last three have no entry. The key is what
// two parts of one app agree on: the absolute path, or the name as written.

import { isAbsolute, resolve } from 'path/posix'
import { confine } from '../../fs/paths.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'

/** Linux's `sun_path` holds 107 bytes and a terminator, as libuv refuses a longer one. */
const LONGEST_PATH = 107

export interface LocalPath {
  /** The registry key: an absolute path, or the pipe or abstract name. */
  readonly key: string
  /** The path relative to the app's files, for a name that has an entry there; `undefined` for any other. */
  readonly inApp: string | undefined
}

/** A Windows pipe name (`\\.\pipe\x`, `\\?\pipe\x`) or a Linux abstract name (a leading NUL): no file of any kind. */
function isName (path: string): boolean {
  return /^\\\\[.?]\\pipe\\/i.test(path) || path.startsWith('\0')
}

export function tooLong (path: string): boolean {
  return !isName(path) && new TextEncoder().encode(path).length > LONGEST_PATH
}

export function localPath (path: string): LocalPath {
  if (isName(path)) return { key: path, inApp: undefined }
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? VIRTUAL_ROOT
  const absolute = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
  const inApp = absolute === VIRTUAL_ROOT ? '.' : absolute.startsWith(`${VIRTUAL_ROOT}/`) ? absolute.slice(VIRTUAL_ROOT.length + 1) : undefined
  return { key: absolute, inApp }
}

/**
 * The same path with the app's own links followed, so a server and a client that name one folder by two paths meet.
 * `followLast` is false for a listen, which makes the last name. A path the files cannot follow stays as written.
 */
export async function followLinks (where: LocalPath, followLast: boolean): Promise<LocalPath> {
  if (where.inApp === undefined) return where
  try {
    const inApp = await confine(where.key, 'lstat', followLast)
    return inApp === where.inApp ? where : { key: resolve(VIRTUAL_ROOT, inApp), inApp }
  } catch {
    return where
  }
}
