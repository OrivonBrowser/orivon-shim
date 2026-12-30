// Node's `rmSync` as the stand-in disks need it. On Windows that of Node 24.11.1 removes nothing whose path has a letter
// past ASCII, and says nothing of it: the browser's own answer is a file that is gone.

import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export function removeSync (path: string, recursive = false): void {
  if (!lstatSync(path).isDirectory()) { unlinkSync(path); return }
  if (!recursive) throw Object.assign(new Error(`Path is a directory: rm returned EISDIR (is a directory) ${path}`), { code: 'ERR_FS_EISDIR' })
  for (const name of readdirSync(path)) removeSync(join(path, name), true)
  rmdirSync(path)
}
