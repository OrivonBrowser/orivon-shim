// The support rows of `shell`.

import { ELSEWHERE, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Opening a link or a file, and the site\'s own trash'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('shell', 'both')('different', 'openExternal',
    'Opens a web address in a new tab, and asks the person before handing any other address (`mailto:`, `magnet:`) to another program. The ' +
    'promise resolves where the browser takes the call, and rejects for a string that is no absolute URL; `options` is ignored.',
    'opens a new tab; options are ignored'),
  ...of('shell', 'both')('different', 'openPath', 'A file of the site\'s own, or one the person picked, opens in a tab where the browser shows its type without running it (images, audio, video, ' +
    'PDF, text), and is saved as a download otherwise. A folder or a missing file answers `Failed to open path`. The person\'s own program is never started.', 'opens the file in a tab, or downloads it', { level: 'partial', limit: 'A file is never opened by another program on the computer, to protect the person: the browser shows it or saves it.', fix: 'rule' }),
  ...of('shell', 'both')('different', 'showItemInFolder', 'A tab reaches no file manager: a notice says the file is kept inside the app and offers to save a copy. A path with no file shows nothing.', 'offers a copy of the file', { level: 'partial', limit: 'No file manager or other program is opened, to protect the person: they are offered a copy to save.', fix: 'rule' }),
  ...of('shell', 'both')('different', 'trashItem', 'Moves the file or folder to a trash in the site\'s private folder (`.local/share/Trash`), kept 30 days; the person\'s own trash is not reached, ' +
    'so the system\'s file manager cannot restore it. A file or folder of a picked folder is copied there, the copy read back against the original, ' +
    'and only then deleted through the pick; the copy takes the site\'s space and keeps no dates or permissions. A symbolic link that stays in the ' +
    'picked folder is copied as what it points at and only the link is removed, since a pick cannot tell the two apart. It rejects, leaving the ' +
    'original: a file picked by itself and a picked folder itself (nothing deletes them), a link that leads out of the pick or nowhere, what is ' +
    'neither file nor folder, what changes while it is copied, a copy that does not fit, a path with nothing there, one outside the site\'s files ' +
    'and a folder that holds the trash. A deletion that fails part way rejects, names what is left and keeps the whole copy.', 'moves to the site\'s own trash, not the computer\'s', { level: 'partial', limit: 'To protect the person\'s files, it goes to a trash inside the site\'s private folder, and some items cannot be trashed.', fix: 'rule' }),
  ...of('shell', 'both')('different', 'beep', 'A 200 ms tone of Web Audio, silent where the browser keeps the page silent until a click.', 'a short tone', { level: 'partial', limit: 'Silent until the person has clicked in the page.', fix: 'core' }),
  ...of('shell', 'both')('inert', 'readShortcutLink writeShortcutLink', 'Read `undefined`, as on Linux: shortcut files are Windows only.', 'undefined, as on Linux', { ...ELSEWHERE })
]
