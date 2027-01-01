// The support rows of `pushNotifications`.

import { ELSEWHERE, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Push messages of macOS'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('pushNotifications')('different', 'on once addListener removeListener off removeAllListeners', 'macOS only: on Linux it has nothing but its listeners, which hear nothing.', 'no event fires', { events: [], ...ELSEWHERE }),
  ...of('pushNotifications')('inert', 'registerForAPNSNotifications unregisterForAPNSNotifications', 'Read `undefined`, as on Linux: macOS has them.', 'undefined: Windows or macOS only', { ...ELSEWHERE })
]
