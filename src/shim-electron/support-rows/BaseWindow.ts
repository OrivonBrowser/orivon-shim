// The support rows of `BaseWindow`.

import { of, type SupportRow } from '../support-row.ts'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('throws', 'BaseWindow', 'Throws an error that names it: the first window is the tab, a `BrowserWindow` whose page is the tab\'s, and a ' +
    'window with no page of its own has nothing to show. A `BrowserWindow`\'s `contentView` holds views.',
    'throws: the first window is a BrowserWindow, the tab')
]
