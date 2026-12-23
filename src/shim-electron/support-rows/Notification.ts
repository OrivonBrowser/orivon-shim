// The support rows of `Notification`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s own notification, or a card in the page'

/** Which of the two a notification is. */
const WHICH = 'The browser\'s own notification once the person allows the site to notify: the first `show()` asks, which Electron never does, ' +
  'and what was shown while the question is open appears when it is answered. Without the permission, and where `actions` or `hasReply` are ' +
  'given, it is a card in the page, seen only while the tab is in sight.'
/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('partial', 'Notification', WHICH + ' `actions` are buttons of the card, `hasReply` a field, and `sound`, `subtitle` apart from a ' +
    'card\'s line, and `urgency` change nothing but how a screen reader hears a card.', 'asks the person; else a card in the page')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('Notification')('works', 'isSupported', '', ''),
  ...of('Notification')('different', 'getHistory remove removeAll removeGroup', 'Keep no history: macOS\'s, which answer nothing and do nothing.', 'keeps no history'),
  ...of('Notification')('inert', 'handleActivation', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', '', { level: 'full' }),
  ...each('Notification')('partial', 'show', WHICH + ' A click on the browser\'s own brings the tab forward. A card left alone for ten seconds ' +
    'goes and fires `close`, unless `timeoutType` is `never`; the browser\'s own goes when the system takes it.', 'asks the person; else a card in the page'),
  ...each('Notification')('works', 'close', '', ''),
  ...each('Notification')('different', 'on once addListener removeListener off removeAllListeners', '`show`, `click`, `close`, `action` and `reply` fire, ' +
    'and `failed` where the browser could not show its own.', 'show, click, close, action, reply, failed fire', { events: ['show', 'click', 'close', 'action', 'reply', 'failed'] }),
  ...each('Notification')('works', 'title subtitle body silent hasReply timeoutType urgency actions replyPlaceholder closeButtonText sound toastXml id groupId groupTitle', '', '')
]
