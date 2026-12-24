// The file at a Unix socket's path. The site's files hold only files and folders, so a socket's is a file with a mark in it,
// the one `net` leaves for its own servers (fs/socket-entries.ts): the app's Node code, its other programs and its next run
// see a socket there, whichever part of the app bound it.

import type { FileStat } from '../../../../contracts/handles.js'
import { isMark, mayBeSocket, SOCKET_MARK } from '../../../fs/socket-entries.js'
import type { WasiFs } from '../../../wasi/context.js'
import { ask } from './host.js'

export { mayBeSocket, SOCKET_MARK }

/** Whether the file at `key`, with this `stat`, is a socket's. Only a file of exactly the mark's size is read for it. */
export async function isSocketFile (fs: WasiFs, key: string, stat: FileStat): Promise<boolean> {
  if (!mayBeSocket(stat)) return false
  try {
    return await ask(async () => {
      const handle = await fs.open(key, 'r')
      try {
        return isMark(await handle.read({ position: 0, length: SOCKET_MARK.length }))
      } finally {
        await handle.close()
      }
    })
  } catch {
    return false
  }
}
