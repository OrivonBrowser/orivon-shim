// The support rows of `View`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Holds views and lays them out'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('partial', 'View', `A view that holds others. ${VIEW_SHOWN} A view with no page of its own paints nothing, its background colour ` +
    'included.', 'holds views; paints nothing of its own')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('View')('works', 'children addChildView removeChildView setBounds getBounds setVisible getVisible setBorderRadius', '', ''),
  ...each('View')('partial', 'setBackgroundColor', 'Paints behind a view\'s page while the view is shown. A view with no page of its own paints ' +
    'nothing.', 'paints only behind a view\'s page'),
  ...each('View')('partial', LISTEN, '`bounds-changed` fires in a later task after `setBounds`. A listener for any other event is kept and never ' +
    'called.', 'only bounds-changed fires', { events: ['bounds-changed'] })
]
