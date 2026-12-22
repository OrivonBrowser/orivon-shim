// What an open file knows of its name. A descriptor stays with its file through a rename, and a file that was unlinked or
// replaced is no longer any path's: what `fchmod` and `futimes` keep for it stays with the descriptor, so a file made later
// at the old name does not read it. Only calls made by path in this realm are followed.

import { openFiles, type OpenFile } from './open-files.js'
import { recordOf, setRecord } from './records.js'
import { keyOf, under } from './store-keys.js'

/** The store's key for a file with no name: it starts with `/`, so it is kept in this realm and written nowhere (records.ts). */
const detachedKey = (file: OpenFile): string => `/detached/${String(file.fd)}`

/** What the times and modes of an open file are kept under. */
export const identityOf = (file: OpenFile): string => file.detached === true ? detachedKey(file) : file.identity ?? file.path

function named (file: OpenFile): boolean { return file.detached !== true && !file.device && file.path !== '' }

function detach (file: OpenFile): void {
  const record = recordOf(keyOf(file.path))
  file.detached = true
  if (record !== undefined) setRecord(detachedKey(file), record)
}

/** `path` and what is inside it were removed. Call it before the records kept there are dropped. */
export function followRemoval (path: string): void {
  const removed = keyOf(path)
  for (const file of openFiles.values()) {
    // A file with other names keeps its bytes, and so what is kept for them (links.ts).
    if (file.identity === undefined && named(file) && under(keyOf(file.path), removed)) detach(file)
  }
}

/** `from` became `to`, replacing what was there. Call it before the records are moved. */
export function followRename (from: string, to: string): void {
  const [source, target] = [keyOf(from), keyOf(to)]
  for (const file of openFiles.values()) {
    if (!named(file)) continue
    const key = keyOf(file.path)
    if (under(key, source)) file.path = `${target}${key.slice(source.length)}`
    else if (under(key, target)) detach(file)
  }
}
