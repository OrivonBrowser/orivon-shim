// The support rows of `autoUpdater`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
const NO_UPDATER = 'An app does not update itself: a new version arrives when its address leads to one, so that what runs is what was published there.'

export const ABOUT = 'The app does not update itself'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('autoUpdater')('different', LISTEN, 'A listener is kept and never called: Electron on Linux, the platform reported here, has no updater and fires no event.', 'kept and never called', { events: [], level: 'partial', limit: NO_UPDATER, fix: 'rule' }),
  ...of('autoUpdater')('inert', 'setFeedURL checkForUpdates quitAndInstall', 'Do nothing: the app does not update itself here, and no update event ' +
    'fires.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing: the app does not update itself', { level: 'partial', limit: NO_UPDATER, fix: 'rule' }),
  ...of('autoUpdater')('inert', 'getFeedURL', 'Answers `\'\'`.' + ' Electron does no more on Linux, the platform reported here.', 'always empty', { returns: '', level: 'partial', limit: NO_UPDATER, fix: 'rule' })
]
