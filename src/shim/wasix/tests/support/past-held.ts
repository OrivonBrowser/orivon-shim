// Calls of Node's own `fs` on the files a run keeps for itself. Windows refuses for a moment to open, move or remove a file that another
// process has open, or is putting another in the place of, and Node passes the refusal on at once. What a program asks for goes another way
// (../../../fs/while-held.ts).

import { waitAfter } from '../../../fs/while-held.js'

/** Somebody has the file open (EBUSY), or it is being removed or replaced (EPERM); EACCES is the same of a folder, and a folder is
 *  not empty (ENOTEMPTY) until the last who had a removed file of it open lets go. */
const REFUSED: ReadonlySet<unknown> = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'])

/** `run`, which blocks, made again on Windows for a second at most while it is refused for a held file. Its last refusal is thrown as it came. */
export function pastHeldByNode<T> (run: () => T, refused = REFUSED): T {
  for (let tried = 0; ; tried++) {
    try {
      return run()
    } catch (error) {
      const wait = waitAfter(tried)
      if (process.platform !== 'win32' || !refused.has((error as NodeJS.ErrnoException).code) || wait === undefined) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
    }
  }
}
