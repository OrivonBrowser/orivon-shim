// The support rows of `utilityProcess`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A process of the app, run in a Worker of the page'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('utilityProcess')('different', 'fork', 'Runs the file in a Worker of the page, with Node\'s modules and `process.parentPort`; messages and ports pass both ways. ' +
    'Its synchronous `fs` calls work where the manifest declares `crossOriginIsolated`, as a forked child\'s do; its asynchronous ones work without it. ' +
    'The file is one listed under `electron.processes` in `orivon.json`: another path throws an error that says so.', 'runs a listed file in a Worker of the page', { level: 'partial', limit: 'The file must be listed in `orivon.json`, it runs in a Worker of the page, and synchronous `fs` needs `crossOriginIsolated`.', fix: 'browser' })
]
