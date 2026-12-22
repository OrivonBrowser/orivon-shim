// What the plugin puts before an entry that waits on threads (bundler/sync-agent.ts): the spare thread is started as
// the bundle loads, and the program is held (fs/sync-hold.ts) until it can run, so a wait at the program's first lines
// is answered as a later one is.

import { noteWaits, spareSettled } from './page-wait.js'
import { startSpares } from './spares.js'

startSpares()
noteWaits()
;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.spare-ready')] = spareSettled
