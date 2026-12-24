// The entry a local server leaves at its path (`net/local/`), as Node's Unix socket file: `stat` and `lstat` answer a
// socket for it, a listing gives it the socket type, `unlink` and `rename` work on it, and it stays, as a stale socket,
// when the realm that listened ends without closing. orivon.fs holds only files and folders, so the entry is a file
// that holds `SOCKET_MARK` and nothing else; the mark is what `fs` reads to know it, and what makes `readFile` of it
// fail `ENXIO`, as Node's does.

import type { FileStat } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { flushRecords, recordOf, setRecord } from './records.js'
import { keyOf } from './store-keys.js'

export const SOCKET_MARK = new TextEncoder().encode('\0orivon-local-socket\0')

const asked = async <T>(run: () => Promise<T>): Promise<T> => await fsQueue(async () => await retryLimited(run))

/** Whether a file of this `stat` can be a socket entry: it has exactly the mark's size. */
export function mayBeSocket (stat: FileStat): boolean {
  return stat.isFile && stat.size === SOCKET_MARK.length
}

export function isMark (bytes: Uint8Array): boolean {
  return bytes.length === SOCKET_MARK.length && bytes.every((byte, index) => byte === SOCKET_MARK[index])
}

/** Whether the file at `confined`, with this `stat`, is a socket entry. A file that cannot be read is none. */
export async function isSocketEntry (confined: string, stat: FileStat): Promise<boolean> {
  if (!mayBeSocket(stat)) return false
  try {
    return isMark(await asked(async () => await getOrivon().fs.readFile(confined)))
  } catch {
    return false
  }
}

export function isSocketEntrySync (confined: string, stat: FileStat): boolean {
  if (!mayBeSocket(stat)) return false
  try {
    return isMark(getOrivon().fs.readFileSync(confined))
  } catch {
    return false
  }
}

/** Makes the entry, exclusively: rejects with the browser's own error when the path is taken or its folder is missing. */
export async function createSocketEntry (confined: string): Promise<void> {
  const handle = await asked(async () => await getOrivon().fs.open(confined, 'wx'))
  await handle.close()
  await asked(async () => { await getOrivon().fs.writeFile(confined, SOCKET_MARK) })
  // A listing that says kinds says no size: this is how it knows which file to look at.
  setRecord(keyOf(confined), { ...recordOf(keyOf(confined)), socket: true })
  await flushRecords()
}

/** Removes the entry, unless the app has put something else at the path meanwhile. */
export async function removeSocketEntry (confined: string): Promise<void> {
  const stat = await asked(async () => await getOrivon().fs.stat(confined))
  if (await isSocketEntry(confined, stat)) await asked(async () => { await getOrivon().fs.rm(confined) })
}
