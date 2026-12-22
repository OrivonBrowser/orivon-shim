// The support rows of `clipboard`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Text, copied after a click and read during a paste'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('clipboard', 'both')('partial', 'writeText', 'Works after a click, on a page that has the focus. A refused copy is a warning in the console, ' +
    'never an error.', 'copies only after a click'),
  ...of('clipboard', 'both')('different', 'readText', 'Answers the text being pasted while a paste is in progress, and `\'\'` at any other time. A ' +
    'page cannot read the clipboard on its own.', 'answers text only during a paste'),
  ...of('clipboard', 'both')('throws', 'read write has clear readHTML writeHTML readImage writeImage readRTF writeRTF readBuffer writeBuffer ' +
    'availableFormats', 'Throw an error that names the function: the clipboard is reached as plain text only, through `writeText` and `readText`.',
    'throws: the clipboard is plain text only')
]
