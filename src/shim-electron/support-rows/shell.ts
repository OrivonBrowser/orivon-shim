// The support rows of `shell`.

import { of, type SupportRow } from '../support-row.ts'

/** What the members of `shell` that act on the desktop say: the note, then the report line. */
const DESKTOP_THROWS = ['Throw an error that names the function: each acts on the desktop or on the person\'s files, which a tab does not reach.',
  'throws: a tab does not reach the desktop'] as const

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Opening a link, and deleting a file of the site\'s own'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('shell', 'both')('partial', 'openExternal',
    'Opens a web address in a new tab, and asks the person before handing any other address (`mailto:`, `magnet:`) to another program. The ' +
    'promise resolves either way, and `options` is ignored.',
    'opens a new tab; options are ignored'),
  ...of('shell', 'both')('throws', 'openPath showItemInFolder', ...DESKTOP_THROWS),
  ...of('shell', 'both')('different', 'trashItem',
    'Deletes the file, or the folder with what it holds, for good: a Web3site\'s files have no trash, so nothing can be restored. It reaches the ' +
    'site\'s own files only: a path with nothing there, a path outside them, one the person picked and the site\'s own folder reject.',
    'deletes for good: the site\'s files have no trash'),
  ...of('shell', 'both')('throws', 'beep readShortcutLink writeShortcutLink', ...DESKTOP_THROWS)
]
