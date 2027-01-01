// The support rows of `crashReporter`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'There is no crash reporter'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('crashReporter', 'both')('inert', 'start addExtraParameter removeExtraParameter setUploadToServer', 'Do nothing: a tab has no crash reporter, ' +
    'and nothing is uploaded.', 'does nothing: there is no crash reporter', { limit: 'No crash is recorded or uploaded, and the answers are empty.', fix: 'browser' }),
  ...of('crashReporter', 'both')('inert', 'getUploadToServer', 'Answers `false`.', 'always false', { returns: false, limit: 'No crash is recorded or uploaded, and the answers are empty.', fix: 'browser' }),
  ...of('crashReporter', 'both')('inert', 'getLastCrashReport', 'Answers `null`.', 'always null', { returns: null, limit: 'No crash is recorded or uploaded, and the answers are empty.', fix: 'browser' }),
  ...of('crashReporter', 'both')('inert', 'getUploadedReports', 'Answers an empty list.', 'always empty', { returns: [], limit: 'No crash is recorded or uploaded, and the answers are empty.', fix: 'browser' }),
  ...of('crashReporter', 'both')('inert', 'getParameters', 'Answers an empty object.', 'always empty', { returns: {}, limit: 'No crash is recorded or uploaded, and the answers are empty.', fix: 'browser' })
]
