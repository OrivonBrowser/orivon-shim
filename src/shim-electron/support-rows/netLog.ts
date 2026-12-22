// The support rows of `netLog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s network log'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('netLog')('different', 'currentlyLogging currentlyLoggingPath', 'Read `false` and `\'\'`: nothing is logged.', 'never logging'),
  ...of('netLog')('rejects', 'startLogging stopLogging', 'Reject with an error that names the function: the network log is the browser\'s.', 'rejects: the log is the browser\'s')
]
