// The support rows of `dialog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The file pickers and message boxes'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('dialog')('partial', 'showOpenDialog',
    'Opens Orivon\'s picker, and needs a click or a key press just before. The paths it answers are stand-ins (`/orivon/picked/...`) that the ' +
    'asynchronous `fs` calls read and write. The synchronous ones throw `ENOSYS`, apart from `existsSync`, which says `true` for the picked path ' +
    'and `false` for any other, and `readlinkSync` of the picked path, which answers `EINVAL`, as Node does for a file, or `ENOENT` once the ' +
    'pick is gone, and `symlinkSync` on a picked path, which is `EPERM`, since a pick holds no links. A file whose extension is outside ' +
    '`filters` is said to be so, and the picker opens again. `defaultPath`, `title`, `buttonLabel` and `message` are not applied.',
    'opens Orivon\'s picker; needs a click just before'),
  ...of('dialog')('partial', 'showSaveDialog',
    'Opens the browser\'s save dialog, with the last part of `defaultPath` as the name and `filters` as file types, and answers a stand-in path ' +
    'that the asynchronous `fs` calls write. The file exists, empty, as soon as the person chooses it.',
    'opens the browser\'s save dialog; needs a click'),
  ...of('dialog')('partial', 'showSaveDialogSync',
    'Asks for a name with the browser\'s own box, which stops the page, and answers a stand-in path. What is written to it is kept in memory ' +
    'and saved to Downloads, once for each content; the person is not asked where. The synchronous `fs` calls throw `ENOSYS` on the path. ' +
    '`buttonLabel`, `filters` and the macOS options are not applied.',
    'asks for a name; what is written is saved to Downloads'),
  ...of('dialog')('different', 'showMessageBox',
    'A box the page draws over itself, with the type\'s icon, the title, message, detail, buttons, checkbox and `icon`, closed by its ' +
    '`signal`, one at a time for each parent window. It is drawn in the tab, not in a window of the system: over the tab\'s page, or over the later window it was ' +
    'given, which alone it holds.', 'a box drawn in the page'),
  ...of('dialog')('different', 'showMessageBoxSync',
    'The browser\'s own boxes, which stop the page: `alert` for one button, `confirm` for two with their labels named in the text, and ' +
    '`prompt` listing the buttons by number for three or more. There is no icon, and the browser may offer the person to stop further ' +
    'boxes, after which each answers as a cancel.', 'the browser\'s alert, confirm and prompt'),
  ...of('dialog')('different', 'showErrorBox',
    'A box the page draws, which does not stop the code that asked. Before the page is there to draw on it is the browser\'s `alert`, which ' +
    'does; in a realm with no page it is written to the console, as Electron on Linux does before `ready`.', 'a box drawn in the page'),
  ...of('dialog')('works', 'showCertificateTrustDialog', 'Throws a `TypeError`, as Electron on Linux does, which has no such dialog.', ''),
  ...of('dialog')('throws', 'showOpenDialogSync', 'Throws an error that names `showOpenDialog`: a page cannot wait for a pick.',
    'throws: a page cannot wait for a pick')
]
