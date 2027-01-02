// `chmod +x` for what a test puts among a site's files: the record the store keeps of the mode.

import { randomUUID } from 'node:crypto'
import { closeSync, type Dirent, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, type Stats, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeRecord } from '../../../fs/link-store.js'
import { LINK_DIR, recordNameFor } from '../../../fs/store-keys.js'
import { pastHeldByNode } from './past-held.js'

export function makeExecutable (root: string, key: string): void {
  recordMode(root, key, 0o755, 'w')
}

/** `flag` 'wx' leaves a mode the store already holds, which a program set itself. Nothing is written through a link. */
function recordMode (root: string, key: string, mode: number, flag: 'w' | 'wx'): void {
  const store = join(root, LINK_DIR)
  mkdirSync(store, { recursive: true })
  if (!lstatSync(store).isDirectory()) throw new Error(`${store} is not a folder: the store of modes and links is one`)
  const file = join(store, recordNameFor(key))
  try {
    if (flag === 'wx') pastHeldByNode(() => { writeFileSync(file, encodeRecord(key, { mode }), { flag }) })
    else {
      // Renamed into place: a link left at the name is replaced, not written through. Another run may be doing the same to the same record.
      const writing = `${file}.${randomUUID()}`
      writeFileSync(writing, encodeRecord(key, { mode }), { flag: 'wx' })
      try {
        pastHeldByNode(() => { renameSync(writing, file) })
      } catch (error) {
        try { rmSync(writing) } catch {}
        throw error
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** What the disk refuses to say of one name (gone meanwhile, a link that loops, a file this user may not read or that another program keeps to itself) is left to the program that asks. */
function unreadable (error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'EBUSY', 'ENAMETOOLONG'].includes((error as NodeJS.ErrnoException).code ?? '')
}

function aboutOf (path: string): Stats | undefined {
  try {
    return statSync(path)
  } catch (error) {
    if (unreadable(error)) return undefined
    throw error
  }
}

/** Windows' refusal of a file that is open elsewhere and shared with nobody. */
const KEPT: ReadonlySet<unknown> = new Set(['EBUSY'])

/** The first four bytes, without reading a module of megabytes whole; empty for one that cannot be read. */
function headOf (path: string): string {
  let fd: number
  try {
    // EPERM is most often a file this user may not read, which no wait ends.
    fd = pastHeldByNode(() => openSync(path, 'r'), KEPT)
  } catch (error) {
    if (unreadable(error)) return ''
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
    const file = entry.isSymbolicLink() ? aboutOf(join(root, key))?.isFile() === true : entry.isFile()
    if (!file) continue
    const head = headOf(join(root, key))
    if (head === '\0asm' || head.startsWith('#!')) { makeExecutable(root, key); continue }
    // A file made private by whoever put it there, such as a key, stays private: ssh refuses one that others may read.
    const mode = aboutOf(join(root, key))?.mode
    if (mode !== undefined && (mode & 0o077) === 0) recordMode(root, key, mode & 0o777, 'wx')
  }
}
