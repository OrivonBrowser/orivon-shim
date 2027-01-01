// The support rows of `dialog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The file pickers and message boxes'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('dialog')('different', 'showOpenDialog', 'Opens Orivon\'s picker, and needs a click or a key press just before. The paths it answers are stand-ins (`/orivon/picked/...`) that ' +
    '`fs` reads and writes, synchronously too. Where the program names a synchronous file call, the names of what was picked are listed ' +
    '(20,000 entries of a folder) and files up to 64 MiB are read before the promise resolves; else only a folder\'s own names and each ' +
    'file\'s size. At most 256 MiB of every pick is kept, the file used longest ago let go first, and a pick waits 20 s for the site\'s ' +
    'call budget. A synchronous call on what is not held throws `EAGAIN` and has it read, so a later task finds it, and `ENOSYS` for a ' +
    'file or folder past those limits. Synchronous calls do not see what another program changes after the pick; a synchronous write is ' +
    'carried out behind, and one that fails is an uncaught exception. `chmodSync`, `chownSync`, `linkSync` and `statfsSync` ' +
    'refuse the path. A file whose extension is outside `filters` is said to be so, and the picker opens again. `defaultPath`, `title`, ' +
    '`buttonLabel` and `message` are not applied.', 'opens Orivon\'s picker; needs a click just before', { level: 'partial', limit: 'Picked paths are stand-ins with size limits (256 MiB kept, 64 MiB a file for synchronous reads), and `defaultPath`, `title`, `buttonLabel` and `message` are ignored.', fix: 'browser' }),
  ...of('dialog')('different', 'showSaveDialog', 'Opens the browser\'s save dialog, with the last part of `defaultPath` as the name and `filters` as file types, and answers a stand-in path ' +
    'that `fs` writes, synchronously too: `writeFileSync` returns at once, the file is written behind, and a failure is an uncaught ' +
    'exception. The file exists, empty, as soon as the person chooses it.', 'opens the browser\'s save dialog; needs a click', { level: 'partial', limit: 'Only the file name of `defaultPath` is used, and `title`, `buttonLabel` and `message` are ignored: the folder cannot be chosen by the app.', fix: 'browser' }),
  ...of('dialog')('different', 'showSaveDialogSync', 'Asks for a name with the browser\'s own box, which stops the page, and answers a stand-in path. What is written to it, synchronously ' +
    'or not, is kept in memory and saved to Downloads, once for each content; the person is not asked where. `buttonLabel`, `filters` and ' +
    'the macOS options are not applied.', 'asks for a name; what is written is saved to Downloads', { level: 'partial', limit: 'The person is not asked where: the file goes to Downloads, and `filters` and `buttonLabel` are ignored.', fix: 'browser' }),
  ...of('dialog')('different', 'showMessageBox',
    'A box the page draws over itself, with the type\'s icon, the title, message, detail, buttons, checkbox and `icon`, closed by its ' +
    '`signal`, one at a time for each parent window. It is drawn in the tab, not in a window of the system: over the tab\'s page, or over the later window it was ' +
    'given, which alone it holds.', 'a box drawn in the page'),
  ...of('dialog')('different', 'showMessageBoxSync', 'The browser\'s own boxes, which stop the page: `alert` for one button, `confirm` for two with their labels named in the text, and ' +
    '`prompt` listing the buttons by number for three or more. There is no icon, and the browser may offer the person to stop further ' +
    'boxes, after which each answers as a cancel.', 'the browser\'s alert, confirm and prompt', { level: 'partial', limit: 'There is no icon, three or more buttons become a typed number, and the browser may let the person block further boxes, which then answer as cancelled.', fix: 'browser' }),
  ...of('dialog')('different', 'showErrorBox',
    'A box the page draws, which does not stop the code that asked. Before the page is there to draw on it is the browser\'s `alert`, which ' +
    'does; in a realm with no page it is written to the console, as Electron on Linux does before `ready`.', 'a box drawn in the page'),
  ...of('dialog')('works', 'showCertificateTrustDialog', 'Throws a `TypeError`, as Electron on Linux does, which has no such dialog.', ''),
  ...of('dialog')('throws', 'showOpenDialogSync', 'Throws an error that names `showOpenDialog`: a page cannot wait for a pick.', 'throws: a page cannot wait for a pick', { limit: 'It throws: a page cannot wait for a file pick, so use `showOpenDialog`.', fix: 'browser' })
]
