// The support rows of `netLog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s network log'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('netLog')('partial', 'startLogging',
    'Write a NetLog file (`constants`, `events`) of the app\'s own requests: the shim\'s `http`, `https`, `net` and `tls` (and so `net.request` ' +
    'and `net.fetch`), its pages\' `fetch`, `XMLHttpRequest` and `WebSocket`, and their other loads from resource timing. `Cookie`, `Set-Cookie` and ' +
    '`Authorization` are stripped unless `captureMode` asks for them. Fewer kinds of event than Chromium\'s, written whole when logging stops, and a ' +
    'request is not told apart by its session.',
    'logs the requests the app makes'),
  ...of('netLog')('works', 'currentlyLogging currentlyLoggingPath', '', ''),
  ...of('netLog')('different', 'stopLogging', 'Writes the file `startLogging` named, whole, and resolves once it is written; with no log running it rejects ' +
    'as Electron does. What the file holds is `startLogging`\'s row.', 'the file is written at the stop')
]
