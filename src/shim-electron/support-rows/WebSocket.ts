// The support rows of `WebSocket`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The page\'s own'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'WebSocket', 'The page\'s own `WebSocket`, to the hosts the site may reach. Electron\'s main has a class of its own with ' +
    'more options. A session\'s `webRequest` listener that takes a WebSocket is asked first (the `session.webRequest` rows).', 'the page\'s own WebSocket', { level: 'partial', limit: 'It is the page\'s own WebSocket: custom headers and the other options of Electron\'s main are not there.', fix: 'can' })
]
