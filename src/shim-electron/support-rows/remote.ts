// The support rows of `remote`.

import { of, type SupportRow } from '../support-row.ts'
import { ONE_REALM } from './shared.ts'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('', 'renderer')('different', 'remote',
    `The \`electron\` module itself, as \`@electron/remote\` is. ${ONE_REALM} Of the remote module's own members, \`getCurrentWindow\` answers the first ` +
    'window, the tab, and constructs it where main has not; `getCurrentWebContents` answers the tab\'s; `getGlobal` reads a global of the page, which main shares. ' +
    'In the page of a hidden window, the first two answer that window and its `webContents`, and every value of main\'s arrives as the page\'s own, ' +
    'as through Electron\'s remote module: data copied, and a function or another object a stand-in whose calls reach main\'s.',
    'the electron module itself')
]
