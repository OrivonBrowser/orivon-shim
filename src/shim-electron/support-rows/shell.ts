// The support rows of `shell`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Opening a link or a file, and the site\'s own trash'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('shell', 'both')('different', 'openExternal',
    'Opens a web address in a new tab, and asks the person before handing any other address (`mailto:`, `magnet:`) to another program. The ' +
    'promise resolves where the browser takes the call, and rejects for a string that is no absolute URL; `options` is ignored.',
    'opens a new tab; options are ignored'),
  ...of('shell', 'both')('different', 'openPath',
    'A file of the site\'s own, or one the person picked, opens in a tab where the browser shows its type without running it (images, audio, video, ' +
    'PDF, text), and is saved as a download otherwise. A folder or a missing file answers `Failed to open path`. The person\'s own program is never started.',
    'opens the file in a tab, or downloads it'),
  ...of('shell', 'both')('different', 'showItemInFolder',
    'A tab reaches no file manager: a notice says the file is kept inside the app and offers to save a copy. A path with no file shows nothing.',
    'offers a copy of the file'),
  ...of('shell', 'both')('different', 'trashItem',
    'Moves the file or folder to a trash in the site\'s private folder (`.local/share/Trash`), kept 30 days; the person\'s own trash is not reached. ' +
    'It reaches the site\'s own files only: a path with nothing there, a path outside them, one the person picked and a folder that holds the trash reject.',
    'moves to the site\'s own trash'),
  ...of('shell', 'both')('different', 'beep', 'A 200 ms tone of Web Audio, silent where the browser keeps the page silent until a click.', 'a short tone'),
  ...of('shell', 'both')('inert', 'readShortcutLink writeShortcutLink', 'Read `undefined`, as on Linux: shortcut files are Windows only.',
    'undefined, as on Linux')
]
