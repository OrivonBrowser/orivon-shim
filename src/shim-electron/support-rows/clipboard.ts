// The support rows of `clipboard`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Writing to the clipboard, and reading what the app wrote, copied or was pasted'

/** A write the browser refuses for want of a click. */
const AT_NEXT_CLICK = 'With no click behind it, it is made at the next click, unless something is copied or the page loses the focus first. From ' +
  'Electron 44 it answers a promise, before that nothing.'
/** What a read can know. */
const MIRROR = 'Answers what the app wrote, what was copied or cut on any of its pages, by the browser or `navigator.clipboard`, and what was last ' +
  'pasted into one: a page cannot read the clipboard on its own, so what another program copied is not there until it is pasted.'

/** The row of the export `ClipboardItem`, which the clipboard's calls take and answer. */
export const OWN: readonly SupportRow[] = of('', 'both')('works', 'ClipboardItem', 'As in Electron.', 'as in Electron')

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('clipboard', 'both')('different', 'writeText writeHTML write', 'Reaches the system clipboard. ' + AT_NEXT_CLICK,
    'a copy with no click waits for one'),
  ...of('clipboard', 'both')('different', 'writeImage', 'Reaches the system clipboard as a PNG. With no click behind it, it is made at the next ' +
    'click, unless something is copied or the page loses the focus first.', 'a copy with no click waits for one'),
  ...of('clipboard', 'both')('different', 'clear', 'Puts an empty text on the system clipboard, at the next click where it has none behind it.',
    'leaves an empty text'),
  ...of('clipboard', 'both')('different', 'writeRTF writeBuffer', 'Kept for the app\'s own reads. Other programs get a format only if it is text, ' +
    'HTML, a PNG or named `web <type>`: a page can put no other on the clipboard.', 'other programs do not get this format', { level: 'partial' }),
  ...of('clipboard', 'both')('different', 'readText read has', MIRROR + ' From Electron 44 they answer promises.',
    'does not see what another program copied', { level: 'partial' }),
  ...of('clipboard', 'both')('different', 'readHTML readRTF readBuffer availableFormats', MIRROR,
    'does not see what another program copied', { level: 'partial' }),
  ...of('clipboard', 'both')('different', 'readImage', MIRROR + ' A pasted image is there a moment after the `paste` event, not inside it.',
    'does not see what another program copied', { level: 'partial' }),
  ...of('clipboard', 'both')('different', 'selection', 'The selection clipboard of Linux, as a clipboard of its own over what is selected in the page: it ' +
    'reads the page\'s selection, and what another program selected or an app writes there does not reach the computer\'s.',
    'the page\'s own selection', { level: 'partial' })
]
