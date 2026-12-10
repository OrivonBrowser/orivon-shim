// Starts the Electron runtime of a page that imports `electron`, as this module is evaluated. `index.ts` imports it
// before anything else, so the realm's `electron` module exists by the time `generated/exports.ts` reads its
// members. In a page whose build placed a boot, the runtime the boot started is the realm's, and nothing is started
// here.

import { REAL_FACTORIES, createPageHost } from './factories.js'
import { startPageRuntime } from './runtime.js'

startPageRuntime(REAL_FACTORIES, createPageHost)
