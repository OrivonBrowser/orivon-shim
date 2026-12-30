// The file calls of a database, made again while somebody has the file open (../fs/while-held.ts): a commit that is refused for
// a moment is not a disk that failed.

import { guardedSync } from '../fs/sync-orivon.js'
import { whileHeldSync } from '../fs/while-held.js'
import { pause } from './lock-timing.js'

export { guardedSync }

/** `guardedSync`, with that wait. */
export const triedSync = <T>(run: () => T): T => guardedSync(() => whileHeldSync(run, pause))
