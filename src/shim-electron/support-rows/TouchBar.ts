// The support rows of `TouchBar`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The Touch Bar of a Mac'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('works', 'TouchBar', 'Constructs, with its item classes, and shows nothing, as on Linux.', '')
]
