// What the plugin puts where a bundle names `Atomics.wait` (bundler/esbuild-plugin.ts, `inject`): in a realm that may
// block it is the platform's own, and on a page's main thread it spins (../worker/page-wait.ts). The export's name is
// the expression it replaces, so a name the program shadows is left alone.

import { noteWaits, waitOnPage } from '../worker/page-wait.js'

noteWaits()

export { waitOnPage as 'Atomics.wait' }
