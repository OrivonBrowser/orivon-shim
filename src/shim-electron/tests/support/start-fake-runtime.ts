// Starts the runtime of a page with no boot over the fakes: what the module that `index.ts` imports first does with
// the real factories, so that `generated/exports.ts`, evaluated after it, finds the realm's `electron` module.

import { startPageRuntime } from '../../runtime.js'
import { FAKE_FACTORIES, createFakePageHost } from './seam-fakes.js'

startPageRuntime(FAKE_FACTORIES, createFakePageHost)
