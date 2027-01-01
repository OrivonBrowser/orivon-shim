// The support rows of `BrowserView`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A page inside a window, the older way'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'BrowserView', 'A view over `WebContentsView`, with what that one is here: its page is drawn over the tab\'s own in the ' +
    'first window and runs unseen anywhere else.', 'as a WebContentsView', { level: 'partial', limit: 'The view shows only over a window\'s page in the tab, and its page has the limits of a `WebContentsView`.', fix: 'browser' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('BrowserView')('works', 'setBounds getBounds setBackgroundColor webContents ownerWindow webContentsView', '', ''),
  ...each('BrowserView')('works', 'setAutoResize', 'Follows the tab as its window is resized, as Electron\'s view follows its window.', '')
]
