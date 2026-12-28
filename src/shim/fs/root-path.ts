// Whether a relative path names the app's files root itself (root.ts). A module of its own, with no import of the
// shim's, so that the page's synchronous files can ask without loading what root.ts stands on.

import { normalize } from 'path/posix'

/** `.`, `./`, `a/..`, `./a/..`, ... -- any relative path whose POSIX-normalised form names the current directory itself. Never true for an absolute path or a real traversal outside it (`../x` normalises to `../x`, not `.`). */
export function isRootPath (path: string): boolean {
  const normalized = normalize(path)
  return normalized === '.' || normalized === './'
}
