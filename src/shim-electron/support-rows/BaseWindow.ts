// The support rows of `BaseWindow`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A window with no page'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'BaseWindow', 'A window with no page of its own, which draws its `contentView`. The first window of an app is the tab, ' +
    'whose views are drawn over it; a later one is painted inside the tab, with the members of `BrowserWindow` that need no page, those of ' +
    'the menu bar among them. ' +
    '`getAllWindows` answers every window, `BrowserWindow`s among them.', 'a painted window with no page')
]
