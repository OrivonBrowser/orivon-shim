// The support rows of `ipcRenderer`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Shares the page with ipcMain'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('ipcRenderer', 'renderer')('works', `send invoke ${LISTEN}`,
    '`send` reaches the main-side listeners of its channel in a later task, never the `ipcRenderer` ones. `invoke` rejects, as Electron\'s does, ' +
    'on a channel with no handler. Their arguments are copied as Electron\'s IPC copies them, in the tab as in a hidden window.',
    ''),
  ...of('ipcRenderer', 'renderer')('different', 'sendSync', 'Delivers what the page sent earlier, then runs the channel\'s main-side listeners on the ' +
    'spot and answers what one set as `returnValue`. Throws an error that names it when none set it.', 'answers on the spot; throws when no listener answers'),
  ...of('ipcRenderer', 'renderer')('works', 'postMessage', '', ''),
  ...of('ipcRenderer', 'renderer')('inert', 'sendToHost', 'Does nothing: only the host of a `<webview>` hears it, and no page here is a guest.',
    'does nothing: no page is a webview guest')
]
