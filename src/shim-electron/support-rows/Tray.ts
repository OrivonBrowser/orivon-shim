// The support rows of `Tray`.

import { ELSEWHERE, LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A tab has no tray icon'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'Tray', 'Constructing one does nothing: a tab has no tray icon, so none is shown.', 'does nothing: a tab has no tray icon', { level: 'partial', limit: 'There is no tray icon: nothing is shown.', fix: 'core' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('Tray')('different', LISTEN, 'A listener is kept and never called, as on a Linux desktop with no tray: there is no icon to click.', 'kept and never called', { events: [], level: 'partial', limit: 'No tray event ever fires: there is no icon to click.', fix: 'core' }),
  ...each('Tray')('inert', 'setImage setToolTip setContextMenu destroy', 'Do nothing: a tab has no tray icon.', 'does nothing: a tab has no tray icon', { limit: 'There is no tray icon: nothing is shown.', fix: 'core' }),
  ...each('Tray')('inert', 'setPressedImage setTitle popUpContextMenu closeContextMenu displayBalloon removeBalloon focus setIgnoreDoubleClickEvents', 'Do nothing: a tab has no tray icon.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing: a tab has no tray icon', { ...ELSEWHERE }),
  ...each('Tray')('inert', 'isDestroyed', 'Answer `false`.', 'always false', { returns: false, limit: 'Answers `false` even after `destroy`.', fix: 'can' }),
  ...each('Tray')('inert', 'getIgnoreDoubleClickEvents', 'Answer `false`.' + ' Electron does no more on Linux, the platform reported here.', 'always false', { returns: false, ...ELSEWHERE }),
  ...each('Tray')('inert', 'getTitle', 'Answers `\'\'`.' + ' Electron does no more on Linux, the platform reported here.', 'always empty', { returns: '', ...ELSEWHERE }),
  ...each('Tray')('inert', 'getGUID', 'Answers `null`.' + ' Electron does no more on Linux, the platform reported here.', 'always null', { returns: null, ...ELSEWHERE }),
  ...each('Tray')('inert', 'getBounds', 'Answers an empty rectangle.' + ' Electron does no more on Linux, the platform reported here.', 'always an empty rectangle', { returns: { x: 0, y: 0, width: 0, height: 0 }, ...ELSEWHERE })
]
