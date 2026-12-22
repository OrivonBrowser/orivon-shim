// The support rows of `View`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Holds views and lays them out'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'View', `A view that holds others. ${VIEW_SHOWN} A view with no page of its own paints its background colour, with ` +
    'its corner radius.', 'holds views and paints its colour, in the tab')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('View')('works', 'children addChildView removeChildView setBounds getBounds setVisible getVisible setBorderRadius', '', ''),
  ...each('View')('different', 'setBackgroundColor', 'Paints the view, behind its page where it has one, while it is shown.', 'paints the view while shown'),
  ...each('View')('works', LISTEN, '`bounds-changed` fires in a later task after `setBounds`; it is the only event of a view.', ''),
  ...each('View')('different', 'setBackgroundBlur', 'Blurs what is drawn behind the view by the radius, with the page\'s `backdrop-filter`: ' +
    'seen where the view and its page are see-through.', 'blurs behind the view'),
  ...each('View')('different', 'setBackgroundBlur', 'Blurs what is drawn behind the view by the radius, with the page\'s `backdrop-filter`: ' +
    'seen where the view and its page are see-through.', 'blurs behind the view'),
  ...each('View')('different', 'setBackgroundBlur', 'Blurs what is drawn behind the view by the radius, with the page\'s `backdrop-filter`: ' +
    'seen where the view and its page are see-through.', 'blurs behind the view')
]
