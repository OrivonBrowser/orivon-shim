// The support rows of `webFrameMain`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The frames of the app\'s pages, as main reaches them'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webFrameMain')('different', 'fromId fromFrameToken', 'Answer a frame of the app\'s pages: the page of a window or a view, and the ' +
    '`iframe`s in it. The ids are the shim\'s own, and a frame\'s token is made from its id.', 'answers a frame of the app\'s pages')
]
