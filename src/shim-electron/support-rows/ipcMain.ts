// The support rows of `ipcMain`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'
import { EMITTER, ONE_REALM } from './shared.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Shares the page with ipcRenderer'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('ipcMain')('works', `handle handleOnce removeHandler ${LISTEN}`,
    `${ONE_REALM} Arguments and answers are copied all the same, as Electron's IPC copies them: an instance of a class arrives as a plain ` +
    'object of its own data, a `Buffer` as a `Uint8Array`, and a function, a promise, a DOM node or a `Blob` throws ' +
    '`An object could not be cloned.` at the send. The event carries `sender`, `senderFrame`, `frameId`, `processId`, `reply`, ' +
    '`returnValue` and `ports`.',
    ''),
  ...of('ipcMain')('works', EMITTER, 'A message from a page is delivered by calling `emit`, read at each delivery, so an app that replaces ' +
    '`ipcMain.emit` sees every one.', '')
]
