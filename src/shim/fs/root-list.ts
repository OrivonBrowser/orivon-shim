// `readdir` of the site's root, from the index root-index.ts keeps: one `readdir` of the index and one `stat` a name, so a
// name whose file is gone is dropped from both. Names come in the order Node's `scandir` sorts them.

import type { FileStat } from '../../contracts/handles.js'
import { listRootKinds, listRootKindsSync, type Listed } from './disk-entries.js'
import { createListing, entryStatSync, isVanished } from './entry-kinds.js'
import { storeFs } from './link-store.js'
import { guarded } from './paths.js'
import { dropRootName, knownRootNames, rootMarksWritten } from './root-index.js'
import { isShimFolder, isUnnamed, ROOT_INDEX_DIR } from './shim-folders.js'
import { guardedSync, syncFs } from './sync-orivon.js'

/** The entries of the root and the stat of each, in name order. */
export type RootEntries = ReadonlyMap<string, FileStat>

function namesOf (marked: readonly string[]): string[] {
  return [...new Set([...knownRootNames(), ...marked])].filter((name) => !isShimFolder(name)).sort()
}

function entriesOf (names: readonly string[], stats: ReadonlyArray<FileStat | undefined>): RootEntries {
  const entries = new Map<string, FileStat>()
  names.forEach((name, index) => {
    const stat = stats[index]
    if (stat === undefined) dropRootName(name)
    else if (!isUnnamed(name)) entries.set(name, stat)
  })
  return entries
}

/** The names the root is known to hold, some of which may be gone: who lists them looks at each. */
export async function rootNames (syscall: string): Promise<readonly string[]> {
  await rootMarksWritten()
  let marked: readonly string[] = []
  try {
    marked = await guarded(async () => await storeFs().readdir(ROOT_INDEX_DIR), { syscall, path: '.' })
  } catch (error) {
    if (!isVanished(error)) throw error
  }
  return namesOf(marked)
}

export function rootNamesSync (syscall: string, api: string): readonly string[] {
  const fs = syncFs(api)
  let marked: readonly string[] = []
  try {
    marked = guardedSync(() => fs.readdir(ROOT_INDEX_DIR), { syscall, path: '.' })
  } catch (error) {
    if (!isVanished(error)) throw error
  }
  return namesOf(marked)
}

/** The listing without the shim's own folders, in name order. */
function ofTheApp (listed: Listed | undefined): Listed | undefined {
  return listed === undefined ? undefined : { kinds: listed.kinds, names: listed.names.filter((name) => !isShimFolder(name) && !isUnnamed(name)).sort() }
}

/** The root as the disk has it where the browser lists it, else `undefined`: the index is read instead. */
export async function listRootDisk (syscall: string): Promise<Listed | undefined> {
  return ofTheApp(await listRootKinds({ syscall, path: '.' }))
}

export function listRootDiskSync (syscall: string, api: string): Listed | undefined {
  return ofTheApp(listRootKindsSync({ syscall, path: '.' }, api))
}

export async function listRoot (syscall: string): Promise<RootEntries> {
  const names = await rootNames(syscall)
  const listing = createListing()
  const stats = await listing.each(names, async (name) => await listing.stat(async () => await storeFs().stat(name), { syscall: 'lstat', path: name }))
  return entriesOf(names, stats)
}

export function listRootSync (syscall: string, api: string): RootEntries {
  const fs = syncFs(api)
  const names = rootNamesSync(syscall, api)
  return entriesOf(names, names.map((name) => entryStatSync(() => fs.stat(name), { syscall: 'lstat', path: name })))
}
