// The support rows of `screen`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The display the tab is on'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('screen')('different', 'getPrimaryDisplay getAllDisplays getDisplayMatching getDisplayNearestPoint',
    'Answer one display, the one the tab is on, read from the page\'s `screen`: its size, work area, scale factor and rotation. A page sees no other ' +
    'display. In the page of a hidden window, `screen` is the tab\'s.',
    'answers the one display the tab is on'),
  ...of('screen')('different', 'getCursorScreenPoint', 'Answers where the pointer last moved over the tab\'s page, from the page of a hidden ' +
    'window too, and `{ x: 0, y: 0 }` before it has.',
    'the pointer\'s last place over the page'),
  ...of('screen')('different', LISTEN, '`display-metrics-changed` fires when the size, scale factor or rotation the page reads changes. A page sees one ' +
    'display, so `display-added` and `display-removed` never fire.', 'display-metrics-changed fires; one display', { events: ['display-metrics-changed'] }),
  ...of('screen')('different', 'dipToScreenPoint screenToDipPoint', 'The point times, or divided by, the scale factor of the display.', 'scales the point'),
  ...of('screen')('inert', 'dipToScreenRect screenToDipRect', 'Read `undefined`, as on Linux: Windows only.', 'undefined, as on Linux')
]
