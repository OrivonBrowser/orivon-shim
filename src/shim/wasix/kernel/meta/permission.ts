// The refusals a mode makes on the way to a file: search permission on each folder of a path, and write permission on the
// folder a name is made in or removed from. Only a mode a program set can refuse, so where none is kept nothing is read.

import { E } from '../errno.js'
import { PathError } from '../../../wasi/fds.js'
import type { Place } from '../vfs/places.js'
import { placeOf } from '../vfs/places.js'
import type { MemoryFs } from '../vfs/memory.js'
import { recordFor } from './record.js'

export type MemoryOf = (place: { readonly mount: string }) => MemoryFs

const S_IWUSR = 0o200
const S_IXUSR = 0o100

async function setModeAt (memory: MemoryOf, place: Place): Promise<number | undefined> {
  if (place.kind === 'memory') return place.key === '' ? undefined : memory(place).find(place.key)?.mode
  if (place.kind !== 'files' || place.key === '.') return undefined
  return (await recordFor(place.key))?.mode
}

/**
 * EACCES where a folder above `path` may not be searched; a file on the way is left to be told as ENOTDIR. A relative path
 * starts inside `from`, above which nothing is looked at.
 */
export async function needSearch (memory: MemoryOf, path: string, from: string, isFolder: (place: Place) => Promise<boolean>): Promise<void> {
  const start = Math.max(1, from.length)
  for (let end = path.indexOf('/', start); end !== -1; end = path.indexOf('/', end + 1)) {
    const place = placeOf(path.slice(0, end))
    const mode = await setModeAt(memory, place)
    if (mode !== undefined && (mode & S_IXUSR) === 0 && await isFolder(place)) throw new PathError(E.ACCES)
  }
}

/** EACCES where the folder that holds `path` may not be written. */
export async function needWrite (memory: MemoryOf, path: string): Promise<void> {
  const mode = await setModeAt(memory, placeOf(path.slice(0, path.lastIndexOf('/')) || '/'))
  if (mode !== undefined && (mode & S_IWUSR) === 0) throw new PathError(E.ACCES)
}
