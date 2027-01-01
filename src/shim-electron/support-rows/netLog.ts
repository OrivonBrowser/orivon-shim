// The support rows of `netLog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s network log'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('netLog')('different', 'startLogging', 'Writes a NetLog file (`constants`, `events`) of the app\'s own requests: the shim\'s `http`, `https`, `net` and `tls` (and so `net.request` ' +
    'and `net.fetch`), its pages\' `fetch`, `XMLHttpRequest` and `WebSocket`, and their other loads from resource timing. `Cookie`, `Set-Cookie` and ' +
    '`Authorization` are stripped unless `captureMode` asks for them. It holds none of Chromium\'s DNS, socket, cache and TLS events, each hop of ' +
    'a redirect is a request of its own, a request is not told apart by its session, and the file is written whole when logging stops.', 'logs the requests the app makes', { level: 'partial', limit: 'The log holds the app\'s own requests only, without DNS, socket, cache or TLS events, which could show other sites.', fix: 'rule' }),
  ...of('netLog')('works', 'currentlyLogging', '', ''),
  ...of('netLog')('different', 'stopLogging', 'Writes the file `startLogging` named, whole, and resolves once it is written; with no log running it rejects ' +
    'as Electron does. What the file holds is `startLogging`\'s row.', 'the file is written at the stop')
]
