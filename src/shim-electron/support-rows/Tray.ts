// The support rows of `Tray`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A tab has no tray icon'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'Tray', 'Constructing one does nothing: a tab has no tray icon, so none is shown.', 'does nothing: a tab has no tray icon')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('Tray')('different', LISTEN, 'A listener is kept and never called, as on a Linux desktop with no tray: there is no icon to click.', 'kept and never called', { events: [] }),
  ...each('Tray')('inert', 'setImage setPressedImage setToolTip setTitle setContextMenu popUpContextMenu closeContextMenu displayBalloon ' +
    'removeBalloon focus destroy setIgnoreDoubleClickEvents',
    'Do nothing: a tab has no tray icon.', 'does nothing: a tab has no tray icon'),
  ...each('Tray')('inert', 'isDestroyed getIgnoreDoubleClickEvents', 'Answer `false`.', 'always false', { returns: false }),
  ...each('Tray')('inert', 'getTitle', 'Answers `\'\'`.', 'always empty', { returns: '' }),
  ...each('Tray')('inert', 'getGUID', 'Answers `null`.', 'always null', { returns: null }),
  ...each('Tray')('inert', 'getBounds', 'Answers an empty rectangle.', 'always an empty rectangle', { returns: { x: 0, y: 0, width: 0, height: 0 } })
]
