// The support rows of `inAppPurchase`.

import { ELSEWHERE, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'macOS\'s purchases'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('inAppPurchase')('different', 'on once addListener removeListener off removeAllListeners', 'macOS only: on Linux it has nothing but its listeners, which hear nothing.', 'no event fires', { events: [], ...ELSEWHERE }),
  ...of('inAppPurchase')('works', 'canMakePayments getReceiptURL', 'Answer `false` and `\'\'`, as Electron on Linux does.', ''),
  ...of('inAppPurchase')('works', 'purchaseProduct', 'Rejects, as Electron on Linux does: the store is macOS\'s.', ''),
  ...of('inAppPurchase')('inert', 'finishAllTransactions finishTransactionByDate getProducts restoreCompletedTransactions', 'Read `undefined`, as on Linux.', 'undefined: Windows or macOS only', { ...ELSEWHERE })
]
