// The support rows of `screen`.

import { ELSEWHERE, LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The displays, as far as a page may know them'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('screen')('different', 'getPrimaryDisplay getAllDisplays getDisplayMatching getDisplayNearestPoint',
    'Answer one display, the one the tab is on, read from the page\'s `screen`: its size, work area, scale factor and rotation, until the person ' +
    'allows the site to manage windows, asked at the first such call that follows a click. From then, a moment after the call that asked, they ' +
    'answer every display, with its place and name. In the page of a hidden window, `screen` is the tab\'s.',
    'one display, until window management is allowed'),
  ...of('screen')('different', 'getCursorScreenPoint', 'Answers where the pointer last moved over the tab\'s page, from the page of a hidden ' +
    'window too, and `{ x: 0, y: 0 }` before it has.', 'the pointer\'s last place over the page', { level: 'partial', limit: 'Answers only where the pointer last was over the page: it is not known outside the tab.', fix: 'core' }),
  ...of('screen')('different', LISTEN, '`display-metrics-changed` fires when the size, scale factor or rotation of the tab\'s display changes. ' +
    '`display-added` and `display-removed` fire once the person allows the site to manage windows.', 'added and removed need window management', { events: ['display-metrics-changed', 'display-added', 'display-removed'], level: 'partial', limit: '`display-metrics-changed` fires only for the display the tab is on, and added or removed displays are told only once the person allows it.', fix: 'core' }),
  ...of('screen')('different', 'dipToScreenPoint screenToDipPoint', 'The point times, or divided by, the scale factor of the display.', 'scales the point'),
  ...of('screen')('inert', 'dipToScreenRect screenToDipRect', 'Read `undefined`, as on Linux: Windows only.', 'undefined, as on Linux', { ...ELSEWHERE })
]
