// The support rows of `ShareMenu`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The share sheet of macOS'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('works', 'ShareMenu', 'Constructs and shows nothing, as on Linux.', '')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('ShareMenu')('works', 'popup closePopup', 'Show nothing, as on Linux.', ''),
  ...each('ShareMenu')('works', 'popup closePopup', 'Show nothing, as on Linux.', ''),
  ...each('ShareMenu')('works', 'popup closePopup', 'Show nothing, as on Linux.', '')
]
