// The support rows of `Notification`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A card in the page'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('partial', 'Notification', 'Drawn as a card in the page, seen only while the tab is in sight: Orivon refuses a site the browser\'s own ' +
    'notifications. `actions` are buttons, `hasReply` a field, and `sound`, `subtitle` apart from its line, ' +
    'and `urgency` change nothing but how a screen reader hears it.', 'a card in the page, seen while the tab is in sight')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('Notification')('works', 'isSupported', '', ''),
  ...of('Notification')('different', 'getHistory remove removeAll removeGroup', 'Keep no history: macOS\'s, which answer nothing and do nothing.', 'keeps no history'),
  ...of('Notification')('inert', 'handleActivation', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', '', { level: 'full' }),
  ...each('Notification')('partial', 'show', 'Drawn as a card in the page, seen only while the tab is in sight: Orivon refuses a site the browser\'s own ' +
    'notifications. A card left alone for ten seconds goes and fires `close`, unless `timeoutType` is `never`.', 'a card in the page, seen while the tab is in sight'),
  ...each('Notification')('works', 'close', '', ''),
  ...each('Notification')('different', 'on once addListener removeListener off removeAllListeners', '`show`, `click`, `close`, `action` and `reply` fire. `failed` never does.', 'show, click, close, action and reply fire', { events: ['show', 'click', 'close', 'action', 'reply'] }),
  ...each('Notification')('works', 'title subtitle body silent hasReply timeoutType urgency actions replyPlaceholder closeButtonText sound toastXml id groupId groupTitle', '', '')
]
