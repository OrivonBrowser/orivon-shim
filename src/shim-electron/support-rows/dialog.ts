// The support rows of `dialog`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The file pickers'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('dialog')('partial', 'showOpenDialog',
    'Opens Orivon\'s picker, and needs a click or a key press just before. The paths it answers are stand-ins (`/orivon/picked/...`) that the ' +
    'asynchronous `fs` calls read and write. The synchronous ones throw `ENOSYS`, apart from `existsSync`, which says `true` for the picked path ' +
    'and `false` for any other, and `readlinkSync` of the picked path, which answers `EINVAL`, as Node does for a file, or `ENOENT` once the ' +
    'pick is gone, and `symlinkSync` on a picked path, which is `EPERM`, since a pick holds no links. `filters`, `defaultPath`, `title`, `buttonLabel` and `message` are not applied.',
    'opens Orivon\'s picker; needs a click just before'),
  ...of('dialog')('partial', 'showSaveDialog',
    'Opens the browser\'s save dialog, with the last part of `defaultPath` as the name and `filters` as file types, and answers a stand-in path ' +
    'that the asynchronous `fs` calls write. The file exists, empty, as soon as the person chooses it.',
    'opens the browser\'s save dialog; needs a click'),
  ...of('dialog')('throws', 'showOpenDialogSync showSaveDialogSync showMessageBoxSync', 'Throw an error that names the function: a page cannot wait ' +
    'on a person. Use the promise forms.', 'throws: a page cannot wait on a person'),
  ...of('dialog')('rejects', 'showMessageBox showCertificateTrustDialog', 'Reject with an error that names the function: there is no system message ' +
    'box. Ask in the page.', 'rejects: there is no system message box'),
  ...of('dialog')('throws', 'showErrorBox', 'Throws an error that names it: there is no system message box. Show the error in the page.', 'throws: ' +
    'there is no system message box')
]
