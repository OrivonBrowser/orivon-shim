// The support rows of `parentPort`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A utility process\'s port'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('inert', 'parentPort IpcMainServiceWorker', 'Read `undefined`, as in Electron\'s main. A utility process has `process.parentPort`.', '', { level: 'full' })
]
