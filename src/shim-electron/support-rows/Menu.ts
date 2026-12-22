// The support rows of `Menu`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A tab has no menu bar'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'Menu', 'A menu is built and keeps its structure, and is never shown: a tab has no menu bar and no menu of the app\'s.',
    'built and never shown')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('Menu')('different', 'buildFromTemplate setApplicationMenu getApplicationMenu',
    'A menu is built and never shown. It keeps its structure, so an app reads `items` and their submenus back and sets `enabled` and `checked` on ' +
    'them. `getApplicationMenu` answers the menu that was set, and `null` before.',
    'built and never shown'),
  ...of('Menu')('inert', 'sendActionToFirstResponder', 'Does nothing.', 'does nothing'),
  ...each('Menu')('works', 'items append insert getMenuItemById', '', ''),
  ...each('Menu')('inert', 'popup closePopup', 'Do nothing: no menu is shown.', 'does nothing: no menu is shown'),
  ...each('Menu')('partial', LISTEN, 'A listener is kept and never called: `menu-will-show` and `menu-will-close` never fire.',
    'kept and never called', { events: [] })
]
