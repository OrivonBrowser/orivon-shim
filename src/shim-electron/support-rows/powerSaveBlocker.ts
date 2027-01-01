// The support rows of `powerSaveBlocker`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Keeping the screen on'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('powerSaveBlocker')('partial', 'start stop isStarted', 'Keeps the screen on while the page is visible. `prevent-app-suspension` does the same, so the screen stays on where Electron would let it turn off.', 'keeps the screen on while the page is visible', { limit: 'It holds only while the page is visible, and `prevent-app-suspension` keeps the screen on instead of the app running.', fix: 'browser' })
]
