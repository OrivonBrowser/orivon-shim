// The support rows of `Menu`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Menus drawn in the page'

const BAR = 'The application menu an app sets is drawn as a bar at the top of the page, 28 pixels that the page gives up: its root is the box ' +
  'under the bar, or is pushed down where the page scrolls, and `vh` lengths are written to leave the bar out. `window.innerHeight` and the ' +
  'window\'s sizes still count it, and where a page scrolls its fixed elements lie under it. An app that sets no menu has no bar: Electron\'s ' +
  'default menu is answered and never drawn, and none of its keys are taken.'
const KEYS = 'Accelerators of the application menu run for a key the page did not take. A key the browser keeps for itself (Ctrl+W, Ctrl+T, ' +
  'Ctrl+N, Ctrl+Tab among them) never reaches the page, and the edit, zoom and developer tools keys are left to the browser.'
const ROLE = 'A `role` has Electron\'s label and accelerator on Linux, and its action: the edit roles, reload, zoom, full screen, minimize, ' +
  'close and quit call the member of that name of the focused window, its `webContents` or `app`, so each does what that member does here.'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'Menu', `${BAR} \`popup\` draws a menu in the page. ${KEYS}`, 'drawn in the page')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('Menu')('different', 'setApplicationMenu', `${BAR} ${KEYS}`, 'a menu bar drawn in the page'),
  ...of('Menu')('works', 'buildFromTemplate getApplicationMenu', 'Submenus, ids, checkboxes, radio groups and roles are kept as Electron keeps ' +
    'them; `before`, `after` and the group positions of a template are not applied.', ''),
  ...of('Menu')('inert', 'sendActionToFirstResponder', 'Does nothing, as on Linux.', 'does nothing'),
  ...each('Menu')('works', 'items append insert getMenuItemById closePopup', '', ''),
  ...each('Menu')('different', 'popup', 'The menu is drawn in the page, at `x` and `y` of the page or where the pointer last was, with submenus, ' +
    'the keyboard, and its `callback`. It cannot reach past the page\'s edges, and `frame`, `window` of a hidden window and `sourceType` are ' +
    'not read. ' + ROLE, 'drawn in the page'),
  ...each('Menu')('different', LISTEN, '`menu-will-show` and `menu-will-close` fire for the menus drawn here: by `popup` and from the bar.',
    'fire for the menus drawn in the page')
]
