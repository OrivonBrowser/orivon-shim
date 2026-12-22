// The support rows of `MessageChannelMain`.

import { of, type SupportRow } from '../support-row.ts'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('works', 'MessageChannelMain', '', '')
]
