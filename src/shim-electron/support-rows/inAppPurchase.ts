// The support rows of `inAppPurchase`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'macOS\'s purchases'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('inAppPurchase')('different', 'on once addListener removeListener off removeAllListeners', 'macOS only: on Linux it has nothing but its listeners, which hear nothing.', 'no event fires', { events: [] })
]
