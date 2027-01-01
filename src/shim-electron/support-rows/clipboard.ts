// The support rows of `clipboard`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Writing to the clipboard, and reading what the app wrote, copied or was pasted'

/** A write the browser refuses for want of a click. */
const AT_NEXT_CLICK = 'With no click behind it, it is made at the next click, unless something is copied or the page loses the focus first. From ' +
  'Electron 44 it answers a promise, before that nothing.'
/** What a read can know. */
const MIRROR = 'Answers what the page knows at the call: what the app wrote, what was copied or cut on any of its pages, by the browser or ' +
  '`navigator.clipboard`, and what was last pasted into one. The person is asked to allow reading at the first such call that follows a click; ' +
  'once allowed, the system\'s text, HTML and PNG are read when a read is called, the window gets the focus or comes into view, or something ' +
  'is pasted or copied in the page, so a call can answer what the clipboard held before. Without the permission, what another program copied is not there ' +
  'until it is pasted. A page that is not in front cannot read. Once the app has read where it is allowed, the `focus` of its windows and ' +
  '`browser-window-focus` wait for the read the focus brings, at most 150 ms, so a handler that reads finds the new copy.'

/** The row of the export `ClipboardItem`, which the clipboard's calls take and answer. */
export const OWN: readonly SupportRow[] = of('', 'both')('works', 'ClipboardItem', 'As in Electron.', 'as in Electron')

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('clipboard', 'both')('different', 'writeText writeHTML write', 'Reaches the system clipboard. ' + AT_NEXT_CLICK, 'a copy with no click waits for one', { level: 'partial', limit: 'Without a click or key press just before, the write waits for the next click and is lost if something else is copied or the page loses focus first.', fix: 'core' }),
  ...of('clipboard', 'both')('different', 'writeImage', 'Reaches the system clipboard as a PNG. With no click behind it, it is made at the next ' +
    'click, unless something is copied or the page loses the focus first.', 'a copy with no click waits for one', { level: 'partial', limit: 'Without a click or key press just before, the write waits for the next click and is lost if something else is copied or the page loses focus first.', fix: 'core' }),
  ...of('clipboard', 'both')('different', 'clear', 'Puts an empty text on the system clipboard, at the next click where it has none behind it.', 'leaves an empty text', { level: 'partial', limit: 'Without a click or key press just before, the write waits for the next click and is lost if something else is copied or the page loses focus first.', fix: 'core' }),
  ...of('clipboard', 'both')('different', 'writeRTF writeBuffer', 'Kept for the app\'s own reads. Other programs get a format only if it is text, ' +
    'HTML, a PNG or named `web <type>`: a page can put no other on the clipboard.', 'other programs do not get this format', { level: 'partial', limit: 'Other programs receive only text, HTML, PNG and `web` formats: any other format stays inside the app.', fix: 'core' }),
  ...of('clipboard', 'both')('different', 'readText read has', MIRROR + ' From Electron 44 they answer promises, after reading where that is allowed.', 'can be old; other programs need permission', { level: 'partial', limit: 'To protect the person\'s clipboard, it is read only after they allow it and while the page is in front, so a call can answer what it held before.', fix: 'rule' }),
  ...of('clipboard', 'both')('different', 'readHTML availableFormats', MIRROR, 'can be old; other programs need permission', { level: 'partial', limit: 'To protect the person\'s clipboard, it is read only after they allow it and while the page is in front, so a call can answer what it held before.', fix: 'rule' }),
  ...of('clipboard', 'both')('different', 'readRTF readBuffer', 'Answer what the app wrote, what was copied or cut on its pages and what was ' +
    'last pasted into one: the system\'s own is not read for them.', 'does not read the system clipboard', { level: 'partial', limit: 'What another program copied cannot be read in these formats.', fix: 'core' }),
  ...of('clipboard', 'both')('different', 'readImage', MIRROR + ' A pasted image is there a moment after the `paste` event, not inside it.', 'can be old; other programs need permission', { level: 'partial', limit: 'To protect the person\'s clipboard, it is read only after they allow it and while the page is in front, so a call can answer what it held before.', fix: 'rule' }),
  ...of('clipboard', 'both')('different', 'selection', 'The selection clipboard of Linux, as a clipboard of its own over what is selected in the page: it ' +
    'reads the page\'s selection, and what another program selected or an app writes there does not reach the computer\'s.', 'the page\'s own selection', { level: 'partial', limit: 'Only the page\'s own selection is there: the computer\'s selection clipboard cannot be read or written.', fix: 'core' })
]
