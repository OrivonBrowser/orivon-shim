// `chmod +x` for what a test puts among a site's files: the record the store keeps of the mode.

import { closeSync, type Dirent, mkdirSync, openSync, readdirSync, readSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeRecord } from '../../../fs/link-store.js'
import { LINK_DIR, recordNameFor } from '../../../fs/store-keys.js'

export function makeExecutable (root: string, key: string): void {
  recordMode(root, key, 0o755, 'w')
}

/** `flag` 'wx' leaves a mode the store already holds, which a program set itself. */
function recordMode (root: string, key: string, mode: number, flag: 'w' | 'wx'): void {
  mkdirSync(join(root, LINK_DIR), { recursive: true })
  try {
    writeFileSync(join(root, LINK_DIR, recordNameFor(key)), encodeRecord(key, { mode }), { flag })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** The first four bytes, without reading a module of megabytes whole; empty for a file that went meanwhile. */
function headOf (path: string): string {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
  try {
    const head = Buffer.alloc(4)
    return head.toString('latin1', 0, readSync(fd, head, 0, 4, 0))
  } finally {
    closeSync(fd)
  }
}

/** A folder's entries: none for one that went meanwhile (another program may be working in the same folder), and none for one
 *  this user may not list, such as one a test took every permission from. */
function entriesOf (path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true })
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
    throw error
  }
}

/** Every module and script under `root`, as whoever put them there to be run would have left them. */
export function markPrograms (root: string, folder = ''): void {
  for (const entry of entriesOf(join(root, folder))) {
    const key = folder === '' ? entry.name : `${folder}/${entry.name}`
    if (entry.isDirectory() && entry.name !== LINK_DIR) markPrograms(root, key)
    // A link to a file reads as that file, so it runs where the file would.
    const file = entry.isSymbolicLink() ? statSync(join(root, key), { throwIfNoEntry: false })?.isFile() === true : entry.isFile()
    if (!file) continue
    const head = headOf(join(root, key))
    if (head === '\0asm' || head.startsWith('#!')) { makeExecutable(root, key); continue }
    // A file made private by whoever put it there, such as a key, stays private: ssh refuses one that others may read.
    const mode = statSync(join(root, key), { throwIfNoEntry: false })?.mode
    if (mode !== undefined && (mode & 0o077) === 0) recordMode(root, key, mode & 0o777, 'wx')
  }
}
