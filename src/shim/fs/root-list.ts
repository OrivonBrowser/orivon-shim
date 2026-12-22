// `readdir` of the site's root, from the index root-index.ts keeps: one `readdir` of the index and one `stat` a name, so a
// name whose file is gone is dropped from both. Names come in the order Node's `scandir` sorts them.

import { getOrivon } from '../orivon-global.js'
import type { FileStat } from '../../contracts/handles.js'
import { createListing, entryStatSync, isVanished, waitedOut } from './entry-kinds.js'
import { guarded } from './paths.js'
import { dropRootName, knownRootNames, rootMarksWritten } from './root-index.js'
import { ROOT_INDEX_DIR, SHIM_FOLDERS } from './shim-folders.js'
import { guardedSync, syncFs } from './sync-orivon.js'

/** The entries of the root and the stat of each, in name order. */
export type RootEntries = ReadonlyMap<string, FileStat>

function namesOf (marked: readonly string[]): string[] {
  return [...new Set([...knownRootNames(), ...marked])].filter((name) => !SHIM_FOLDERS.has(name)).sort()
}

function entriesOf (names: readonly string[], stats: ReadonlyArray<FileStat | undefined>): RootEntries {
  const entries = new Map<string, FileStat>()
  names.forEach((name, index) => {
    const stat = stats[index]
    if (stat === undefined) dropRootName(name)
    else entries.set(name, stat)
  })
  return entries
}

export async function listRoot (syscall: string): Promise<RootEntries> {
  await rootMarksWritten()
  let marked: readonly string[] = []
  try {
    marked = await guarded(async () => await getOrivon().fs.readdir(ROOT_INDEX_DIR), { syscall, path: '.' })
  } catch (error) {
    if (!isVanished(error)) throw error
  }
  const names = namesOf(marked)
  const listing = createListing()
  const stats = await listing.each(names, async (name) => await listing.stat(async () => await getOrivon().fs.stat(name), { syscall: 'lstat', path: name }))
  return entriesOf(names, stats)
}

export function listRootSync (syscall: string, api: string): RootEntries {
  const fs = syncFs(api)
  let marked: readonly string[] = []
  try {
    marked = waitedOut(() => guardedSync(() => fs.readdir(ROOT_INDEX_DIR), { syscall, path: '.' }))
  } catch (error) {
    if (!isVanished(error)) throw error
  }
  const names = namesOf(marked)
  return entriesOf(names, names.map((name) => entryStatSync(() => fs.stat(name), { syscall: 'lstat', path: name })))
}
