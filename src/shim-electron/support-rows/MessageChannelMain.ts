// The support rows of `MessageChannelMain`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A pair of ports'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('works', 'MessageChannelMain', '', '')
]
